import { Injectable, Logger } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import { internalServiceAuthorization } from "@propfirm/shared/auth";

export interface RealtimeRevocation {
  readonly userId: string;
  readonly sessionId?: string;
}

/** Durable invalidation precedes this notification. Engine session validation is
 * the fail-closed fallback if this bounded, best-effort delivery is unavailable. */
@Injectable()
export class RealtimeRevocationService {
  private readonly config = loadApiConfig();
  private readonly logger = new Logger(RealtimeRevocationService.name);

  constructor(private readonly request: typeof fetch = fetch) {}

  async revoke(input: RealtimeRevocation): Promise<void> {
    const abort = new AbortController();
    const timeout = setTimeout(
      () => abort.abort(),
      this.config.internal.requestTimeoutMilliseconds,
    );
    timeout.unref();
    try {
      const response = await this.request(
        `${this.config.internal.engineBaseUrl}/internal/v1/realtime/revoke`,
        {
          method: "POST",
          headers: {
            authorization: internalServiceAuthorization(this.config.internal.authSecret),
            "content-type": "application/json",
          },
          body: JSON.stringify(input),
          signal: abort.signal,
        },
      );
      if (!response.ok) throw new Error("Revocation delivery rejected");
      const body: unknown = await response.json();
      if (
        typeof body !== "object" ||
        body === null ||
        !("data" in body) ||
        typeof body.data !== "object" ||
        body.data === null ||
        !("revoked" in body.data) ||
        body.data.revoked !== true
      ) {
        throw new Error("Revocation acknowledgement invalid");
      }
    } catch {
      // Never include a token, user identifier, remote body, or exception text.
      this.logger.warn("Realtime revocation delivery unavailable; session validation required");
    } finally {
      clearTimeout(timeout);
    }
  }
}
