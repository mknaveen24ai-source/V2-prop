import { internalServiceAuthorization } from "@propfirm/shared/auth";
import type { TraderRealtimeTicketVerifierPort } from "../application/index.js";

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

  async consume(ticket: string): Promise<Readonly<{ userId: string }>> {
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), this.options.requestTimeoutMilliseconds);
    timeout.unref();
    try {
      const response = await this.request(
        `${this.options.apiBaseUrl}/internal/realtime/tickets/consume`,
        {
          method: "POST",
          headers: {
            authorization: internalServiceAuthorization(this.options.authSecret),
            "content-type": "application/json",
          },
          body: JSON.stringify({ ticket }),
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
      return Object.freeze({ userId });
    } catch (error: unknown) {
      throw new RealtimeTicketVerificationError("Realtime ticket verification failed", {
        cause: error,
      });
    } finally {
      clearTimeout(timeout);
    }
  }
}
