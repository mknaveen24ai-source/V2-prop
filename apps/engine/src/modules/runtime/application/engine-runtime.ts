import { pnlDependencySymbols } from "@propfirm/shared/trading";
import { SystemClock, type Clock } from "@propfirm/shared/time";
import {
  EngineHotState,
  reconcileDailyRiskTradingDay,
  reconcileHydratedState,
  type EngineReconciliationIssue,
  type HydratedTradingAccount,
} from "../domain/index.js";
import type {
  EngineHydrationRepository,
  EngineMarketDataPort,
  EngineOwnershipPort,
  EngineDailyRiskRecoveryPort,
} from "./ports.js";
import { AccountCommandSerializer } from "./account-command-serializer.js";

export type EngineRuntimePhase =
  | "STARTING"
  | "ACQUIRING_OWNERSHIP"
  | "OWNERSHIP_UNRESOLVED"
  | "HYDRATING"
  | "RECONCILING"
  | "RECONCILIATION_FAILED"
  | "STARTING_MARKET_DATA"
  | "WAITING_FOR_MARKET_DATA"
  | "READY"
  | "STOPPING"
  | "STOPPED"
  | "FAILED";

export interface EngineRuntimeStatus {
  readonly phase: EngineRuntimePhase;
  readonly ready: boolean;
  readonly realtimeReady: boolean;
  readonly instanceId: string;
  readonly ownershipMode: "SINGLE";
  readonly databaseHealthy: boolean;
  readonly accountCount: number;
  readonly positionCount: number;
  readonly pendingOrderCount: number;
  readonly acceptedOrderCount: number;
  readonly symbolCount: number;
  readonly reconciliationIssues: readonly EngineReconciliationIssue[];
}

export class EngineRuntimeUnavailableError extends Error {
  override readonly name = "EngineRuntimeUnavailableError";
  readonly code = "ENGINE_NOT_READY";
}

export class EngineRuntime {
  #phase: EngineRuntimePhase = "STARTING";
  #databaseHealthy = false;
  #hotState: EngineHotState | null = null;
  #reconciliationIssues: readonly EngineReconciliationIssue[] = Object.freeze([]);
  #ownershipAcquired = false;
  #validatedDailyRiskTradingDay: string | undefined;
  readonly #commands = new AccountCommandSerializer();
  readonly #inFlightAccountCommands = new Set<Promise<void>>();
  readonly #readyHandlers = new Set<() => void | Promise<void>>();
  #stopPromise: Promise<EngineRuntimeStatus> | undefined;
  #dailyRecoveryPromise: Promise<EngineRuntimeStatus> | undefined;

  constructor(
    readonly instanceId: string,
    private readonly repository: EngineHydrationRepository,
    private readonly ownership: EngineOwnershipPort,
    private readonly marketData: EngineMarketDataPort,
    private readonly clock: Clock = new SystemClock(),
    private readonly dailyRiskRecovery?: EngineDailyRiskRecoveryPort,
  ) {
    ownership.onLoss?.(() => {
      this.#databaseHealthy = false;
      this.beginStopping();
    });
    marketData.onStateChange(() => {
      if (this.#phase === "WAITING_FOR_MARKET_DATA" || this.#phase === "READY") {
        void this.refreshReadiness().catch(() => {
          this.#databaseHealthy = false;
        });
      }
    });
  }

  get hotState(): EngineHotState | null {
    return this.#hotState;
  }

  get terminalRecoveryAvailable(): boolean {
    return (
      this.#ownershipAcquired &&
      this.#databaseHealthy &&
      this.#hotState !== null &&
      (this.#phase === "READY" ||
        this.#phase === "WAITING_FOR_MARKET_DATA" ||
        this.#phase === "RECONCILIATION_FAILED")
    );
  }

  get ownsRecoveryAuthority(): boolean {
    return (
      this.#ownershipAcquired &&
      this.#phase !== "STOPPING" &&
      this.#phase !== "STOPPED" &&
      this.#phase !== "FAILED"
    );
  }

  executeTerminalRecoveryAccountCommand<Result>(
    accountId: string,
    operation: (account: HydratedTradingAccount) => Promise<Result>,
  ): Promise<Result> {
    if (!this.terminalRecoveryAvailable)
      throw new EngineRuntimeUnavailableError("Engine terminal recovery ownership is unavailable");
    return this.#executeSerializedAccountCommand(accountId, () => {
      const account = this.#hotState!.requireAccount(accountId);
      if (!this.terminalRecoveryAvailable || account.status !== "BREACH_PROCESSING")
        throw new EngineRuntimeUnavailableError(
          "Only durable breach-processing authority can reduce terminal exposure",
        );
      return operation(account);
    });
  }

  /** Operational news recovery keeps ownership, per-account reconciliation and
   * the normal database day/risk fences. Only global quote readiness is relaxed:
   * each close still needs its own genuine executable quote and market session. */
  executeNewsRecoveryAccountCommand<Result>(
    accountId: string,
    operation: (account: HydratedTradingAccount) => Promise<Result>,
  ): Promise<Result> {
    if (!this.terminalRecoveryAvailable)
      throw new EngineRuntimeUnavailableError("News recovery ownership unavailable");
    this.#assertAccountVerified(accountId);
    return this.#executeSerializedAccountCommand(accountId, () => {
      if (!this.terminalRecoveryAvailable)
        throw new EngineRuntimeUnavailableError("News recovery ownership lost");
      this.#assertAccountVerified(accountId);
      const account = this.#hotState!.requireAccount(accountId);
      if (account.purpose !== "FUNDED" || !["ACTIVE", "BREACH_PROCESSING"].includes(account.status))
        throw new EngineRuntimeUnavailableError("News recovery account unavailable");
      return operation(account);
    });
  }

  executeFridayRecoveryAccountCommand<Result>(
    accountId: string,
    operation: (account: HydratedTradingAccount) => Promise<Result>,
  ): Promise<Result> {
    if (!this.terminalRecoveryAvailable)
      throw new EngineRuntimeUnavailableError("Friday recovery ownership is unavailable");
    return this.#executeSerializedAccountCommand(accountId, () => {
      const account = this.#hotState!.requireAccount(accountId);
      if (
        !this.terminalRecoveryAvailable ||
        !["ACTIVE", "BREACH_PROCESSING"].includes(account.status)
      )
        throw new EngineRuntimeUnavailableError("Friday recovery account is unavailable");
      // Persistence requires a durable due intent/attempt and a verified executable session.
      return operation(account);
    });
  }

  async synchronizeTerminalAccount(accountId: string): Promise<boolean> {
    if (!this.terminalRecoveryAvailable)
      throw new EngineRuntimeUnavailableError("Engine terminal recovery ownership is unavailable");
    return this.#trackCommand(
      this.#commands.run(accountId, async () => {
        if (!this.terminalRecoveryAvailable)
          throw new EngineRuntimeUnavailableError(
            "Engine terminal recovery ownership is unavailable",
          );
        const snapshot = await this.repository.load();
        if (!this.terminalRecoveryAvailable)
          throw new EngineRuntimeUnavailableError("Engine terminal recovery ownership was lost");
        const account = snapshot.accounts.find((item) => item.id === accountId);
        if (account?.status !== "BREACH_PROCESSING") return false;
        this.#hotState!.removeAccount(accountId);
        this.#hotState!.addAccount(account);
        this.synchronizeMarketDataRequirements();
        return true;
      }),
    );
  }

  isAccountQuarantined(accountId: string): boolean {
    this.#validateDailyRiskTradingDay();
    return this.#reconciliationIssues.some((issue) => issue.tradingAccountId === accountId);
  }

  onReady(handler: () => void | Promise<void>): () => void {
    this.#readyHandlers.add(handler);
    return () => this.#readyHandlers.delete(handler);
  }

  status(): EngineRuntimeStatus {
    if (this.#phase === "READY" || this.#phase === "WAITING_FOR_MARKET_DATA") {
      this.#validateDailyRiskTradingDay();
    }
    return Object.freeze({
      phase: this.#phase,
      ready: this.#phase === "READY" && this.#databaseHealthy,
      realtimeReady:
        (this.#phase === "READY" || this.#phase === "WAITING_FOR_MARKET_DATA") &&
        this.#databaseHealthy &&
        this.#ownershipAcquired &&
        this.#hotState !== null,
      instanceId: this.instanceId,
      ownershipMode: "SINGLE" as const,
      databaseHealthy: this.#databaseHealthy,
      accountCount: this.#hotState?.accountCount ?? 0,
      positionCount: this.#hotState?.positionCount ?? 0,
      pendingOrderCount: this.#hotState?.pendingOrderCount ?? 0,
      acceptedOrderCount: this.#hotState?.acceptedOrderCount ?? 0,
      symbolCount: this.#hotState?.symbols.length ?? 0,
      reconciliationIssues: this.#reconciliationIssues,
    });
  }

  executeAccountCommand<Result>(
    accountId: string,
    operation: (account: HydratedTradingAccount) => Promise<Result>,
  ): Promise<Result> {
    this.#assertAcceptingCommands();
    this.#assertAccountVerified(accountId);
    return this.#executeSerializedAccountCommand(accountId, () => {
      this.#assertAcceptingCommands();
      this.#assertAccountVerified(accountId);
      const account = this.#hotState?.requireAccount(accountId);
      if (account === undefined) {
        throw new EngineRuntimeUnavailableError("Engine hot state is absent");
      }
      return operation(account);
    });
  }

  executeAcceptedTickAccountCommand<Result>(
    capability: unknown,
    accountId: string,
    operation: (account: HydratedTradingAccount) => Promise<Result>,
  ): Promise<Result> {
    this.#assertAcceptedTickCommandReady(capability);
    this.#assertAccountVerified(accountId);
    return this.#executeSerializedAccountCommand(accountId, () => {
      this.#assertAcceptedTickCommandReady(capability);
      this.#assertAccountVerified(accountId);
      const account = this.#hotState?.requireAccount(accountId);
      if (account === undefined) {
        throw new EngineRuntimeUnavailableError("Engine hot state is absent");
      }
      return operation(account);
    });
  }

  executeReplaySafeAccountCommand<Result>(
    accountId: string,
    operation: (
      account: HydratedTradingAccount,
      assertReadyForNewCommand: () => void,
    ) => Promise<Result>,
  ): Promise<Result> {
    this.#assertReplayAvailable();
    this.#assertAccountVerified(accountId);
    return this.#executeSerializedAccountCommand(accountId, () => {
      this.#assertReplayAvailable();
      this.#assertAccountVerified(accountId);
      const account = this.#hotState?.requireAccount(accountId);
      if (account === undefined) {
        throw new EngineRuntimeUnavailableError("Engine hot state is absent");
      }
      return operation(account, () => {
        this.#assertAcceptingCommands();
        this.#assertAccountVerified(accountId);
      });
    });
  }

  addHydratedAccount(account: HydratedTradingAccount): Promise<boolean> {
    this.#assertAcceptingCommands();
    const result = this.#commands.run(account.id, () => {
      this.#assertAcceptingCommands();
      const hotState = this.#hotState;
      if (hotState === null) {
        throw new EngineRuntimeUnavailableError("Engine hot state is absent");
      }
      const existing = hotState.getAccount(account.id);
      if (existing !== undefined) return Promise.resolve(false);
      this.#assertHydratedDailyRiskTradingDay(account);
      hotState.addAccount(account);
      this.synchronizeMarketDataRequirements();
      return Promise.resolve(true);
    });
    return this.#trackCommand(result);
  }

  synchronizeHydratedAccount(account: HydratedTradingAccount): Promise<boolean> {
    this.#assertAcceptingCommands();
    const result = this.#commands.run(account.id, () => {
      this.#assertAcceptingCommands();
      const hotState = this.#hotState;
      if (hotState === null) {
        throw new EngineRuntimeUnavailableError("Engine hot state is absent");
      }
      const existing = hotState.getAccount(account.id);
      if (existing !== undefined && existing.version >= account.version) {
        return Promise.resolve(false);
      }
      this.#assertHydratedDailyRiskTradingDay(account);
      if (existing !== undefined) hotState.removeAccount(account.id);
      hotState.addAccount(account);
      this.synchronizeMarketDataRequirements();
      return Promise.resolve(true);
    });
    return this.#trackCommand(result);
  }

  removeHydratedAccount(accountId: string): Promise<boolean> {
    this.#assertAcceptingCommands();
    const result = this.#commands.run(accountId, () => {
      this.#assertAcceptingCommands();
      const hotState = this.#hotState;
      if (hotState === null) {
        throw new EngineRuntimeUnavailableError("Engine hot state is absent");
      }
      const removed = hotState.removeAccount(accountId);
      if (removed === undefined) return Promise.resolve(false);
      this.synchronizeMarketDataRequirements();
      return Promise.resolve(true);
    });
    return this.#trackCommand(result);
  }

  #executeSerializedAccountCommand<Result>(
    accountId: string,
    operation: () => Promise<Result>,
  ): Promise<Result> {
    this.#hotState?.requireAccount(accountId);
    const result = this.#commands.run(accountId, operation);
    return this.#trackCommand(result);
  }

  #trackCommand<Result>(result: Promise<Result>): Promise<Result> {
    const settlement = result.then(
      () => undefined,
      () => undefined,
    );
    this.#inFlightAccountCommands.add(settlement);
    void settlement.then(() => this.#inFlightAccountCommands.delete(settlement));
    return result;
  }

  synchronizeMarketDataRequirements(): void {
    const hotState = this.#hotState;
    if (hotState === null) throw new EngineRuntimeUnavailableError("Engine hot state is absent");
    this.marketData.updateRequiredSymbols(this.#verifiedSymbols());
    if (this.#phase === "READY" && !this.marketData.isReady()) {
      this.#phase = "WAITING_FOR_MARKET_DATA";
    }
  }

  /** Used inside an already serialized replay command. The historical response
   * remains immutable, while hot balances, positions and risk come from current
   * database truth rather than an earlier execution's response snapshot. */
  async rehydrateSerializedAccount(accountId: string): Promise<void> {
    const snapshot = await this.repository.load();
    const account = snapshot.accounts.find((a) => a.id === accountId);
    if (account === undefined)
      throw new EngineRuntimeUnavailableError("Replay account is no longer Engine-owned");
    this.#assertHydratedDailyRiskTradingDay(account);
    this.#hotState!.removeAccount(accountId);
    this.#hotState!.addAccount(account);
    this.synchronizeMarketDataRequirements();
  }

  async rehydrateSerializedFridayRecovery(accountId: string): Promise<void> {
    if (!this.terminalRecoveryAvailable)
      throw new EngineRuntimeUnavailableError("Friday recovery ownership unavailable");
    const snapshot = await this.repository.load();
    if (!this.terminalRecoveryAvailable)
      throw new EngineRuntimeUnavailableError("Friday recovery ownership lost");
    const account = snapshot.accounts.find((account) => account.id === accountId);
    if (!account) throw new EngineRuntimeUnavailableError("Friday recovery account unavailable");
    const issues = reconcileHydratedState(
      { accounts: [account], hydratedAt: this.clock.now() },
      this.clock.now().toISOString().slice(0, 10),
    );
    const existing = new Set(
      this.#reconciliationIssues
        .filter((issue) => issue.tradingAccountId === accountId)
        .map((issue) => issue.code),
    );
    const newIssues = issues.filter((issue) => !existing.has(issue.code));
    if (newIssues.length) this.#blockDailyRisk(newIssues);
    this.#hotState!.removeAccount(accountId);
    this.#hotState!.addAccount(account);
    this.synchronizeMarketDataRequirements();
  }

  async start(): Promise<EngineRuntimeStatus> {
    if (this.#phase !== "STARTING" && this.#phase !== "STOPPED") return this.status();
    this.#stopPromise = undefined;
    this.#phase = "ACQUIRING_OWNERSHIP";
    try {
      this.#ownershipAcquired = await this.ownership.acquire();
      if (!this.#ownershipAcquired) {
        this.#phase = "OWNERSHIP_UNRESOLVED";
        return this.status();
      }

      this.#phase = "HYDRATING";
      let snapshot = await this.repository.load();
      this.#databaseHealthy = true;
      this.#hotState = new EngineHotState(snapshot);

      this.#phase = "RECONCILING";
      let boundaryRecoveryFailed = false;
      if (this.dailyRiskRecovery !== undefined) {
        try {
          await this.dailyRiskRecovery.recover();
        } catch {
          boundaryRecoveryFailed = true;
        }
        if (!this.#ownershipAcquired || this.status().phase === "STOPPING") return this.status();
        snapshot = await this.repository.load();
        this.#hotState = new EngineHotState(snapshot);
      }
      this.#validatedDailyRiskTradingDay = this.clock.now().toISOString().slice(0, 10);
      this.#reconciliationIssues = reconcileHydratedState(
        snapshot,
        this.#validatedDailyRiskTradingDay,
      );
      if (boundaryRecoveryFailed && this.#reconciliationIssues.length === 0) {
        this.#reconciliationIssues = snapshot.accounts.map((account) => ({
          code: "DAILY_RISK_HISTORY_UNPROVEN" as const,
          tradingAccountId: account.id,
          reason: "UTC_BOUNDARY_BATCH_INCOMPLETE",
        }));
      }
      if (!boundaryRecoveryFailed)
        await this.dailyRiskRecovery?.quarantine?.(this.#reconciliationIssues);
      if (boundaryRecoveryFailed || !this.#hasIndependentAccounts()) {
        this.#phase = "RECONCILIATION_FAILED";
        this.marketData.updateRequiredSymbols(this.#verifiedSymbols());
        await this.marketData.start(this.#verifiedSymbols());
        return this.status();
      }

      this.#phase = "STARTING_MARKET_DATA";
      this.marketData.updateRequiredSymbols(this.#verifiedSymbols());
      await this.marketData.start(this.#verifiedSymbols());
      if (!this.#ownershipAcquired || this.status().phase === "STOPPING") return this.status();
      if (!this.#validateDailyRiskTradingDay()) return this.status();
      if (!this.marketData.reconcile()) {
        this.#phase = "WAITING_FOR_MARKET_DATA";
        return this.status();
      }

      this.#phase = "READY";
      await this.#notifyReady();
      return this.status();
    } catch (error: unknown) {
      this.#databaseHealthy = false;
      this.#phase = "FAILED";
      if (this.#ownershipAcquired) {
        this.marketData.stopAccepting();
        await this.marketData.stop();
        await this.ownership.release();
        this.#ownershipAcquired = false;
      }
      throw error;
    }
  }

  async refreshReadiness(): Promise<EngineRuntimeStatus> {
    if (
      this.#phase === "STOPPING" ||
      this.#phase === "STOPPED" ||
      this.#phase === "FAILED" ||
      this.#phase === "OWNERSHIP_UNRESOLVED" ||
      this.#phase === "RECONCILIATION_FAILED" ||
      this.#phase === "STARTING_MARKET_DATA"
    ) {
      return this.status();
    }
    this.#databaseHealthy = await this.repository.ping();
    if (!this.#databaseHealthy) return this.status();
    if (!this.#validateDailyRiskTradingDay()) return this.status();
    if (this.#phase === "WAITING_FOR_MARKET_DATA" && this.marketData.reconcile()) {
      this.#phase = "READY";
      await this.#notifyReady();
    } else if (this.#phase === "READY" && !this.marketData.isReady()) {
      this.#phase = "WAITING_FOR_MARKET_DATA";
    }
    return this.status();
  }

  /** Ownership remains held; admission closes before draining. Market observations
   * stay available so exact boundary quotes can be recorded while writes are frozen. */
  async reconcileBoundaryQuoteConflict(): Promise<EngineRuntimeStatus> {
    // A pass already in progress may have read history before the conflict
    // committed. Always perform a fresh pass after that pass has drained.
    await this.#dailyRecoveryPromise;
    return this.reconcileDailyBoundary();
  }

  reconcileDailyBoundary(): Promise<EngineRuntimeStatus> {
    if (
      this.dailyRiskRecovery === undefined ||
      !this.#ownershipAcquired ||
      this.#phase === "STOPPING" ||
      this.#phase === "STOPPED" ||
      this.#phase === "FAILED"
    ) {
      return Promise.resolve(this.status());
    }
    this.#dailyRecoveryPromise ??= this.#recoverDailyBoundary().finally(() => {
      this.#dailyRecoveryPromise = undefined;
    });
    return this.#dailyRecoveryPromise;
  }

  async #recoverDailyBoundary(): Promise<EngineRuntimeStatus> {
    this.#phase = "RECONCILING";
    await Promise.all([...this.#inFlightAccountCommands]);
    if (!this.#ownershipAcquired || this.status().phase === "STOPPING") return this.status();
    try {
      await this.dailyRiskRecovery!.recover();
      if (!this.#ownershipAcquired || this.status().phase === "STOPPING") return this.status();
      const snapshot = await this.repository.load();
      this.#hotState = new EngineHotState(snapshot);
      this.#databaseHealthy = true;
      this.#validatedDailyRiskTradingDay = this.clock.now().toISOString().slice(0, 10);
      this.#reconciliationIssues = reconcileHydratedState(
        snapshot,
        this.#validatedDailyRiskTradingDay,
      );
      await this.dailyRiskRecovery?.quarantine?.(this.#reconciliationIssues);
      if (!this.#hasIndependentAccounts()) {
        this.#phase = "RECONCILIATION_FAILED";
        this.marketData.updateRequiredSymbols(this.#verifiedSymbols());
        await this.marketData.start(this.#verifiedSymbols());
        return this.status();
      }
      this.#phase = "STARTING_MARKET_DATA";
      this.marketData.updateRequiredSymbols(this.#verifiedSymbols());
      await this.marketData.start(this.#verifiedSymbols());
      if (!this.#ownershipAcquired || this.status().phase === "STOPPING") return this.status();
      this.#phase = this.marketData.reconcile() ? "READY" : "WAITING_FOR_MARKET_DATA";
      if (this.#phase === "READY") await this.#notifyReady();
      return this.status();
    } catch (error: unknown) {
      if (!this.#ownershipAcquired || this.status().phase === "STOPPING") return this.status();
      this.#databaseHealthy = false;
      this.#phase = "RECONCILIATION_FAILED";
      throw error;
    }
  }

  beginStopping(): EngineRuntimeStatus {
    if (this.#phase !== "STOPPED") {
      this.#phase = "STOPPING";
      this.marketData.stopAccepting();
    }
    return this.status();
  }

  stop(): Promise<EngineRuntimeStatus> {
    this.beginStopping();
    this.#stopPromise ??= this.#finishStop();
    return this.#stopPromise;
  }

  async #finishStop(): Promise<EngineRuntimeStatus> {
    await this.marketData.stop();
    while (this.#inFlightAccountCommands.size > 0) {
      await Promise.all([...this.#inFlightAccountCommands]);
    }
    // Keep ownership until any already-running recovery transaction has ended.
    // Its callback sees STOPPING and prevents further account/cutover work.
    await this.#dailyRecoveryPromise?.catch(() => undefined);
    if (this.#ownershipAcquired) {
      await this.ownership.release();
      this.#ownershipAcquired = false;
    }
    this.#databaseHealthy = false;
    this.#hotState = null;
    this.#phase = "STOPPED";
    return this.status();
  }

  #assertAcceptingCommands(): void {
    this.#assertDailyRiskTradingDay();
    if (this.#phase !== "READY" || !this.#databaseHealthy || !this.marketData.isReady()) {
      throw new EngineRuntimeUnavailableError("Engine is not ready to accept account commands");
    }
  }

  #assertAcceptedTickCommandReady(capability: unknown): void {
    this.#assertDailyRiskTradingDay();
    if (
      (this.#phase !== "READY" &&
        this.#phase !== "WAITING_FOR_MARKET_DATA" &&
        this.#phase !== "STOPPING") ||
      !this.#databaseHealthy ||
      !this.#ownershipAcquired ||
      this.marketData.isReadyForAcceptedTick?.(capability) !== true
    ) {
      throw new EngineRuntimeUnavailableError(
        "Engine is not ready to process an accepted market tick",
      );
    }
  }

  #assertReplayAvailable(): void {
    this.#assertDailyRiskTradingDay();
    if (
      (this.#phase !== "READY" && this.#phase !== "WAITING_FOR_MARKET_DATA") ||
      !this.#databaseHealthy ||
      !this.#ownershipAcquired
    ) {
      throw new EngineRuntimeUnavailableError("Engine cannot safely serve durable replay");
    }
  }

  async #notifyReady(): Promise<void> {
    await Promise.allSettled(
      [...this.#readyHandlers].map((handler) => Promise.resolve().then(handler)),
    );
  }

  #assertHydratedDailyRiskTradingDay(account: HydratedTradingAccount): void {
    const issues = reconcileHydratedState(
      { accounts: [account], hydratedAt: this.clock.now() },
      this.clock.now().toISOString().slice(0, 10),
    );
    if (issues.length === 0) return;
    this.#blockDailyRisk(issues);
    throw new EngineRuntimeUnavailableError("Authoritative account reconciliation is required");
  }

  #assertDailyRiskTradingDay(): void {
    if (!this.#validateDailyRiskTradingDay()) {
      throw new EngineRuntimeUnavailableError("Authoritative daily-risk recovery is required");
    }
  }

  #validateDailyRiskTradingDay(): boolean {
    if (this.#hotState === null) return false;
    const requiredTradingDay = this.clock.now().toISOString().slice(0, 10);
    if (requiredTradingDay === this.#validatedDailyRiskTradingDay)
      return this.#hasIndependentAccounts();
    this.#validatedDailyRiskTradingDay = requiredTradingDay;
    const issues = this.#hotState.accountIds.flatMap((accountId) => {
      const issue = reconcileDailyRiskTradingDay(
        this.#hotState!.requireAccount(accountId),
        requiredTradingDay,
      );
      return issue === null ? [] : [issue];
    });
    if (issues.length !== 0) this.#blockDailyRisk(issues);
    return this.#hasIndependentAccounts();
  }

  #assertAccountVerified(accountId: string): void {
    if (this.isAccountQuarantined(accountId))
      throw new EngineRuntimeUnavailableError(
        "Account is quarantined pending authoritative reconciliation",
      );
  }

  #hasIndependentAccounts(): boolean {
    if (this.#hotState === null) return false;
    if (this.#reconciliationIssues.length === 0) return true;
    const quarantined = new Set(this.#reconciliationIssues.map((issue) => issue.tradingAccountId));
    return this.#hotState.accountIds.some(
      (id) => this.#hotState!.requireAccount(id).status === "ACTIVE" && !quarantined.has(id),
    );
  }

  #verifiedSymbols(): readonly string[] {
    if (this.#hotState === null) return [];
    const quarantined = new Set(this.#reconciliationIssues.map((issue) => issue.tradingAccountId));
    return [
      ...new Set(
        this.#hotState.accountIds.flatMap((id) => {
          const account = this.#hotState!.requireAccount(id);
          // Terminal reduction still needs genuine quotes while regular admission is quarantined.
          if (quarantined.has(id) && account.status !== "BREACH_PROCESSING") return [];
          return [
            ...account.positions.flatMap((position) => pnlDependencySymbols(position.symbol)),
            ...account.pendingOrders.map((order) => order.symbol),
            ...account.acceptedOrders.map((order) => order.symbol),
            ...(account.triggeredOrders ?? []).map((order) => order.symbol),
          ];
        }),
      ),
    ].sort();
  }

  #blockDailyRisk(issues: readonly EngineReconciliationIssue[]): void {
    this.#reconciliationIssues = Object.freeze([...this.#reconciliationIssues, ...issues]);
    if (
      !this.#hasIndependentAccounts() &&
      this.#phase !== "STOPPING" &&
      this.#phase !== "STOPPED"
    ) {
      this.#phase = "RECONCILIATION_FAILED";
    }
    if (this.#hotState !== null) this.marketData.updateRequiredSymbols(this.#verifiedSymbols());
  }
}
