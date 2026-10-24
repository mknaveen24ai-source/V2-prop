import { loadApiConfig } from "@propfirm/config/server";
import { internalServiceAuthorization } from "@propfirm/shared/auth";

const SAFE_ENGINE_CODES = new Set([
  "ACCOUNT_LOCKED",
  "ACCOUNT_NOT_ACTIVE",
  "ENGINE_UNAVAILABLE",
  "FEED_UNAVAILABLE",
  "IDEMPOTENCY_KEY_CONFLICT",
  "INVALID_ORDER",
  "NEWS_RESTRICTED",
  "NEWS_CALENDAR_UNAVAILABLE",
  "NEWS_LIQUIDATION_PENDING",
  "ORDER_NOT_FOUND",
  "ORDER_NOT_PENDING",
  "POSITION_NOT_FOUND",
  "POSITION_NOT_OPEN",
  "INVALID_CLOSE",
  "INVALID_PROTECTION",
  "PERSISTENCE_FAILURE",
  "SYMBOL_NOT_TRADABLE",
  "TRADING_ACCOUNT_NOT_FOUND",
  "GLOBAL_ORDER_HALT",
  "INVALID_TARGET_BALANCE",
  "INVALID_BALANCE_COMMAND",
  "BALANCE_UNCHANGED",
  "GOVERNANCE_APPROVAL_REQUIRED",
  "BREAK_GLASS_REQUIRED",
  "BALANCE_PREVIEW_STALE",
]);

export class EngineTradingClientError extends Error {
  override readonly name = "EngineTradingClientError";

  constructor(readonly code: string) {
    super(
      code === "ENGINE_UNAVAILABLE" || code === "PERSISTENCE_FAILURE"
        ? "The trading Engine is temporarily unavailable"
        : code === "NEWS_RESTRICTED"
          ? "New funded exposure is blocked during the global news blackout. No strike is recorded."
          : "The trading command was rejected",
    );
  }
}

interface EngineCommandIdentity {
  readonly userId: string;
  readonly accountId: string;
}

export interface EnginePlaceOrderInput extends EngineCommandIdentity {
  readonly clientCommandId: string;
  readonly orderType: "MARKET" | "LIMIT" | "STOP";
  readonly side: "BUY" | "SELL";
  readonly symbol: string;
  readonly requestedVolume: string;
  readonly requestedPrice?: string;
  readonly stopLoss?: string;
  readonly takeProfit?: string;
}

export interface EngineCancelOrderInput extends EngineCommandIdentity {
  readonly orderId: string;
}

export interface EngineClosePositionInput extends EngineCommandIdentity {
  readonly positionId: string;
  readonly clientCommandId: string;
  readonly volume: string;
}

export class EngineTradingClient {
  private readonly config = loadApiConfig();

  constructor(private readonly request: typeof fetch = fetch) {}

  place(input: EnginePlaceOrderInput): Promise<Readonly<Record<string, unknown>>> {
    return this.#post("/internal/v1/trading/orders", input);
  }

  cancel(input: EngineCancelOrderInput): Promise<Readonly<Record<string, unknown>>> {
    return this.#post("/internal/v1/trading/orders/cancel", input);
  }

  closePosition(input: EngineClosePositionInput): Promise<Readonly<Record<string, unknown>>> {
    return this.#post("/internal/v1/trading/positions/close", input);
  }

  modifyProtection(
    input: EngineCommandIdentity & {
      positionId: string;
      clientCommandId: string;
      stopLoss?: string | null;
      takeProfit?: string | null;
    },
  ): Promise<Readonly<Record<string, unknown>>> {
    return this.#post("/internal/v1/trading/positions/protection", input);
  }

  snapshot(input: EngineCommandIdentity): Promise<Readonly<Record<string, unknown>>> {
    return this.#post("/internal/v1/trading/account-snapshot", input);
  }

  forceSetBalance(input: {
    accountId: string;
    adminId: string;
    adminSessionId: string;
    breakGlassId: string;
    governanceRequestId: string;
    targetBalance: string;
    reason: string;
    expectedBalance: string;
    reference?: string;
    requestId: string;
    idempotencyKey: string;
    auditIp?: string;
    auditUserAgent?: string;
  }): Promise<Readonly<Record<string, unknown>>> {
    return this.#post("/internal/v1/trading/admin/balance-adjust", input);
  }

  async #post(path: string, input: unknown): Promise<Readonly<Record<string, unknown>>> {
    const abort = new AbortController();
    const timeout = setTimeout(
      () => abort.abort(),
      this.config.internal.requestTimeoutMilliseconds,
    );
    timeout.unref();
    try {
      const response = await this.request(`${this.config.internal.engineBaseUrl}${path}`, {
        method: "POST",
        headers: {
          authorization: internalServiceAuthorization(this.config.internal.authSecret),
          "content-type": "application/json",
        },
        body: JSON.stringify(input),
        signal: abort.signal,
      });
      const body = await response.json().catch(() => undefined);
      if (!response.ok) {
        const code = this.#errorCode(body);
        throw new EngineTradingClientError(code);
      }
      if (typeof body !== "object" || body === null || Array.isArray(body)) {
        throw new EngineTradingClientError("ENGINE_UNAVAILABLE");
      }
      if (!("data" in body)) throw new EngineTradingClientError("ENGINE_UNAVAILABLE");
      const data = body.data;
      if (typeof data !== "object" || data === null || Array.isArray(data)) {
        throw new EngineTradingClientError("ENGINE_UNAVAILABLE");
      }
      return Object.freeze({ ...data });
    } catch (error: unknown) {
      if (error instanceof EngineTradingClientError) throw error;
      throw new EngineTradingClientError("ENGINE_UNAVAILABLE");
    } finally {
      clearTimeout(timeout);
    }
  }

  #errorCode(body: unknown): string {
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return "ENGINE_UNAVAILABLE";
    }
    if (!("error" in body)) return "ENGINE_UNAVAILABLE";
    const error = body.error;
    if (typeof error !== "object" || error === null || Array.isArray(error)) {
      return "ENGINE_UNAVAILABLE";
    }
    if (!("code" in error)) return "ENGINE_UNAVAILABLE";
    const code = error.code;
    return typeof code === "string" && SAFE_ENGINE_CODES.has(code) ? code : "ENGINE_UNAVAILABLE";
  }
}
