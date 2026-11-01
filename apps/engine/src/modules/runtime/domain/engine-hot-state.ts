import { pnlDependencySymbols } from "@propfirm/shared/trading";

export const ENGINE_OWNED_ACCOUNT_STATUSES = ["ACTIVE", "LOCKED", "BREACH_PROCESSING"] as const;

export type EngineOwnedAccountStatus = (typeof ENGINE_OWNED_ACCOUNT_STATUSES)[number];

export type LiveRiskAvailability = "AVAILABLE" | "UNAVAILABLE";

export interface HydratedPosition {
  readonly id: string;
  readonly tradingAccountId: string;
  readonly symbol: string;
  readonly side: "BUY" | "SELL";
  readonly openVolume: string;
  readonly initialVolume?: string;
  readonly entryPrice: string;
  readonly requiredMargin: string | null;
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

export interface HydratedAcceptedOrder {
  readonly id: string;
  readonly tradingAccountId: string;
  readonly orderType: "MARKET";
  readonly side: "BUY" | "SELL";
  readonly symbol: string;
  readonly requestedVolume: string;
  readonly requestedPrice: null;
  readonly stopLoss: string | null;
  readonly takeProfit: string | null;
  readonly version: bigint;
  /** Durable accepted time (`orders.created_at`), set only by hydration. Absent for an order
   * placed in this tenure. D-69 measures stale-at-recovery age from it. */
  readonly acceptedAt?: Date;
}

export type HydratedTriggeredOrder = HydratedPendingOrder;
export type HydratedExecutableOrder = HydratedAcceptedOrder | HydratedTriggeredOrder;

export interface HydratedDailyRiskState {
  readonly brokerTradingDay: string;
  readonly referenceBalance: string;
  readonly referenceEquity: string | null;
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
  readonly dailyRiskAuthority?: Readonly<{
    startingDay: string | null;
    effectiveDay: string | null;
    status: string;
    historyIssue: Readonly<Record<string, unknown>> | null;
  }>;
  readonly id: string;
  readonly userId: string;
  readonly publicAccountId: string;
  readonly purpose: "CHALLENGE" | "FUNDED" | "COMPETITION";
  readonly status: EngineOwnedAccountStatus;
  readonly currency: "USD";
  readonly startingBalance: string;
  readonly fundedOriginalStartingBalance?: string | null;
  readonly balance: string;
  readonly equitySnapshot: string;
  readonly floatingPnlSnapshot: string;
  readonly realizedPnlSnapshot: string;
  readonly usedMarginSnapshot: string;
  readonly freeMarginSnapshot: string;
  readonly riskAvailability: LiveRiskAvailability;
  readonly riskAsOf: string | null;
  readonly ruleSnapshot: unknown;
  readonly ruleSnapshotVersion: number;
  readonly version: bigint;
  readonly nextEventSequence: bigint;
  readonly positions: readonly HydratedPosition[];
  readonly pendingOrders: readonly HydratedPendingOrder[];
  readonly acceptedOrders: readonly HydratedAcceptedOrder[];
  readonly triggeredOrders?: readonly HydratedTriggeredOrder[];
  readonly dailyRiskState: HydratedDailyRiskState | null;
  readonly drawdownState: HydratedDrawdownState | null;
}

export interface HydratedActiveChallengeRule {
  readonly ruleVersion: number;
  readonly dailyLossPercent: string;
  readonly overallLossPercent: string;
}

export interface EngineHydrationSnapshot {
  readonly accounts: readonly HydratedTradingAccount[];
  readonly hydratedAt: Date;
}

export class EngineHotStateError extends Error {
  override readonly name = "EngineHotStateError";

  constructor(
    readonly code:
      | "DUPLICATE_ACCOUNT_OWNER"
      | "ACCOUNT_NOT_OWNED"
      | "DUPLICATE_PENDING_ORDER"
      | "PENDING_ORDER_ACCOUNT_MISMATCH"
      | "DUPLICATE_ACCEPTED_ORDER"
      | "DUPLICATE_POSITION"
      | "POSITION_ACCOUNT_MISMATCH"
      | "ACCEPTED_ORDER_ACCOUNT_MISMATCH",
    message: string,
  ) {
    super(message);
  }
}

export class EngineHotState {
  readonly hydratedAt: Date;
  readonly #accounts = new Map<string, HydratedTradingAccount>();
  readonly #accountsByUser = new Map<string, Set<string>>();
  readonly #positionAccount = new Map<string, string>();
  readonly #pendingOrders = new Map<string, HydratedPendingOrder>();
  readonly #pendingOrdersByAccount = new Map<string, Map<string, HydratedPendingOrder>>();
  readonly #pendingOrdersBySymbol = new Map<string, Map<string, HydratedPendingOrder>>();
  readonly #acceptedOrders = new Map<string, HydratedAcceptedOrder>();
  readonly #triggeredOrders = new Map<string, HydratedTriggeredOrder>();
  readonly #triggeredOrdersBySymbol = new Map<string, Map<string, HydratedTriggeredOrder>>();
  readonly #acceptedOrdersByAccount = new Map<string, Map<string, HydratedAcceptedOrder>>();
  readonly #acceptedOrdersBySymbol = new Map<string, Map<string, HydratedAcceptedOrder>>();
  readonly #symbolAccounts = new Map<string, Set<string>>();
  readonly #riskAccountsBySymbol = new Map<string, Set<string>>();

  constructor(snapshot: EngineHydrationSnapshot) {
    this.hydratedAt = new Date(snapshot.hydratedAt);
    for (const account of snapshot.accounts) {
      this.addAccount(account);
    }
  }

  addAccount(account: HydratedTradingAccount): void {
    if (this.#accounts.has(account.id)) {
      throw new EngineHotStateError(
        "DUPLICATE_ACCOUNT_OWNER",
        `Trading account ${account.id} was hydrated more than once`,
      );
    }
    const stored = Object.freeze({
      ...account,
      positions: Object.freeze([...account.positions]),
      pendingOrders: Object.freeze([...account.pendingOrders]),
      acceptedOrders: Object.freeze([...account.acceptedOrders]),
      triggeredOrders: Object.freeze([...(account.triggeredOrders ?? [])]),
    });
    this.#accounts.set(stored.id, stored);
    const userAccounts = this.#accountsByUser.get(stored.userId) ?? new Set<string>();
    userAccounts.add(stored.id);
    this.#accountsByUser.set(stored.userId, userAccounts);
    this.#pendingOrdersByAccount.set(stored.id, new Map());
    this.#acceptedOrdersByAccount.set(stored.id, new Map());
    for (const position of stored.positions) {
      this.#positionAccount.set(position.id, stored.id);
      this.#indexSymbol(position.symbol, stored.id);
      this.#indexPositionRisk(position);
    }
    for (const order of stored.pendingOrders) this.#indexPendingOrder(order);
    for (const order of stored.acceptedOrders) this.#indexAcceptedOrder(order);
    for (const order of stored.triggeredOrders) this.#indexTriggeredOrder(order);
  }

  get accountCount(): number {
    return this.#accounts.size;
  }

  get accountIds(): readonly string[] {
    return Object.freeze([...this.#accounts.keys()]);
  }

  get positionCount(): number {
    return this.#positionAccount.size;
  }

  get pendingOrderCount(): number {
    return this.#pendingOrders.size;
  }

  get acceptedOrderCount(): number {
    return this.#acceptedOrders.size;
  }

  get symbols(): readonly string[] {
    return Object.freeze(
      [...new Set([...this.#symbolAccounts.keys(), ...this.#riskAccountsBySymbol.keys()])].sort(),
    );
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

  accountIdsForUser(userId: string): readonly string[] {
    return Object.freeze([...(this.#accountsByUser.get(userId) ?? [])].sort());
  }

  accountIdForPosition(positionId: string): string | undefined {
    return this.#positionAccount.get(positionId);
  }

  accountIdForPendingOrder(orderId: string): string | undefined {
    return this.#pendingOrders.get(orderId)?.tradingAccountId;
  }

  getPendingOrder(orderId: string): HydratedPendingOrder | undefined {
    return this.#pendingOrders.get(orderId);
  }

  pendingOrdersForAccount(accountId: string): readonly HydratedPendingOrder[] {
    return Object.freeze([...(this.#pendingOrdersByAccount.get(accountId)?.values() ?? [])]);
  }

  pendingOrdersForSymbol(symbol: string): readonly HydratedPendingOrder[] {
    return Object.freeze([...(this.#pendingOrdersBySymbol.get(symbol)?.values() ?? [])]);
  }

  getAcceptedOrder(orderId: string): HydratedAcceptedOrder | undefined {
    return this.#acceptedOrders.get(orderId);
  }

  acceptedOrdersForAccount(accountId: string): readonly HydratedAcceptedOrder[] {
    return Object.freeze([...(this.#acceptedOrdersByAccount.get(accountId)?.values() ?? [])]);
  }

  acceptedOrdersForSymbol(symbol: string): readonly HydratedAcceptedOrder[] {
    return Object.freeze([...(this.#acceptedOrdersBySymbol.get(symbol)?.values() ?? [])]);
  }

  outstandingAcceptedOrders(): readonly HydratedAcceptedOrder[] {
    // Day 31 reconstructs durable ACCEPTED MARKET intent; Day 32 consumes it into execution.
    return Object.freeze([...this.#acceptedOrders.values()]);
  }

  getTriggeredOrder(orderId: string): HydratedTriggeredOrder | undefined {
    return this.#triggeredOrders.get(orderId);
  }

  outstandingTriggeredOrders(): readonly HydratedTriggeredOrder[] {
    return Object.freeze([...this.#triggeredOrders.values()]);
  }

  triggeredOrdersForSymbol(symbol: string): readonly HydratedTriggeredOrder[] {
    return Object.freeze([...(this.#triggeredOrdersBySymbol.get(symbol)?.values() ?? [])]);
  }

  addTriggeredOrder(order: HydratedTriggeredOrder): void {
    const account = this.requireAccount(order.tradingAccountId);
    const existing = this.#triggeredOrders.get(order.id);
    if (existing !== undefined) {
      if (this.#samePendingOrder(existing, order)) return;
      throw new EngineHotStateError(
        "DUPLICATE_PENDING_ORDER",
        `Triggered order ${order.id} conflicts`,
      );
    }
    this.#indexTriggeredOrder(order);
    this.#accounts.set(
      account.id,
      Object.freeze({
        ...account,
        triggeredOrders: Object.freeze([...(account.triggeredOrders ?? []), order]),
      }),
    );
  }

  removeTriggeredOrder(orderId: string, accountId: string): void {
    const order = this.#triggeredOrders.get(orderId);
    if (order === undefined) return;
    if (order.tradingAccountId !== accountId) {
      throw new EngineHotStateError(
        "PENDING_ORDER_ACCOUNT_MISMATCH",
        "Triggered order owner mismatch",
      );
    }
    const account = this.requireAccount(accountId);
    this.#triggeredOrders.delete(orderId);
    const symbolOrders = this.#triggeredOrdersBySymbol.get(order.symbol);
    symbolOrders?.delete(orderId);
    if (symbolOrders?.size === 0) this.#triggeredOrdersBySymbol.delete(order.symbol);
    this.#accounts.set(
      accountId,
      Object.freeze({
        ...account,
        triggeredOrders: Object.freeze(
          (account.triggeredOrders ?? []).filter((item) => item.id !== orderId),
        ),
      }),
    );
    this.#removeSymbolOwnerIfUnused(order.symbol, accountId);
  }

  #indexTriggeredOrder(order: HydratedTriggeredOrder): void {
    if (this.#triggeredOrders.has(order.id)) {
      throw new EngineHotStateError(
        "DUPLICATE_PENDING_ORDER",
        `Duplicate triggered order ${order.id}`,
      );
    }
    this.requireAccount(order.tradingAccountId);
    this.#triggeredOrders.set(order.id, Object.freeze({ ...order }));
    const symbolOrders =
      this.#triggeredOrdersBySymbol.get(order.symbol) ?? new Map<string, HydratedTriggeredOrder>();
    symbolOrders.set(order.id, order);
    this.#triggeredOrdersBySymbol.set(order.symbol, symbolOrders);
    this.#indexSymbol(order.symbol, order.tradingAccountId);
  }

  addPendingOrder(order: HydratedPendingOrder): void {
    const account = this.requireAccount(order.tradingAccountId);
    const existing = this.#pendingOrders.get(order.id);
    if (existing !== undefined) {
      if (existing === order || this.#samePendingOrder(existing, order)) return;
      throw new EngineHotStateError(
        "DUPLICATE_PENDING_ORDER",
        `Pending order ${order.id} already exists with different state`,
      );
    }

    this.#indexPendingOrder(order);
    this.#accounts.set(
      account.id,
      Object.freeze({
        ...account,
        pendingOrders: Object.freeze([...account.pendingOrders, order]),
      }),
    );
  }

  addPosition(position: HydratedPosition): void {
    const account = this.requireAccount(position.tradingAccountId);
    const existingAccountId = this.#positionAccount.get(position.id);
    if (existingAccountId !== undefined) {
      const existing = this.#accounts
        .get(existingAccountId)
        ?.positions.find((item) => item.id === position.id);
      if (
        existing === position ||
        (existing !== undefined && this.#samePosition(existing, position))
      )
        return;
      throw new EngineHotStateError("DUPLICATE_POSITION", `Position ${position.id} already exists`);
    }
    const storedPosition = Object.freeze({ ...position });
    this.#positionAccount.set(storedPosition.id, storedPosition.tradingAccountId);
    this.#indexSymbol(storedPosition.symbol, storedPosition.tradingAccountId);
    this.#indexPositionRisk(storedPosition);
    this.#accounts.set(
      account.id,
      Object.freeze({
        ...account,
        positions: Object.freeze([...account.positions, storedPosition]),
      }),
    );
  }

  updatePosition(position: HydratedPosition): void {
    const ownerId = this.#positionAccount.get(position.id);
    if (ownerId === undefined) {
      this.addPosition(position);
      return;
    }
    if (ownerId !== position.tradingAccountId) {
      throw new EngineHotStateError(
        "POSITION_ACCOUNT_MISMATCH",
        `Position ${position.id} does not belong to trading account ${position.tradingAccountId}`,
      );
    }
    const account = this.requireAccount(ownerId);
    const existing = account.positions.find((item) => item.id === position.id);
    if (existing === undefined) {
      throw new EngineHotStateError("DUPLICATE_POSITION", `Position ${position.id} is not indexed`);
    }
    if (this.#samePosition(existing, position)) return;

    const storedPosition = Object.freeze({ ...position });
    this.#accounts.set(
      ownerId,
      Object.freeze({
        ...account,
        positions: Object.freeze(
          account.positions.map((item) => (item.id === storedPosition.id ? storedPosition : item)),
        ),
      }),
    );
    this.#indexSymbol(storedPosition.symbol, ownerId);
    this.#indexPositionRisk(storedPosition);
    this.#removeSymbolOwnerIfUnused(existing.symbol, ownerId);
    for (const dependency of pnlDependencySymbols(existing.symbol)) {
      this.#removeRiskOwnerIfUnused(dependency, ownerId);
    }
  }

  removePosition(positionId: string, accountId: string): HydratedPosition | undefined {
    const ownerId = this.#positionAccount.get(positionId);
    if (ownerId === undefined) return undefined;
    if (ownerId !== accountId) {
      throw new EngineHotStateError(
        "POSITION_ACCOUNT_MISMATCH",
        `Position ${positionId} does not belong to trading account ${accountId}`,
      );
    }
    const account = this.requireAccount(accountId);
    const position = account.positions.find((item) => item.id === positionId);
    if (position === undefined) {
      throw new EngineHotStateError("DUPLICATE_POSITION", `Position ${positionId} is not indexed`);
    }
    this.#positionAccount.delete(positionId);
    this.#accounts.set(
      accountId,
      Object.freeze({
        ...account,
        positions: Object.freeze(account.positions.filter((item) => item.id !== positionId)),
      }),
    );
    this.#removeSymbolOwnerIfUnused(position.symbol, accountId);
    for (const dependency of pnlDependencySymbols(position.symbol)) {
      this.#removeRiskOwnerIfUnused(dependency, accountId);
    }
    return position;
  }

  updateAccountRiskSnapshot(
    accountId: string,
    snapshot: Readonly<{
      floatingPnl: string;
      equity: string;
      usedMargin: string;
      freeMargin: string;
    }>,
    evaluatedAt: Date,
  ): HydratedTradingAccount {
    if (!Number.isFinite(evaluatedAt.getTime())) {
      throw new TypeError("Live-risk evaluation timestamp must be valid");
    }
    const account = this.requireAccount(accountId);
    const updated = Object.freeze({
      ...account,
      floatingPnlSnapshot: snapshot.floatingPnl,
      equitySnapshot: snapshot.equity,
      usedMarginSnapshot: snapshot.usedMargin,
      freeMarginSnapshot: snapshot.freeMargin,
      riskAvailability: "AVAILABLE" as const,
      riskAsOf: evaluatedAt.toISOString(),
    });
    this.#accounts.set(accountId, updated);
    return updated;
  }

  /** Marks risk unavailable without fabricating a value; the last snapshot is never shown as current. */
  markAccountRiskUnavailable(accountId: string): HydratedTradingAccount {
    const account = this.requireAccount(accountId);
    if (account.riskAvailability === "UNAVAILABLE") return account;
    const updated = Object.freeze({ ...account, riskAvailability: "UNAVAILABLE" as const });
    this.#accounts.set(accountId, updated);
    return updated;
  }

  updateAccountSettledBalance(
    accountId: string,
    balance: string,
    realizedPnl: string,
  ): HydratedTradingAccount {
    const account = this.requireAccount(accountId);
    const updated = Object.freeze({
      ...account,
      balance,
      realizedPnlSnapshot: realizedPnl,
      version: account.version + 1n,
    });
    this.#accounts.set(accountId, updated);
    return updated;
  }

  updateAccountDailyRiskState(
    accountId: string,
    dailyRiskState: HydratedDailyRiskState,
  ): HydratedTradingAccount {
    const account = this.requireAccount(accountId);
    const updated = Object.freeze({
      ...account,
      dailyRiskState: Object.freeze({ ...dailyRiskState }),
    });
    this.#accounts.set(accountId, updated);
    return updated;
  }

  updateAccountDrawdownState(
    accountId: string,
    drawdownState: HydratedDrawdownState,
  ): HydratedTradingAccount {
    const account = this.requireAccount(accountId);
    const updated = Object.freeze({
      ...account,
      drawdownState: Object.freeze({ ...drawdownState }),
    });
    this.#accounts.set(accountId, updated);
    return updated;
  }

  updateAccountRuleSnapshot(
    accountId: string,
    rule: HydratedActiveChallengeRule,
  ): HydratedTradingAccount {
    if (!Number.isSafeInteger(rule.ruleVersion) || rule.ruleVersion < 1) {
      throw new RangeError("Challenge rule version must be a positive safe integer");
    }
    const account = this.requireAccount(accountId);
    if (account.purpose !== "CHALLENGE") {
      throw new EngineHotStateError(
        "ACCOUNT_NOT_OWNED",
        `Trading account ${accountId} is not a challenge account`,
      );
    }
    if (rule.ruleVersion < account.ruleSnapshotVersion) {
      throw new RangeError("Challenge rule version cannot move backwards");
    }
    const currentSnapshot =
      typeof account.ruleSnapshot === "object" &&
      account.ruleSnapshot !== null &&
      !Array.isArray(account.ruleSnapshot)
        ? account.ruleSnapshot
        : {};
    if (rule.ruleVersion === account.ruleSnapshotVersion) {
      const currentDaily = (currentSnapshot as Record<string, unknown>)["dailyLossPercent"];
      const currentOverall =
        (currentSnapshot as Record<string, unknown>)["overallLossPercent"] ??
        (currentSnapshot as Record<string, unknown>)["maxDrawdownPercent"] ??
        account.drawdownState?.rulePercent;
      if (
        (currentDaily !== undefined && currentDaily !== rule.dailyLossPercent) ||
        (currentOverall !== undefined && currentOverall !== rule.overallLossPercent)
      ) {
        throw new Error(`Challenge rule ${rule.ruleVersion} conflicts for account ${accountId}`);
      }
      if (currentDaily === rule.dailyLossPercent && currentOverall === rule.overallLossPercent) {
        return account;
      }
    }
    const updated = Object.freeze({
      ...account,
      ruleSnapshot: Object.freeze({
        ...currentSnapshot,
        ruleVersion: rule.ruleVersion,
        dailyLossPercent: rule.dailyLossPercent,
        overallLossPercent: rule.overallLossPercent,
      }),
      ruleSnapshotVersion: rule.ruleVersion,
    });
    this.#accounts.set(accountId, updated);
    return updated;
  }

  updateAccountStatus(
    accountId: string,
    status: EngineOwnedAccountStatus,
    version?: bigint,
  ): HydratedTradingAccount {
    const account = this.requireAccount(accountId);
    const updated = Object.freeze({
      ...account,
      status,
      version: version ?? account.version + 1n,
    });
    this.#accounts.set(accountId, updated);
    return updated;
  }

  removeAccount(accountId: string): HydratedTradingAccount | undefined {
    const account = this.#accounts.get(accountId);
    if (account === undefined) return undefined;
    for (const order of [...account.pendingOrders]) this.removePendingOrder(order.id, accountId);
    for (const order of [...account.acceptedOrders]) this.removeAcceptedOrder(order.id, accountId);
    for (const order of [...(account.triggeredOrders ?? [])]) {
      this.removeTriggeredOrder(order.id, accountId);
    }
    for (const position of [...this.requireAccount(accountId).positions]) {
      this.removePosition(position.id, accountId);
    }
    const finalAccount = this.requireAccount(accountId);
    this.#pendingOrdersByAccount.delete(accountId);
    this.#acceptedOrdersByAccount.delete(accountId);
    const userAccounts = this.#accountsByUser.get(finalAccount.userId);
    userAccounts?.delete(accountId);
    if (userAccounts?.size === 0) this.#accountsByUser.delete(finalAccount.userId);
    this.#accounts.delete(accountId);
    return finalAccount;
  }

  addAcceptedOrder(order: HydratedAcceptedOrder): void {
    const account = this.requireAccount(order.tradingAccountId);
    const existing = this.#acceptedOrders.get(order.id);
    if (existing !== undefined) {
      if (existing === order || this.#sameAcceptedOrder(existing, order)) return;
      throw new EngineHotStateError(
        "DUPLICATE_ACCEPTED_ORDER",
        `Accepted order ${order.id} already exists with different state`,
      );
    }

    this.#indexAcceptedOrder(order);
    this.#accounts.set(
      account.id,
      Object.freeze({
        ...account,
        acceptedOrders: Object.freeze([...account.acceptedOrders, order]),
      }),
    );
  }

  removePendingOrder(orderId: string, accountId: string): HydratedPendingOrder | undefined {
    const order = this.#pendingOrders.get(orderId);
    if (order === undefined) return undefined;
    if (order.tradingAccountId !== accountId) {
      throw new EngineHotStateError(
        "PENDING_ORDER_ACCOUNT_MISMATCH",
        `Pending order ${orderId} does not belong to trading account ${accountId}`,
      );
    }

    this.#pendingOrders.delete(orderId);
    this.#pendingOrdersByAccount.get(accountId)?.delete(orderId);
    const symbolOrders = this.#pendingOrdersBySymbol.get(order.symbol);
    symbolOrders?.delete(orderId);
    if (symbolOrders?.size === 0) this.#pendingOrdersBySymbol.delete(order.symbol);

    const account = this.requireAccount(accountId);
    this.#accounts.set(
      accountId,
      Object.freeze({
        ...account,
        pendingOrders: Object.freeze(
          account.pendingOrders.filter((pendingOrder) => pendingOrder.id !== orderId),
        ),
      }),
    );
    this.#removeSymbolOwnerIfUnused(order.symbol, accountId);
    return order;
  }

  removeAcceptedOrder(orderId: string, accountId?: string): HydratedAcceptedOrder | undefined {
    const order = this.#acceptedOrders.get(orderId);
    if (order === undefined) return undefined;
    if (accountId !== undefined && order.tradingAccountId !== accountId) {
      throw new EngineHotStateError(
        "ACCEPTED_ORDER_ACCOUNT_MISMATCH",
        `Accepted order ${orderId} does not belong to trading account ${accountId}`,
      );
    }
    const ownerId = order.tradingAccountId;
    this.#acceptedOrders.delete(orderId);
    this.#acceptedOrdersByAccount.get(ownerId)?.delete(orderId);
    const symbolOrders = this.#acceptedOrdersBySymbol.get(order.symbol);
    symbolOrders?.delete(orderId);
    if (symbolOrders?.size === 0) this.#acceptedOrdersBySymbol.delete(order.symbol);
    const account = this.requireAccount(ownerId);
    this.#accounts.set(
      ownerId,
      Object.freeze({
        ...account,
        acceptedOrders: Object.freeze(account.acceptedOrders.filter((item) => item.id !== orderId)),
      }),
    );
    this.#removeSymbolOwnerIfUnused(order.symbol, ownerId);
    return order;
  }

  accountIdsForSymbol(symbol: string): readonly string[] {
    return Object.freeze([...(this.#symbolAccounts.get(symbol) ?? [])].sort());
  }

  riskAccountIdsForSymbol(symbol: string): readonly string[] {
    return Object.freeze([...(this.#riskAccountsBySymbol.get(symbol) ?? [])].sort());
  }

  #indexSymbol(symbol: string, accountId: string): void {
    const owners = this.#symbolAccounts.get(symbol) ?? new Set<string>();
    owners.add(accountId);
    this.#symbolAccounts.set(symbol, owners);
  }

  #indexPositionRisk(position: HydratedPosition): void {
    for (const symbol of pnlDependencySymbols(position.symbol)) {
      const owners = this.#riskAccountsBySymbol.get(symbol) ?? new Set<string>();
      owners.add(position.tradingAccountId);
      this.#riskAccountsBySymbol.set(symbol, owners);
    }
  }

  #indexPendingOrder(order: HydratedPendingOrder): void {
    if (this.#pendingOrders.has(order.id)) {
      throw new EngineHotStateError(
        "DUPLICATE_PENDING_ORDER",
        `Pending order ${order.id} was hydrated more than once`,
      );
    }
    this.#pendingOrders.set(order.id, order);
    const accountOrders =
      this.#pendingOrdersByAccount.get(order.tradingAccountId) ??
      new Map<string, HydratedPendingOrder>();
    accountOrders.set(order.id, order);
    this.#pendingOrdersByAccount.set(order.tradingAccountId, accountOrders);
    const symbolOrders =
      this.#pendingOrdersBySymbol.get(order.symbol) ?? new Map<string, HydratedPendingOrder>();
    symbolOrders.set(order.id, order);
    this.#pendingOrdersBySymbol.set(order.symbol, symbolOrders);
    this.#indexSymbol(order.symbol, order.tradingAccountId);
  }

  #removeSymbolOwnerIfUnused(symbol: string, accountId: string): void {
    const account = this.requireAccount(accountId);
    const stillUsedByPosition = account.positions.some((position) => position.symbol === symbol);
    const stillUsedByPendingOrder = this.pendingOrdersForSymbol(symbol).some(
      (order) => order.tradingAccountId === accountId,
    );
    const stillUsedByAcceptedOrder = this.acceptedOrdersForSymbol(symbol).some(
      (order) => order.tradingAccountId === accountId,
    );
    const stillUsedByTriggeredOrder = this.triggeredOrdersForSymbol(symbol).some(
      (order) => order.tradingAccountId === accountId,
    );
    if (
      stillUsedByPosition ||
      stillUsedByPendingOrder ||
      stillUsedByAcceptedOrder ||
      stillUsedByTriggeredOrder
    )
      return;
    const owners = this.#symbolAccounts.get(symbol);
    owners?.delete(accountId);
    if (owners?.size === 0) this.#symbolAccounts.delete(symbol);
  }

  #removeRiskOwnerIfUnused(symbol: string, accountId: string): void {
    const account = this.requireAccount(accountId);
    if (
      account.positions.some((position) => pnlDependencySymbols(position.symbol).includes(symbol))
    ) {
      return;
    }
    const owners = this.#riskAccountsBySymbol.get(symbol);
    owners?.delete(accountId);
    if (owners?.size === 0) this.#riskAccountsBySymbol.delete(symbol);
  }

  #samePendingOrder(left: HydratedPendingOrder, right: HydratedPendingOrder): boolean {
    return (
      left.id === right.id &&
      left.tradingAccountId === right.tradingAccountId &&
      left.orderType === right.orderType &&
      left.side === right.side &&
      left.symbol === right.symbol &&
      left.requestedVolume === right.requestedVolume &&
      left.requestedPrice === right.requestedPrice &&
      left.stopLoss === right.stopLoss &&
      left.takeProfit === right.takeProfit &&
      left.version === right.version
    );
  }

  #samePosition(left: HydratedPosition, right: HydratedPosition): boolean {
    return (
      left.id === right.id &&
      left.tradingAccountId === right.tradingAccountId &&
      left.symbol === right.symbol &&
      left.side === right.side &&
      left.openVolume === right.openVolume &&
      left.entryPrice === right.entryPrice &&
      left.requiredMargin === right.requiredMargin &&
      left.stopLoss === right.stopLoss &&
      left.takeProfit === right.takeProfit &&
      left.status === right.status &&
      left.version === right.version
    );
  }

  #indexAcceptedOrder(order: HydratedAcceptedOrder): void {
    if (this.#acceptedOrders.has(order.id)) {
      throw new EngineHotStateError(
        "DUPLICATE_ACCEPTED_ORDER",
        `Accepted order ${order.id} was hydrated more than once`,
      );
    }
    this.#acceptedOrders.set(order.id, order);
    const accountOrders =
      this.#acceptedOrdersByAccount.get(order.tradingAccountId) ??
      new Map<string, HydratedAcceptedOrder>();
    accountOrders.set(order.id, order);
    this.#acceptedOrdersByAccount.set(order.tradingAccountId, accountOrders);
    const symbolOrders =
      this.#acceptedOrdersBySymbol.get(order.symbol) ?? new Map<string, HydratedAcceptedOrder>();
    symbolOrders.set(order.id, order);
    this.#acceptedOrdersBySymbol.set(order.symbol, symbolOrders);
    this.#indexSymbol(order.symbol, order.tradingAccountId);
  }

  #sameAcceptedOrder(left: HydratedAcceptedOrder, right: HydratedAcceptedOrder): boolean {
    return (
      left.id === right.id &&
      left.tradingAccountId === right.tradingAccountId &&
      left.orderType === right.orderType &&
      left.side === right.side &&
      left.symbol === right.symbol &&
      left.requestedVolume === right.requestedVolume &&
      left.requestedPrice === right.requestedPrice &&
      left.stopLoss === right.stopLoss &&
      left.takeProfit === right.takeProfit &&
      left.version === right.version
    );
  }
}
