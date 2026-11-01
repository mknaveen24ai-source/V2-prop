import { randomUUID } from "node:crypto";
import { withTransaction, type DatabaseClient, type QueryResultRow } from "@propfirm/database";
import type { ChallengeCompletionApiClient } from "./challenge-completion-api.client.js";
import { InFlightTracker } from "./in-flight.js";

interface SettlementTrigger extends QueryResultRow {
  readonly id: string;
  readonly payload: { readonly attemptId?: unknown };
  readonly attempt_count: number;
}

/** Delivers durable completion triggers; qualification and lifecycle mutations belong to the API. */
export class ChallengeCompletionWorker {
  #timer: ReturnType<typeof setInterval> | undefined;
  #running = false;
  #stopping = false;
  readonly #inFlight = new InFlightTracker();
  readonly #instanceId = randomUUID();

  constructor(
    private readonly database: DatabaseClient,
    private readonly completion: ChallengeCompletionApiClient,
    private readonly intervalMilliseconds = 1_000,
  ) {}

  start(): void {
    if (this.#timer !== undefined) return;
    this.#stopping = false;
    const run = () => {
      void this.runOnce(new Date()).catch(() =>
        console.error("CHALLENGE_COMPLETION_WORKER_FAILED"),
      );
    };
    this.#timer = setInterval(run, this.intervalMilliseconds);
    run();
  }

  /** R-03: stops scheduling, claims no further trigger, and resolves once the running one is done. */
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
    this.#running = true;
    let handled = 0;
    try {
      for (; handled < limit && !this.#stopping; handled += 1) {
        const row = await this.claim(now);
        if (row === undefined) break;
        try {
          if (typeof row.payload.attemptId !== "string") {
            throw new Error("CHALLENGE_COMPLETION_PAYLOAD_INVALID");
          }
          const result = await this.completion.evaluate(row.payload.attemptId);
          // Breach-vs-qualification ties do not exist (D-04: breach wins, decided by the API).
          // Only the historical finite-deadline tie stays unresolved and is retried.
          if (result === "UNRESOLVED_DEADLINE_TIE") {
            throw new Error("CHALLENGE_COMPLETION_BOUNDARY_UNRESOLVED");
          }
          await this.database.query(
            `UPDATE outbox_messages SET published_at=$3,last_error_code=NULL,locked_by=NULL,locked_at=NULL
              WHERE id=$1 AND locked_by=$2 AND published_at IS NULL`,
            [row.id, this.#instanceId, now],
          );
        } catch {
          // Outbox retry plus stale-lease recovery covers crashes and lost HTTP responses.
          const delaySeconds = Math.min(3_600, 5 * 2 ** Math.min(row.attempt_count, 10));
          await this.database.query(
            `UPDATE outbox_messages SET available_at=$3,last_error_code='CHALLENGE_COMPLETION_RETRY',
                locked_by=NULL,locked_at=NULL
              WHERE id=$1 AND locked_by=$2 AND published_at IS NULL`,
            [row.id, this.#instanceId, new Date(now.getTime() + delaySeconds * 1_000)],
          );
        }
      }
      return handled;
    } finally {
      this.#running = false;
    }
  }

  private claim(now: Date): Promise<SettlementTrigger | undefined> {
    return withTransaction(this.database.pool, async (transaction) => {
      const selected = await transaction.query<SettlementTrigger>(
        `SELECT id,payload,attempt_count FROM outbox_messages
          WHERE event_type IN ('ChallengeSettlementEvaluated','ChallengeOrderTerminalized')
            AND published_at IS NULL
            AND available_at <= $1
            AND (locked_at IS NULL OR locked_at < $1::timestamptz - interval '2 minutes')
          ORDER BY available_at,created_at,id FOR UPDATE SKIP LOCKED LIMIT 1`,
        [now],
      );
      const row = selected.rows[0];
      if (row === undefined) return undefined;
      await transaction.query(
        `UPDATE outbox_messages SET locked_by=$2,locked_at=$3,attempt_count=attempt_count+1 WHERE id=$1`,
        [row.id, this.#instanceId, now],
      );
      return row;
    });
  }
}
