export const ENGINE_OWNED_ACCOUNT_STATUSES = ["ACTIVE", "LOCKED", "BREACH_PROCESSING"] as const;

export type EngineOwnedAccountStatus = (typeof ENGINE_OWNED_ACCOUNT_STATUSES)[number];

export interface HydratedPosition {
  readonly id: string;
  readonly tradingAccountId: string;
  readonly symbol: string;
  readonly side: "BUY" | "SELL";
  readonly openVolume: string;
  readonly entryPrice: string;
  readonly stopLoss: string | null;
  readonly takeProfit: string | null;
  readonly status: "OPEN" | "CLOSING";
  readonly version: bigint;
}

export interface HydratedPendingOrder {
  readonly id: string;
  readonly tradingAccountId: string;
  readonly orderType: "LIMIT" | "STOP";
  readonly side: "BUY" | "SELL";
  readonly symbol: string;
  readonly requestedVolume: string;
  readonly requestedPrice: string;
  readonly stopLoss: string | null;
  readonly takeProfit: string | null;
  readonly version: bigint;
}

export interface HydratedDailyRiskState {
  readonly brokerTradingDay: string;
  readonly referenceBalance: string;
  readonly referenceEquity: string;
  readonly dailyReference: string;
  readonly dailyFloor: string;
  readonly ruleSnapshotVersion: number;
}

export interface HydratedDrawdownState {
  readonly drawdownType: "TRAILING_BALANCE" | "STATIC";
  readonly highestBalance: string | null;
  readonly referenceBalance: string | null;
  readonly currentFloor: string;
  readonly rulePercent: string;
  readonly version: bigint;
}

export interface HydratedTradingAccount {
  readonly id: string;
  readonly publicAccountId: string;
  readonly purpose: "CHALLENGE" | "FUNDED" | "COMPETITION";
  readonly status: EngineOwnedAccountStatus;
  readonly currency: "USD";
  readonly startingBalance: string;
  readonly balance: string;
  readonly equitySnapshot: string;
  readonly floatingPnlSnapshot: string;
  readonly realizedPnlSnapshot: string;
  readonly usedMarginSnapshot: string;
  readonly ruleSnapshot: unknown;
  readonly ruleSnapshotVersion: number;
  readonly version: bigint;
  readonly nextEventSequence: bigint;
  readonly positions: readonly HydratedPosition[];
  readonly pendingOrders: readonly HydratedPendingOrder[];
  readonly dailyRiskState: HydratedDailyRiskState | null;
  readonly drawdownState: HydratedDrawdownState | null;
}

export interface EngineHydrationSnapshot {
  readonly accounts: readonly HydratedTradingAccount[];
  readonly hydratedAt: Date;
}

export class EngineHotStateError extends Error {
  override readonly name = "EngineHotStateError";

  constructor(
    readonly code: "DUPLICATE_ACCOUNT_OWNER" | "ACCOUNT_NOT_OWNED",
    message: string,
  ) {
    super(message);
  }
}

export class EngineHotState {
  readonly hydratedAt: Date;
  readonly #accounts = new Map<string, HydratedTradingAccount>();
  readonly #positionAccount = new Map<string, string>();
  readonly #pendingOrderAccount = new Map<string, string>();
  readonly #symbolAccounts = new Map<string, Set<string>>();

  constructor(snapshot: EngineHydrationSnapshot) {
    this.hydratedAt = new Date(snapshot.hydratedAt);
    for (const account of snapshot.accounts) {
      if (this.#accounts.has(account.id)) {
        throw new EngineHotStateError(
          "DUPLICATE_ACCOUNT_OWNER",
          `Trading account ${account.id} was hydrated more than once`,
        );
      }
      this.#accounts.set(account.id, account);
      for (const position of account.positions) {
        this.#positionAccount.set(position.id, account.id);
        this.#indexSymbol(position.symbol, account.id);
      }
      for (const order of account.pendingOrders) {
        this.#pendingOrderAccount.set(order.id, account.id);
        this.#indexSymbol(order.symbol, account.id);
      }
    }
  }

  get accountCount(): number {
    return this.#accounts.size;
  }

  get positionCount(): number {
    return this.#positionAccount.size;
  }

  get pendingOrderCount(): number {
    return this.#pendingOrderAccount.size;
  }

  get symbols(): readonly string[] {
    return Object.freeze([...this.#symbolAccounts.keys()].sort());
  }

  getAccount(accountId: string): HydratedTradingAccount | undefined {
    return this.#accounts.get(accountId);
  }

  requireAccount(accountId: string): HydratedTradingAccount {
    const account = this.getAccount(accountId);
    if (account === undefined) {
      throw new EngineHotStateError(
        "ACCOUNT_NOT_OWNED",
        `Trading account ${accountId} is not owned by this Engine`,
      );
    }
    return account;
  }

  accountIdForPosition(positionId: string): string | undefined {
    return this.#positionAccount.get(positionId);
  }

  accountIdForPendingOrder(orderId: string): string | undefined {
    return this.#pendingOrderAccount.get(orderId);
  }

  accountIdsForSymbol(symbol: string): readonly string[] {
    return Object.freeze([...(this.#symbolAccounts.get(symbol) ?? [])].sort());
  }

  #indexSymbol(symbol: string, accountId: string): void {
    const owners = this.#symbolAccounts.get(symbol) ?? new Set<string>();
    owners.add(accountId);
    this.#symbolAccounts.set(symbol, owners);
  }
}
