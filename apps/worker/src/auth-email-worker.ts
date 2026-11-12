import { createHash, randomUUID } from "node:crypto";
import type { WorkerConfig } from "@propfirm/config/server";
import { withTransaction, type DatabaseClient, type QueryResultRow } from "@propfirm/database";
import { InFlightTracker } from "./in-flight.js";
import {
  decryptAuthEmail,
  sendAuthEmail,
  type AuthEmailMessage,
} from "@propfirm/shared/auth-email";

const EVENT_KINDS = {
  TraderEmailVerificationRequested: "EMAIL_VERIFICATION",
  TraderPasswordResetRequested: "PASSWORD_RESET",
  AdminInvitationRequested: "ADMIN_INVITATION",
  TraderRegistrationAttempted: "ACCOUNT_EXISTS",
} as const;

type AuthEmailEvent = keyof typeof EVENT_KINDS;

interface QueuedEmailRow extends QueryResultRow {
  readonly id: string;
  readonly event_type: AuthEmailEvent;
  readonly payload: { readonly tokenId?: unknown; readonly encryptedMessage?: unknown };
  readonly attempt_count: number;
}

export class AuthEmailWorker {
  #timer: ReturnType<typeof setInterval> | undefined;
  #running = false;
  #stopping = false;
  readonly #inFlight = new InFlightTracker();
  readonly #instanceId = randomUUID();

  constructor(
    private readonly database: DatabaseClient,
    private readonly config: WorkerConfig["authEmail"],
    private readonly send: typeof sendAuthEmail = sendAuthEmail,
    private readonly intervalMilliseconds = 5_000,
  ) {}

  /** R-09: set by `startLoop`; called after each completed run. */
  onTick: () => void = () => undefined;

  start(): void {
    if (this.#timer !== undefined) return;
    this.#stopping = false;
    this.#timer = setInterval(() => {
      void this.runOnce(new Date()).catch(() => console.error("AUTH_EMAIL_WORKER_FAILED"));
    }, this.intervalMilliseconds);
    void this.runOnce(new Date()).catch(() => console.error("AUTH_EMAIL_WORKER_FAILED"));
  }

  /** R-03: stops scheduling, claims no further row, and resolves once the running job is done. */
  async stop(): Promise<void> {
    this.#stopping = true;
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#inFlight.drain();
  }

  runOnce(now: Date, limit = 25): Promise<number> {
    return this.#inFlight.track(this.#runOnce(now, limit));
  }

  async #runOnce(now: Date, limit: number): Promise<number> {
    if (this.#running) return 0;
    if (this.config.provider === "disabled") {
      this.onTick();
      return 0;
    }
    this.#running = true;
    let handled = 0;
    try {
      for (; handled < limit && !this.#stopping; handled += 1) {
        const row = await this.claim(now);
        if (row === undefined) break;
        await this.process(row, now);
      }
      this.onTick();
      return handled;
    } finally {
      this.#running = false;
    }
  }

  private async claim(now: Date): Promise<QueuedEmailRow | undefined> {
    return withTransaction(this.database.pool, async (transaction) => {
      const selected = await transaction.query<QueuedEmailRow>(
        `SELECT id,event_type,payload,attempt_count FROM outbox_messages
          WHERE event_type = ANY($1::text[]) AND payload ? 'encryptedMessage'
            AND published_at IS NULL AND available_at <= $2
            AND (locked_at IS NULL OR locked_at < $2::timestamptz - interval '2 minutes')
          ORDER BY available_at,created_at,id FOR UPDATE SKIP LOCKED LIMIT 1`,
        [Object.keys(EVENT_KINDS), now],
      );
      const row = selected.rows[0];
      if (row === undefined) return undefined;
      await transaction.query(
        `UPDATE outbox_messages SET locked_by=$2,locked_at=$3,attempt_count=attempt_count+1
          WHERE id=$1`,
        [row.id, this.#instanceId, now],
      );
      return row;
    });
  }

  private async process(row: QueuedEmailRow, now: Date): Promise<void> {
    const tokenId = row.payload.tokenId;
    const encrypted = row.payload.encryptedMessage;
    // S-11: an existing-account notice is the only email without a one-time token.
    const tokenless = row.event_type === "TraderRegistrationAttempted";
    if ((!tokenless && typeof tokenId !== "string") || typeof encrypted !== "string") {
      await this.finish(row.id, now, "AUTH_EMAIL_PAYLOAD_INVALID");
      return;
    }
    let message: AuthEmailMessage;
    try {
      message = decryptAuthEmail(encrypted, this.config.encryptionKeyBase64);
    } catch {
      await this.retry(row, now, "AUTH_EMAIL_DECRYPT_FAILED");
      return;
    }
    if (
      message.kind !== EVENT_KINDS[row.event_type] ||
      new Date(message.expiresAt).getTime() <= now.getTime()
    ) {
      await this.finish(row.id, now, "AUTH_EMAIL_TOKEN_INACTIVE");
      return;
    }
    if (message.kind !== "ACCOUNT_EXISTS") {
      const table = {
        EMAIL_VERIFICATION: "email_verification_tokens",
        PASSWORD_RESET: "password_reset_tokens",
        ADMIN_INVITATION: "admin_invitations",
      }[message.kind];
      const result = await this.database.query<{ token_hash: string } & QueryResultRow>(
        `SELECT token_hash FROM ${table} WHERE id=$1 AND consumed_at IS NULL AND expires_at>$2${message.kind === "EMAIL_VERIFICATION" ? " AND superseded_at IS NULL" : ""}`,
        [tokenId, now],
      );
      const expectedHash = createHash("sha256").update(message.secret, "utf8").digest("hex");
      if (result.rows[0]?.token_hash !== expectedHash) {
        await this.finish(row.id, now, "AUTH_EMAIL_TOKEN_INACTIVE");
        return;
      }
    }
    try {
      await this.send(message, this.config, row.id);
      await this.finish(row.id, now, null);
    } catch {
      await this.retry(row, now, "AUTH_DELIVERY_UNAVAILABLE");
    }
  }

  private async finish(id: string, now: Date, errorCode: string | null): Promise<void> {
    await this.database.query(
      `UPDATE outbox_messages SET published_at=$3,last_error_code=$4,locked_by=NULL,locked_at=NULL
        WHERE id=$1 AND locked_by=$2 AND published_at IS NULL`,
      [id, this.#instanceId, now, errorCode],
    );
  }

  private async retry(row: QueuedEmailRow, now: Date, errorCode: string): Promise<void> {
    const delaySeconds = Math.min(3_600, 5 * 2 ** Math.min(row.attempt_count, 10));
    await this.database.query(
      `UPDATE outbox_messages SET available_at=$3,last_error_code=$4,locked_by=NULL,locked_at=NULL
        WHERE id=$1 AND locked_by=$2 AND published_at IS NULL`,
      [row.id, this.#instanceId, new Date(now.getTime() + delaySeconds * 1_000), errorCode],
    );
  }
}
