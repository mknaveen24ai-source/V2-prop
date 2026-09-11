import type { DatabaseClient, QueryResultRow } from "@propfirm/database";
import { SurfaceJwtService } from "@propfirm/shared/auth";
import type { Clock } from "@propfirm/shared/time";
import type {
  TraderRealtimeAuthentication,
  TraderRealtimeAuthenticatorPort,
  TraderRealtimeRuntimePort,
} from "../application/index.js";

interface TraderSessionRow extends QueryResultRow {
  readonly token_version: string | bigint;
  readonly expires_at: Date;
  readonly revoked_at: Date | null;
  readonly user_status: string;
  readonly user_token_version: string | bigint;
}

export class TraderRealtimeAuthenticationError extends Error {
  override readonly name = "TraderRealtimeAuthenticationError";
  readonly code = "TRADER_REALTIME_AUTH_FAILED";
}

function asBigInt(value: string | bigint): bigint {
  return typeof value === "bigint" ? value : BigInt(value);
}

export class PostgresTraderRealtimeAuthenticator implements TraderRealtimeAuthenticatorPort {
  readonly #jwt: SurfaceJwtService;

  constructor(
    private readonly database: Pick<DatabaseClient, "query">,
    private readonly runtime: TraderRealtimeRuntimePort,
    private readonly clock: Clock,
    trust: Readonly<{ secret: string; issuer: string; audience: string }>,
  ) {
    this.#jwt = new SurfaceJwtService({
      ...trust,
      surface: "TRADER",
      role: "TRADER",
      // Verification does not use issuance TTL; API issuance remains authoritative.
      accessTtlSeconds: 1,
    });
  }

  async authenticate(token: string): Promise<TraderRealtimeAuthentication> {
    try {
      if (!this.runtime.status().ready) throw new Error("ENGINE_STATE_UNAVAILABLE");
      const principal = await this.#jwt.verify(token);
      const result = await this.database.query<TraderSessionRow>(
        `SELECT session.token_version, session.expires_at, session.revoked_at,
                users.status AS user_status, users.token_version AS user_token_version
           FROM trader_sessions session
           JOIN users ON users.id = session.user_id
          WHERE session.id = $1 AND session.user_id = $2`,
        [principal.sessionId, principal.subjectId],
      );
      const session = result.rows[0];
      if (
        session === undefined ||
        session.revoked_at !== null ||
        session.expires_at <= this.clock.now() ||
        session.user_status !== "ACTIVE" ||
        principal.tokenVersion !== asBigInt(session.token_version) ||
        principal.tokenVersion !== asBigInt(session.user_token_version)
      ) {
        throw new Error("SESSION_INVALID");
      }
      const hotState = this.runtime.hotState;
      if (hotState === null || !this.runtime.status().ready) {
        throw new Error("ENGINE_STATE_UNAVAILABLE");
      }
      return Object.freeze({
        userId: principal.subjectId,
        accountIds: hotState.accountIdsForUser(principal.subjectId),
      });
    } catch (error: unknown) {
      throw new TraderRealtimeAuthenticationError("Trader realtime authentication failed", {
        cause: error,
      });
    }
  }
}
