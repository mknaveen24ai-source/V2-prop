import { internalServiceAuthorization } from "@propfirm/shared/auth";
import type {
  TraderRealtimeTicketVerifierPort,
  TraderRealtimeSessionReference,
  TraderRealtimeSessionIdentity,
} from "../application/index.js";

export class RealtimeTicketVerificationError extends Error {
  override readonly name = "RealtimeTicketVerificationError";
  readonly code = "TRADER_REALTIME_TICKET_FAILED";
}

export interface ApiRealtimeTicketVerifierOptions {
  readonly apiBaseUrl: string;
  readonly authSecret: string;
  readonly requestTimeoutMilliseconds: number;
}

export class ApiRealtimeTicketVerifier implements TraderRealtimeTicketVerifierPort {
  constructor(
    private readonly options: ApiRealtimeTicketVerifierOptions,
    private readonly request: typeof fetch = fetch,
  ) {}

  consume(ticket: string): Promise<TraderRealtimeSessionIdentity> {
    return this.#verify("consume", { ticket });
  }

  validate(identity: TraderRealtimeSessionReference): Promise<TraderRealtimeSessionIdentity> {
    // [R-08] The API route (apps/api/src/modules/realtime/presentation/realtime-auth.controller.ts,
    // InternalRealtimeTicketController) is a strict zod object of exactly these three fields; any
    // other key (sessionExpiresAt, accountIds) is a 400 that closes every live socket. Pick the
    // contract fields explicitly instead of forwarding whatever object the caller holds.
    const { userId, sessionId, tokenVersion } = identity;
    return this.#verify("validate", { userId, sessionId, tokenVersion });
  }

  async #verify(
    action: "consume" | "validate",
    input: unknown,
  ): Promise<TraderRealtimeSessionIdentity> {
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), this.options.requestTimeoutMilliseconds);
    timeout.unref();
    try {
      const response = await this.request(
        `${this.options.apiBaseUrl}/internal/realtime/tickets/${action}`,
        {
          method: "POST",
          headers: {
            authorization: internalServiceAuthorization(this.options.authSecret),
            "content-type": "application/json",
          },
          body: JSON.stringify(input),
          signal: abort.signal,
        },
      );
      if (!response.ok) throw new Error("Ticket consume rejected");
      const body = await response.json();
      if (typeof body !== "object" || body === null || Array.isArray(body)) {
        throw new Error("Ticket consume response is invalid");
      }
      if (!("data" in body)) throw new Error("Ticket consume response is invalid");
      const data = body.data;
      if (typeof data !== "object" || data === null || Array.isArray(data)) {
        throw new Error("Ticket consume response is invalid");
      }
      if (!("userId" in data)) throw new Error("Ticket consume response is invalid");
      const userId = data.userId;
      if (typeof userId !== "string" || userId.length === 0) {
        throw new Error("Ticket consume response is invalid");
      }
      const identity = data as Record<string, unknown>;
      const sessionId = identity["sessionId"];
      const tokenVersion = identity["tokenVersion"];
      const sessionExpiresAt = identity["sessionExpiresAt"];
      if (
        typeof sessionId !== "string" ||
        sessionId.length === 0 ||
        typeof tokenVersion !== "string" ||
        !/^[0-9]{1,20}$/.test(tokenVersion) ||
        typeof sessionExpiresAt !== "string" ||
        !Number.isFinite(Date.parse(sessionExpiresAt)) ||
        Date.parse(sessionExpiresAt) <= Date.now()
      ) {
        throw new Error("Session authority response is invalid");
      }
      return Object.freeze({ userId, sessionId, tokenVersion, sessionExpiresAt });
    } catch (error: unknown) {
      throw new RealtimeTicketVerificationError("Realtime ticket verification failed", {
        cause: error,
      });
    } finally {
      clearTimeout(timeout);
    }
  }
}
