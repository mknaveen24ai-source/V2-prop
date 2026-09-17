import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";

export const ORDER_TYPES = ["MARKET", "LIMIT", "STOP"] as const;
export const ORDER_SIDES = ["BUY", "SELL"] as const;
export const ORDER_STATUSES = [
  "PENDING",
  "ACCEPTED",
  "TRIGGERED",
  "FILLED",
  "CANCELLED",
  "REJECTED",
  "EXPIRED",
] as const;

export type OrderType = (typeof ORDER_TYPES)[number];
export type OrderSide = (typeof ORDER_SIDES)[number];
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export type Day31InitialOrderStatus = "PENDING" | "ACCEPTED";

export interface PlaceOrderCommand {
  readonly accountId: string;
  readonly clientCommandId: string;
  readonly orderType: OrderType;
  readonly side: OrderSide;
  readonly symbol: string;
  readonly requestedVolume: string;
  readonly requestedPrice?: string;
  readonly stopLoss?: string;
  readonly takeProfit?: string;
}

export interface ValidatedPlaceOrderCommand {
  readonly accountId: string;
  readonly clientCommandId: string;
  readonly orderType: OrderType;
  readonly side: OrderSide;
  readonly symbol: string;
  readonly requestedVolume: string;
  readonly requestedPrice: string | null;
  readonly stopLoss: string | null;
  readonly takeProfit: string | null;
}

export interface CancelPendingOrderCommand {
  readonly accountId: string;
  readonly orderId: string;
}

export interface OrderRecord extends ValidatedPlaceOrderCommand {
  readonly id: string;
  readonly status: OrderStatus;
  readonly createdAt: Date;
  readonly activatedAt: Date | null;
  readonly triggeredAt: Date | null;
  readonly filledAt: Date | null;
  readonly cancelledAt: Date | null;
  readonly rejectedAt: Date | null;
  readonly rejectionCode: string | null;
  readonly version: bigint;
}

export class OrderValidationError extends Error {
  override readonly name = "OrderValidationError";
}

const MAX_NUMERIC_PRECISION = 24;
const MAX_NUMERIC_SCALE = 8;

function requireIdentifier(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new OrderValidationError(`${field} is required`);
  }
  return value;
}

function positiveOrderDecimal(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new OrderValidationError(`${field} must be a canonical decimal string`);
  }
  let normalized: string;
  try {
    const decimal = decimalFromString(value);
    if (!decimal.greaterThan(0)) throw new OrderValidationError(`${field} must be positive`);
    normalized = decimalToString(decimal);
  } catch (error: unknown) {
    if (error instanceof OrderValidationError) throw error;
    throw new OrderValidationError(`${field} must be a canonical positive decimal string`);
  }

  const [integerPart = "", fractionalPart = ""] = normalized.split(".");
  if (
    fractionalPart.length > MAX_NUMERIC_SCALE ||
    integerPart.length > MAX_NUMERIC_PRECISION - MAX_NUMERIC_SCALE ||
    integerPart.length + fractionalPart.length > MAX_NUMERIC_PRECISION
  ) {
    throw new OrderValidationError(`${field} exceeds numeric(24,8)`);
  }
  return normalized;
}

export function validatePlaceOrderCommand(command: PlaceOrderCommand): ValidatedPlaceOrderCommand {
  const accountId = requireIdentifier(command.accountId, "accountId");
  const clientCommandId = requireIdentifier(command.clientCommandId, "clientCommandId");
  if (!ORDER_TYPES.includes(command.orderType)) {
    throw new OrderValidationError("orderType is invalid");
  }
  if (!ORDER_SIDES.includes(command.side)) {
    throw new OrderValidationError("side is invalid");
  }
  const symbol = requireIdentifier(command.symbol, "symbol");
  const requestedVolume = positiveOrderDecimal(command.requestedVolume, "requestedVolume");

  let requestedPrice: string | null = null;
  if (command.orderType === "MARKET") {
    if (command.requestedPrice !== undefined) {
      throw new OrderValidationError("MARKET orders must not include requestedPrice");
    }
  } else {
    if (command.requestedPrice === undefined) {
      throw new OrderValidationError(`${command.orderType} orders require requestedPrice`);
    }
    requestedPrice = positiveOrderDecimal(command.requestedPrice, "requestedPrice");
  }

  return Object.freeze({
    accountId,
    clientCommandId,
    orderType: command.orderType,
    side: command.side,
    symbol,
    requestedVolume,
    requestedPrice,
    stopLoss:
      command.stopLoss === undefined ? null : positiveOrderDecimal(command.stopLoss, "stopLoss"),
    takeProfit:
      command.takeProfit === undefined
        ? null
        : positiveOrderDecimal(command.takeProfit, "takeProfit"),
  });
}

export function initialOrderStatus(orderType: OrderType): Day31InitialOrderStatus {
  return orderType === "MARKET" ? "ACCEPTED" : "PENDING";
}

export function isDay31OrderTransitionAllowed(from: OrderStatus, to: OrderStatus): boolean {
  return from === "PENDING" && to === "CANCELLED";
}

export function orderSemanticallyMatches(
  order: OrderRecord,
  command: ValidatedPlaceOrderCommand,
): boolean {
  return (
    order.accountId === command.accountId &&
    order.clientCommandId === command.clientCommandId &&
    order.orderType === command.orderType &&
    order.side === command.side &&
    order.symbol === command.symbol &&
    decimalToString(decimalFromString(order.requestedVolume)) === command.requestedVolume &&
    normalizeNullableDecimal(order.requestedPrice) === command.requestedPrice &&
    normalizeNullableDecimal(order.stopLoss) === command.stopLoss &&
    normalizeNullableDecimal(order.takeProfit) === command.takeProfit
  );
}

function normalizeNullableDecimal(value: string | null): string | null {
  return value === null ? null : decimalToString(decimalFromString(value));
}
