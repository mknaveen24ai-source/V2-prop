import { loadApiConfig } from "@propfirm/config/server";
import { internalServiceAuthorization } from "@propfirm/shared/auth";

const SAFE_ENGINE_CODES = new Set([
  "ACCOUNT_LOCKED",
  "ACCOUNT_NOT_ACTIVE",
  "ENGINE_UNAVAILABLE",
  "FEED_UNAVAILABLE",
  "IDEMPOTENCY_KEY_CONFLICT",
  "INVALID_ORDER",
  "ORDER_NOT_FOUND",
  "ORDER_NOT_PENDING",
  "PERSISTENCE_FAILURE",
  "SYMBOL_NOT_TRADABLE",
  "TRADING_ACCOUNT_NOT_FOUND",
]);

export class EngineTradingClientError extends Error {
  override readonly name = "EngineTradingClientError";

  constructor(readonly code: string) {
    super(
      code === "ENGINE_UNAVAILABLE" || code === "PERSISTENCE_FAILURE"
        ? "The trading Engine is temporarily unavailable"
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

export class EngineTradingClient {
  private readonly config = loadApiConfig();

  constructor(private readonly request: typeof fetch = fetch) {}

  place(input: EnginePlaceOrderInput): Promise<Readonly<Record<string, unknown>>> {
    return this.#post("/internal/v1/trading/orders", input);
  }

  cancel(input: EngineCancelOrderInput): Promise<Readonly<Record<string, unknown>>> {
    return this.#post("/internal/v1/trading/orders/cancel", input);
  }

  snapshot(input: EngineCommandIdentity): Promise<Readonly<Record<string, unknown>>> {
    return this.#post("/internal/v1/trading/account-snapshot", input);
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
