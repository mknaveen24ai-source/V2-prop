import type { Clock } from "@propfirm/shared/time";
import type {
  HydratedAcceptedOrder,
  HydratedPendingOrder,
  HydratedTradingAccount,
} from "../../runtime/domain/index.js";
import type {
  Day31InitialOrderStatus,
  OrderRecord,
  ValidatedPlaceOrderCommand,
} from "../domain/index.js";

export interface PersistOrderInput {
  readonly id: string;
  readonly command: ValidatedPlaceOrderCommand;
  readonly status: Day31InitialOrderStatus;
  readonly createdAt: Date;
}

export type PersistOrderResult = Readonly<
  { outcome: "CREATED"; order: OrderRecord } | { outcome: "REPLAY"; order: OrderRecord }
>;

export type CancelPendingOrderPersistenceResult = Readonly<
  | { outcome: "CANCELLED"; order: OrderRecord }
  | { outcome: "ALREADY_CANCELLED"; order: OrderRecord }
  | { outcome: "NOT_FOUND" }
  | { outcome: "ACCOUNT_MISMATCH" }
  | { outcome: "NOT_PENDING" }
>;

export interface OrderPersistencePort {
  findByCommand(accountId: string, clientCommandId: string): Promise<OrderRecord | undefined>;
  createOrReplay(input: PersistOrderInput): Promise<PersistOrderResult>;
  cancelPending(
    accountId: string,
    orderId: string,
    cancelledAt: Date,
  ): Promise<CancelPendingOrderPersistenceResult>;
}

export interface OrderHotStatePort {
  addPendingOrder(order: HydratedPendingOrder): void;
  addAcceptedOrder(order: HydratedAcceptedOrder): void;
  removePendingOrder(orderId: string, accountId: string): HydratedPendingOrder | undefined;
}

export interface OrderRuntimePort {
  readonly hotState: OrderHotStatePort | null;
  executeAccountCommand<Result>(
    accountId: string,
    operation: (account: HydratedTradingAccount) => Promise<Result>,
  ): Promise<Result>;
  executeReplaySafeAccountCommand<Result>(
    accountId: string,
    operation: (
      account: HydratedTradingAccount,
      assertReadyForNewCommand: () => void,
    ) => Promise<Result>,
  ): Promise<Result>;
  synchronizeMarketDataRequirements(): void;
}

export interface OrderMarketDataPort {
  requireTradableQuote(symbol: string): unknown;
}

export interface OrderSymbolRegistryPort {
  getByCanonical(symbol: string): Readonly<{ enabled: boolean }> | undefined;
}

export interface OrderServiceDependencies {
  readonly runtime: OrderRuntimePort;
  readonly persistence: OrderPersistencePort;
  readonly marketData: OrderMarketDataPort;
  readonly symbolRegistry: OrderSymbolRegistryPort;
  readonly clock: Clock;
  readonly createId: () => string;
}

export class OrderPersistenceFailure extends Error {
  override readonly name = "OrderPersistenceFailure";
}
