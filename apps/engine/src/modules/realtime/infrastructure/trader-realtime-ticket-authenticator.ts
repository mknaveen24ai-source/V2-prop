import type {
  TraderRealtimeAuthentication,
  TraderRealtimeAuthenticatorPort,
  TraderRealtimeRuntimePort,
  TraderRealtimeTicketVerifierPort,
  TraderRealtimeSessionReference,
  TraderRealtimeSessionIdentity,
} from "../application/index.js";

export class TraderRealtimeAuthenticationError extends Error {
  override readonly name = "TraderRealtimeAuthenticationError";
  readonly code = "TRADER_REALTIME_AUTH_FAILED";
}

export class TraderRealtimeTicketAuthenticator implements TraderRealtimeAuthenticatorPort {
  constructor(
    private readonly verifier: TraderRealtimeTicketVerifierPort,
    private readonly runtime: TraderRealtimeRuntimePort,
  ) {}

  validateSession(
    identity: TraderRealtimeSessionReference,
  ): Promise<TraderRealtimeSessionIdentity> {
    return this.verifier.validate(identity);
  }

  async authenticate(ticket: string): Promise<TraderRealtimeAuthentication> {
    try {
      if (!this.runtime.status().realtimeReady || this.runtime.hotState === null) {
        throw new Error("ENGINE_STATE_UNAVAILABLE");
      }
      const authentication = await this.verifier.consume(ticket);
      const hotState = this.runtime.hotState;
      if (hotState === null || !this.runtime.status().realtimeReady) {
        throw new Error("ENGINE_STATE_UNAVAILABLE");
      }
      return Object.freeze({
        ...authentication,
        accountIds: hotState.accountIdsForUser(authentication.userId),
      });
    } catch (error: unknown) {
      throw new TraderRealtimeAuthenticationError("Trader realtime authentication failed", {
        cause: error,
      });
    }
  }
}
