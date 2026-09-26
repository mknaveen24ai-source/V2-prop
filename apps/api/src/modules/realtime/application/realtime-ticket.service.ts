import { Inject, Injectable } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import type { QueryResultRow } from "@propfirm/database";
import type { SessionPrincipal } from "@propfirm/shared/auth";
import { assertSurface } from "../../../platform/security/auth-surface.js";
import { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import { RedisSecurityCoordinator } from "../../../platform/security/redis-security.js";
import { randomSecret, secretHash } from "../../auth/shared/index.js";

interface StoredRealtimeTicket {
  readonly v: 1;
  readonly subjectId: string;
  readonly sessionId: string;
  readonly tokenVersion: string;
  readonly surface: "TRADER";
}

interface ValidSessionRow extends QueryResultRow {
  readonly user_id: string;
}

export class RealtimeTicketError extends Error {
  override readonly name = "RealtimeTicketError";

  constructor(
    readonly code: "REALTIME_TICKET_INVALID" | "REALTIME_TICKET_SESSION_INVALID",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

function parseStoredTicket(value: string): StoredRealtimeTicket {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("Ticket payload is not an object");
    }
    const row = parsed as Record<string, unknown>;
    if (
      row["v"] !== 1 ||
      typeof row["subjectId"] !== "string" ||
      typeof row["sessionId"] !== "string" ||
      typeof row["tokenVersion"] !== "string" ||
      row["surface"] !== "TRADER"
    ) {
      throw new Error("Ticket payload is invalid");
    }
    BigInt(row["tokenVersion"]);
    return Object.freeze({
      v: 1,
      subjectId: row["subjectId"],
      sessionId: row["sessionId"],
      tokenVersion: row["tokenVersion"],
      surface: "TRADER",
    });
  } catch (error: unknown) {
    throw new RealtimeTicketError("REALTIME_TICKET_INVALID", "Realtime ticket is invalid", {
      cause: error,
    });
  }
}

@Injectable()
export class RealtimeTicketService {
  private readonly config = loadApiConfig();

  constructor(@Inject(RuntimeClients) private readonly clients: RuntimeClients) {}

  async issue(principal: SessionPrincipal): Promise<
    Readonly<{
      ticket: string;
      expiresIn: number;
    }>
  > {
    assertSurface(principal, "TRADER", "TRADER");
    await this.clients.connect();
    const ticket = randomSecret();
    const stored: StoredRealtimeTicket = Object.freeze({
      v: 1,
      subjectId: principal.subjectId,
      sessionId: principal.sessionId,
      tokenVersion: principal.tokenVersion.toString(),
      surface: "TRADER",
    });
    await new RedisSecurityCoordinator(this.clients.redis).putOnce(
      this.#key(ticket),
      JSON.stringify(stored),
      this.config.realtime.ticketTtlSeconds,
    );
    return Object.freeze({
      ticket,
      expiresIn: this.config.realtime.ticketTtlSeconds,
    });
  }

  async consume(ticket: string): Promise<Readonly<{ userId: string }>> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(ticket)) {
      throw new RealtimeTicketError("REALTIME_TICKET_INVALID", "Realtime ticket is invalid");
    }
    await this.clients.connect();
    const stored = await new RedisSecurityCoordinator(this.clients.redis).consume(
      this.#key(ticket),
    );
    if (stored === null) {
      throw new RealtimeTicketError(
        "REALTIME_TICKET_INVALID",
        "Realtime ticket is expired, invalid, or already used",
      );
    }
    const principal = parseStoredTicket(stored);
    const result = await this.clients.database.query<ValidSessionRow>(
      `SELECT session.user_id
         FROM trader_sessions session
         JOIN users ON users.id = session.user_id
        WHERE session.id = $1
          AND session.user_id = $2
          AND session.token_version = $3
          AND users.token_version = $3
          AND session.revoked_at IS NULL
          AND session.expires_at > CURRENT_TIMESTAMP
          AND users.status = 'ACTIVE'`,
      [principal.sessionId, principal.subjectId, principal.tokenVersion],
    );
    const session = result.rows[0];
    if (session === undefined || session.user_id !== principal.subjectId) {
      throw new RealtimeTicketError(
        "REALTIME_TICKET_SESSION_INVALID",
        "Realtime ticket session is invalid",
      );
    }
    return Object.freeze({ userId: principal.subjectId });
  }

  #key(ticket: string): string {
    return `auth:trader-realtime-ticket:${secretHash(ticket)}`;
  }
}
