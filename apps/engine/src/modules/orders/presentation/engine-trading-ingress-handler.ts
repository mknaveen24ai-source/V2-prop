import { TradingEntitlementError } from "@propfirm/database";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isInternalServiceAuthorized } from "@propfirm/shared/auth";
import { realtimeAccountSnapshot } from "../../realtime/domain/index.js";
import type { TraderRealtimeStateSourcePort } from "../../realtime/application/index.js";
import type { EngineRuntime } from "../../runtime/application/index.js";
import {
  OrderCommandError,
  PositionCloseError,
  type OrderService,
  type PositionCloseService,
} from "../application/index.js";
import type { OrderRecord, PlaceOrderCommand } from "../domain/index.js";
import {
  AdminBalanceAdjustmentError,
  type AdminBalanceAdjustmentService,
} from "../application/admin-balance-adjustment-service.js";

import { ProtectionModificationError } from "../domain/protection-modification.js";
import type { ProtectionModificationService } from "../application/protection-modification-service.js";

const DEFAULT_MAXIMUM_BODY_BYTES = 16_384;

interface EngineTradingIngressDependencies {
  readonly runtime: Pick<EngineRuntime, "hotState" | "status">;
  readonly orders: Pick<OrderService, "place" | "cancel">;
  readonly protection?: Pick<ProtectionModificationService, "modify">;
  readonly positions?: Pick<PositionCloseService, "close">;
  readonly balanceAdjustments?: Pick<AdminBalanceAdjustmentService, "setBalance">;
  readonly snapshots: Pick<TraderRealtimeStateSourcePort, "riskFreshness">;
  readonly internalAuthSecret: string;
  readonly maximumBodyBytes?: number;
}

interface CommandEnvelope {
  readonly userId: string;
  readonly accountId: string;
}

class EngineTradingIngressError extends Error {
  override readonly name = "EngineTradingIngressError";

  constructor(
    readonly code: string,
    readonly statusCode: number,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

function sendJson(response: ServerResponse, statusCode: number, body: unknown): void {
  response.writeHead(statusCode, {
    "cache-control": "no-store",
    "content-type": "application/json",
  });
  response.end(JSON.stringify(body));
}

function textHeader(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new EngineTradingIngressError("INVALID_INTERNAL_COMMAND", 400, "Invalid command body");
  }
  return value as Record<string, unknown>;
}

function requiredText(row: Record<string, unknown>, field: string): string {
  const value = row[field];
  if (typeof value !== "string" || value.length === 0) {
    throw new EngineTradingIngressError("INVALID_INTERNAL_COMMAND", 400, "Invalid command body");
  }
  return value;
}

async function readJson(request: IncomingMessage, maximumBytes: number): Promise<unknown> {
  const contentType = textHeader(request.headers["content-type"]);
  if (contentType?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
    throw new EngineTradingIngressError(
      "INVALID_INTERNAL_COMMAND",
      400,
      "Content-Type must be application/json",
    );
  }
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    bytes += buffer.length;
    if (bytes > maximumBytes) {
      throw new EngineTradingIngressError(
        "INTERNAL_COMMAND_TOO_LARGE",
        413,
        "Command body is too large",
      );
    }
    chunks.push(buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch (error: unknown) {
    throw new EngineTradingIngressError(
      "INVALID_INTERNAL_COMMAND",
      400,
      "Command body must be valid JSON",
      { cause: error },
    );
  }
}

function commandEnvelope(value: unknown): CommandEnvelope & Record<string, unknown> {
  const row = object(value);
  return Object.assign(row, {
    userId: requiredText(row, "userId"),
    accountId: requiredText(row, "accountId"),
  });
}

function serializedOrder(order: OrderRecord): Readonly<Record<string, unknown>> {
  return Object.freeze({
    id: order.id,
    clientCommandId: order.clientCommandId,
    orderType: order.orderType,
    side: order.side,
    symbol: order.symbol,
    requestedVolume: order.requestedVolume,
    requestedPrice: order.requestedPrice,
    stopLoss: order.stopLoss,
    takeProfit: order.takeProfit,
    status: order.status,
    createdAt: order.createdAt.toISOString(),
    activatedAt: order.activatedAt?.toISOString() ?? null,
    triggeredAt: order.triggeredAt?.toISOString() ?? null,
    filledAt: order.filledAt?.toISOString() ?? null,
    cancelledAt: order.cancelledAt?.toISOString() ?? null,
    rejectedAt: order.rejectedAt?.toISOString() ?? null,
    rejectionCode: order.rejectionCode,
    version: order.version.toString(),
  });
}

function orderErrorStatus(error: OrderCommandError): number {
  if (error.code === "INVALID_ORDER" || error.code === "SYMBOL_NOT_TRADABLE") return 422;
  if (error.code === "ORDER_NOT_FOUND") return 404;
  if (error.code === "IDEMPOTENCY_KEY_CONFLICT" || error.code === "ORDER_NOT_PENDING") return 409;
  if (error.code === "ACCOUNT_NOT_ACTIVE" || error.code === "ACCOUNT_LOCKED") return 409;
  if (
    ["NEWS_RESTRICTED", "NEWS_CALENDAR_UNAVAILABLE", "NEWS_LIQUIDATION_PENDING"].includes(
      error.code,
    )
  )
    return 409;
  if (error.code === "GLOBAL_ORDER_HALT") return 409;
  return 503;
}

export function createEngineTradingIngressHandler(
  dependencies: EngineTradingIngressDependencies,
): (request: IncomingMessage, response: ServerResponse) => void {
  const maximumBodyBytes = dependencies.maximumBodyBytes ?? DEFAULT_MAXIMUM_BODY_BYTES;
  if (!Number.isSafeInteger(maximumBodyBytes) || maximumBodyBytes < 1) {
    throw new Error("Engine trading ingress body limit must be a positive safe integer");
  }

  function ownedAccount(userId: string, accountId: string) {
    const hotState = dependencies.runtime.hotState;
    if (hotState === null) {
      throw new EngineTradingIngressError("ENGINE_UNAVAILABLE", 503, "Engine is unavailable");
    }
    const account = hotState.getAccount(accountId);
    if (account === undefined) {
      throw new EngineTradingIngressError("ENGINE_UNAVAILABLE", 503, "Engine is unavailable");
    }
    if (account.userId !== userId) {
      throw new EngineTradingIngressError(
        "TRADING_ACCOUNT_NOT_FOUND",
        404,
        "Trading account was not found",
      );
    }
    return account;
  }

  async function route(
    request: IncomingMessage,
  ): Promise<Readonly<{ status: number; data: unknown }>> {
    if (request.method !== "POST") {
      throw new EngineTradingIngressError("METHOD_NOT_ALLOWED", 405, "Method is not allowed");
    }
    if (request.headers.origin !== undefined) {
      throw new EngineTradingIngressError(
        "INTERNAL_ORIGIN_REJECTED",
        403,
        "Browser-originated internal requests are forbidden",
      );
    }
    if (
      !isInternalServiceAuthorized(
        textHeader(request.headers.authorization),
        dependencies.internalAuthSecret,
      )
    ) {
      throw new EngineTradingIngressError(
        "INTERNAL_AUTHENTICATION_FAILED",
        401,
        "Internal service authentication failed",
      );
    }
    const pathname = new URL(request.url ?? "", "http://engine.internal").pathname;
    const body = await readJson(request, maximumBodyBytes);
    if (pathname === "/internal/v1/trading/admin/balance-adjust") {
      if (dependencies.balanceAdjustments === undefined)
        throw new EngineTradingIngressError(
          "ENGINE_UNAVAILABLE",
          503,
          "Balance adjustment is unavailable",
        );
      const input = object(body);
      const result = await dependencies.balanceAdjustments.setBalance({
        accountId: requiredText(input, "accountId"),
        adminId: requiredText(input, "adminId"),
        adminSessionId: requiredText(input, "adminSessionId"),
        breakGlassId: requiredText(input, "breakGlassId"),
        governanceRequestId: requiredText(input, "governanceRequestId"),
        targetBalance: requiredText(input, "targetBalance"),
        expectedBalance: requiredText(input, "expectedBalance"),
        reason: requiredText(input, "reason"),
        requestId: requiredText(input, "requestId"),
        idempotencyKey: requiredText(input, "idempotencyKey"),
        ...(typeof input["reference"] === "string" ? { reference: input["reference"] } : {}),
        ...(typeof input["auditIp"] === "string" ? { auditIp: input["auditIp"] } : {}),
        ...(typeof input["auditUserAgent"] === "string"
          ? { auditUserAgent: input["auditUserAgent"] }
          : {}),
      });
      return Object.freeze({ status: 200, data: result });
    }
    const input = commandEnvelope(body);
    const account = ownedAccount(input.userId, input.accountId);

    if (pathname === "/internal/v1/trading/orders") {
      const orderType = requiredText(input, "orderType");
      const side = requiredText(input, "side");
      const symbol = requiredText(input, "symbol");
      const requestedVolume = requiredText(input, "requestedVolume");
      const clientCommandId = requiredText(input, "clientCommandId");
      const optionalText = (field: string): string | undefined => {
        const value = input[field];
        if (value === undefined) return undefined;
        if (typeof value !== "string") {
          throw new EngineTradingIngressError(
            "INVALID_INTERNAL_COMMAND",
            400,
            "Invalid command body",
          );
        }
        return value;
      };
      const command = {
        accountId: account.id,
        clientCommandId,
        orderType,
        side,
        symbol,
        requestedVolume,
        ...(optionalText("requestedPrice") === undefined
          ? {}
          : { requestedPrice: optionalText("requestedPrice") }),
        ...(optionalText("stopLoss") === undefined ? {} : { stopLoss: optionalText("stopLoss") }),
        ...(optionalText("takeProfit") === undefined
          ? {}
          : { takeProfit: optionalText("takeProfit") }),
      } as PlaceOrderCommand;
      const order = await dependencies.orders.place(command);
      return Object.freeze({ status: 202, data: serializedOrder(order) });
    }

    if (pathname === "/internal/v1/trading/orders/cancel") {
      const order = await dependencies.orders.cancel({
        accountId: account.id,
        orderId: requiredText(input, "orderId"),
      });
      return Object.freeze({ status: 200, data: serializedOrder(order) });
    }

    if (pathname === "/internal/v1/trading/positions/protection") {
      if (!dependencies.protection)
        throw new EngineTradingIngressError(
          "ENGINE_UNAVAILABLE",
          503,
          "Protection modification unavailable",
        );
      const allowed = new Set([
        "userId",
        "accountId",
        "positionId",
        "clientCommandId",
        "stopLoss",
        "takeProfit",
      ]);
      if (Object.keys(input).some((key) => !allowed.has(key)))
        throw new EngineTradingIngressError(
          "INVALID_INTERNAL_COMMAND",
          400,
          "Unexpected command fields",
        );
      const level = (key: string) => {
        const value = input[key];
        if (value !== undefined && value !== null && typeof value !== "string")
          throw new EngineTradingIngressError(
            "INVALID_INTERNAL_COMMAND",
            400,
            "Invalid protection price",
          );
        return value;
      };
      const stopLoss = level("stopLoss"),
        takeProfit = level("takeProfit");
      const result = await dependencies.protection.modify({
        accountId: account.id,
        userId: input.userId,
        positionId: requiredText(input, "positionId"),
        clientCommandId: requiredText(input, "clientCommandId"),
        ...(stopLoss === undefined ? {} : { stopLoss }),
        ...(takeProfit === undefined ? {} : { takeProfit }),
      });
      return { status: 200, data: result };
    }

    if (pathname === "/internal/v1/trading/positions/close") {
      if (dependencies.positions === undefined) {
        throw new EngineTradingIngressError(
          "ENGINE_UNAVAILABLE",
          503,
          "Position close is unavailable",
        );
      }
      const result = await dependencies.positions.close({
        accountId: account.id,
        positionId: requiredText(input, "positionId"),
        clientCommandId: requiredText(input, "clientCommandId"),
        volume: requiredText(input, "volume"),
      });
      return Object.freeze({
        status: 200,
        data: { ...result, positionVersion: result.positionVersion.toString() },
      });
    }

    if (pathname === "/internal/v1/trading/account-snapshot") {
      const snapshot = realtimeAccountSnapshot(
        account,
        dependencies.snapshots.riskFreshness(account.id),
      );
      return Object.freeze({
        status: 200,
        data: Object.freeze({
          ...snapshot,
          purpose: account.purpose,
          currency: account.currency,
          accountSize: account.startingBalance,
          realizedPnl: account.realizedPnlSnapshot,
        }),
      });
    }

    throw new EngineTradingIngressError("INTERNAL_ROUTE_NOT_FOUND", 404, "Route was not found");
  }

  return (request, response): void => {
    void route(request)
      .then((result) => sendJson(response, result.status, { data: result.data }))
      .catch((error: unknown) => {
        if (error instanceof EngineTradingIngressError) {
          sendJson(response, error.statusCode, {
            error: { code: error.code, message: error.message },
          });
          return;
        }
        if (error instanceof OrderCommandError) {
          sendJson(response, orderErrorStatus(error), {
            error: { code: error.code, message: error.message },
          });
          return;
        }
        if (error instanceof AdminBalanceAdjustmentError) {
          sendJson(response, 409, { error: { code: error.code, message: error.message } });
          return;
        }
        if (error instanceof TradingEntitlementError) {
          sendJson(response, 409, { error: { code: error.code, message: error.message } });
          return;
        }
        if (error instanceof ProtectionModificationError) {
          sendJson(
            response,
            error.code === "INVALID_PROTECTION"
              ? 422
              : error.code.endsWith("NOT_FOUND")
                ? 404
                : 409,
            { error: { code: error.code, message: error.message } },
          );
          return;
        }
        if (error instanceof PositionCloseError) {
          const status =
            error.code === "POSITION_NOT_FOUND"
              ? 404
              : error.code === "INVALID_CLOSE"
                ? 422
                : error.code === "PERSISTENCE_FAILURE" ||
                    error.code === "ENGINE_UNAVAILABLE" ||
                    error.code === "FEED_UNAVAILABLE"
                  ? 503
                  : 409;
          sendJson(response, status, { error: { code: error.code, message: error.message } });
          return;
        }
        sendJson(response, 503, {
          error: { code: "ENGINE_UNAVAILABLE", message: "Engine command failed safely" },
        });
      });
  };
}
