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
  | "RECOVERING_OBLIGATIONS"
  | "RECOVERY_FAILED"
  | "READY"
  | "STOPPING"
  | "STOPPED"
  | "FAILED";

export interface EngineRuntimeStatus {
  readonly phase: EngineRuntimePhase;
  /** Authoritative command service: ownership, database, hydrated and reconciled state, healthy
   * accepted-tick processing and completed mandatory recovery. Each operation still needs its
   * own executable symbols and account risk authority; see `EngineReadinessReport`. */
  readonly ready: boolean;
  readonly recovery: EngineRecoveryStatus["state"];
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

export const ENGINE_READINESS_CONTRACT = "engine-readiness/v2";

/** What the 5 s daily-boundary tick should do (R-07). */
export type DailyBoundaryWork = "FULL" | "ACCOUNTS" | "NONE";

/** Every tick this close before 00:00 UTC runs the full pass. */
export const DAILY_BOUNDARY_FULL_PASS_WINDOW_MILLISECONDS = 120_000;

/** At most this many quarantined accounts are re-checked by one per-account pass. */
export const ACCOUNT_RECONCILIATION_BATCH_SIZE = 16;

/** Phases that own their first pass themselves (startup, a running pass) or have no authority. */
const PHASES_WITHOUT_DAILY_PASS_DUTY: ReadonlySet<EngineRuntimePhase> = new Set([
  "STARTING",
  "ACQUIRING_OWNERSHIP",
  "OWNERSHIP_UNRESOLVED",
  "HYDRATING",
  "RECONCILING",
  "STOPPING",
  "STOPPED",
  "FAILED",
]);

/** True from 120 s before the next 00:00 UTC until that boundary. */
function withinDailyBoundaryFullPassWindow(now: Date): boolean {
  const nextBoundary = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return nextBoundary - now.getTime() <= DAILY_BOUNDARY_FULL_PASS_WINDOW_MILLISECONDS;
}

/** Every symbol an account's exposure needs quotes for. */
function accountRequiredSymbols(account: HydratedTradingAccount): string[] {
  return [
    ...account.positions.flatMap((position) => pnlDependencySymbols(position.symbol)),
    ...account.pendingOrders.map((order) => order.symbol),
    ...account.acceptedOrders.map((order) => order.symbol),
    ...(account.triggeredOrders ?? []).map((order) => order.symbol),
  ];
}

/** FULL near 00:00 UTC, on RECONCILIATION_FAILED, or while today's UTC day has no successful
 * full pass (including one invalidated by a failed quarantine write); ACCOUNTS when a serving
 * Engine has quarantined accounts; otherwise NONE. A quarantined account alone never asks for
 * the full pass, so it can never hold every other trader behind RECONCILING. */
export function selectDailyBoundaryWork(input: {
  readonly now: Date;
  readonly phase: EngineRuntimePhase;
  readonly issueCount: number;
  readonly lastFullPassDay: string | undefined;
}): DailyBoundaryWork {
  const { now, phase, issueCount, lastFullPassDay } = input;
  if (withinDailyBoundaryFullPassWindow(now) || phase === "RECONCILIATION_FAILED") return "FULL";
  if (
    !PHASES_WITHOUT_DAILY_PASS_DUTY.has(phase) &&
    lastFullPassDay !== now.toISOString().slice(0, 10)
  )
    return "FULL";
  if ((phase === "READY" || phase === "WAITING_FOR_MARKET_DATA") && issueCount > 0)
    return "ACCOUNTS";
  return "NONE";
}

/** Separated readiness dimensions (CTO-PV1-002). Process liveness is `/live`. `serviceReady`
 * is `/ready`: authoritative command service with mandatory recovery complete. Trading
 * admission is reported per dimension and never coupled to every symbol being fresh: one
 * unavailable symbol or account narrows admission to PARTIAL, it never halts healthy accounts. */
export interface EngineReadinessReport {
  readonly contract: typeof ENGINE_READINESS_CONTRACT;
  readonly phase: EngineRuntimePhase;
  readonly serviceReady: boolean;
  /** Ownership, database, hydrated state and healthy provider/accepted-tick processing. */
  readonly sharedAuthority: boolean;
  readonly ownership: boolean;
  readonly database: boolean;
  readonly marketDataAuthority: boolean;
  readonly recovery: EngineRecoveryStatus["state"];
  readonly configuredSymbols: number;
  readonly executableSymbols: number;
  readonly unavailableRequiredSymbols: readonly string[];
  readonly accountCount: number;
  /** Accounts refused new exposure by their own scope: unavailable risk evidence or symbols,
   * a pending claim, a hold or a quarantine. */
  readonly riskRestrictedAccounts: number;
  readonly quarantinedAccounts: number;
  /** Accounts under a pending shared durable risk hold (migration 0048); included in
   * `riskRestrictedAccounts`. */
  readonly riskHoldAccounts: number;
  /** This tenure's durable risk continuity: OPEN while proven, UNPROVEN after a failed
   * observation (the successor will contain it), NOT_CONFIGURED without a continuity port. */
  readonly riskContinuity: string;
  /** AVAILABLE only when the service is ready and nothing is restricted; PARTIAL when some
   * symbols or accounts are; UNAVAILABLE when the service is not ready or nothing executes. */
  readonly tradingAdmission: "AVAILABLE" | "PARTIAL" | "UNAVAILABLE";
}

/** Typed cause of a runtime refusal. Callers branch on this, never on message text. */
export type EngineRuntimeUnavailableReason =
  | "RUNTIME_NOT_READY"
  | "RUNTIME_RECONCILING"
  | "RECONCILIATION_FAILED"
  | "RUNTIME_RECOVERING"
  | "MANDATORY_RECOVERY_FAILED"
  | "RUNTIME_STOPPING"
  | "DATABASE_UNHEALTHY"
  | "OWNERSHIP_UNAVAILABLE"
  | "HOT_STATE_UNAVAILABLE"
  | "DAILY_RISK_AUTHORITY_UNAVAILABLE"
  | "MARKET_DATA_UNAVAILABLE"
  /** PF-07: transient; shared authority is held but an accepted tick is queued or in flight.
   * Admission waits for the drain (outside the account lane) before it re-checks everything. */
  | "ACCEPTED_TICK_IN_FLIGHT"
  | "ACCOUNT_QUARANTINED"
  | "ACCOUNT_RESTRICTED"
  | "ACCOUNT_NOT_OWNED"
  | "RISK_OBLIGATION_PENDING"
  | "ACCOUNT_RISK_HOLD"
  | "ACCOUNT_RISK_UNAVAILABLE";

/** GLOBAL refusals affect every account; ACCOUNT refusals are contained to one account. */
export type EngineRuntimeUnavailableScope = "GLOBAL" | "ACCOUNT";

const ACCOUNT_SCOPED_UNAVAILABLE_REASONS: ReadonlySet<EngineRuntimeUnavailableReason> = new Set([
  "ACCOUNT_QUARANTINED",
  "ACCOUNT_RESTRICTED",
  "ACCOUNT_NOT_OWNED",
  "RISK_OBLIGATION_PENDING",
  "ACCOUNT_RISK_HOLD",
  "ACCOUNT_RISK_UNAVAILABLE",
]);

export class EngineRuntimeUnavailableError extends Error {
  override readonly name = "EngineRuntimeUnavailableError";
  readonly code = "ENGINE_NOT_READY";
  readonly scope: EngineRuntimeUnavailableScope;

  constructor(
    message: string,
    readonly reason: EngineRuntimeUnavailableReason = "RUNTIME_NOT_READY",
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.scope = ACCOUNT_SCOPED_UNAVAILABLE_REASONS.has(reason) ? "ACCOUNT" : "GLOBAL";
  }
}

/** Durable obligation registries. `load` runs after hydration and before market data or any
 * command is admitted. `recover` is mandatory recovery: every pass into READY awaits it, and a
 * rejection keeps the Engine non-ready. Commands it issues carry the recovery capability, the
 * only admission while ordinary commands are still closed. */
export interface EngineRecoveryParticipant {
  load(): Promise<void>;
  recover?(capability: object): Promise<void>;
}

export interface EngineRecoveryStatus {
  readonly state: "PENDING" | "RUNNING" | "COMPLETE" | "FAILED";
  readonly failedAt: string | null;
  readonly failureCount: number;
  readonly failures: readonly string[];
}

/** Durable risk continuity for one ownership tenure (CTO-PV1-004). `open` runs after ownership
 * is acquired and before hydration, market data or any command: it contains every interval a
 * predecessor could not prove complete and must succeed, or startup fails closed. `close` runs
 * on stop while ownership is still held and closes the tenure clean only on positive proof. */
export interface EngineRiskContinuityPort {
  open(): Promise<void>;
  close(): Promise<void>;
  status?(): { readonly state: string };
}

/** Account-scoped risk containment owned by live risk. A pending breach claim fences every
 * version-changing command so the version-guarded claim is applied first; unavailable risk
 * evidence fences only risk-increasing admission. */
export interface EngineAccountRiskFence {
  pendingBreachClaim(accountId: string): boolean;
  newExposureRestriction(accountId: string): EngineRuntimeUnavailableReason | null;
  heldAccountCount?(): number;
}

/** Bounded retry of the non-stealing `acquire()` while another session still holds ownership
 * (R-01 b: a successor started right after a hard kill can briefly see the predecessor's PG
 * backend). Absent = one attempt, the historical behaviour. */
export interface EngineOwnershipAcquirePolicy {
  /** Total time `start()` keeps retrying. 0 = a single attempt. */
  readonly windowMilliseconds: number;
  readonly initialBackoffMilliseconds: number;
  readonly maxBackoffMilliseconds: number;
  /** Test seams; production uses `setTimeout` and `performance.now()`. */
  readonly sleep?: (milliseconds: number) => Promise<void>;
  readonly monotonicNow?: () => number;
}

export interface EngineRuntimeOptions {
  readonly ownershipAcquire?: EngineOwnershipAcquirePolicy;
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
  readonly #recoveryParticipants = new Set<EngineRecoveryParticipant>();
  readonly #recoveryCapabilities = new WeakSet<object>();
  #recoveryPromise: Promise<void> | undefined;
  #recoveryState: EngineRecoveryStatus["state"] = "PENDING";
  #recoveryFailures: readonly string[] = Object.freeze([]);
  #recoveryFailedAt: Date | undefined;
  #recoveryFailureCount = 0;
  #recoveryRetryAt = 0;
  #accountRiskFence: EngineAccountRiskFence | undefined;
  #riskContinuity: EngineRiskContinuityPort | undefined;
  #stopPromise: Promise<EngineRuntimeStatus> | undefined;
  #dailyRecoveryPromise: Promise<EngineRuntimeStatus> | undefined;
  /** UTC day of the last full pass whose quarantine write succeeded; cleared when one fails. */
  #lastFullPassDay: string | undefined;
  /** Bumped by every full pass; a per-account result from an older generation is discarded. */
  #boundaryGeneration = 0;
  #accountReconciliationPromise: Promise<void> | undefined;
  #accountReconciliationCursor: string | undefined;
  /** Per account, the sorted issue codes whose quarantine the per-account pass last wrote. */
  readonly #accountQuarantineWritten = new Map<string, string>();

  constructor(
    readonly instanceId: string,
    private readonly repository: EngineHydrationRepository,
    private readonly ownership: EngineOwnershipPort,
    private readonly marketData: EngineMarketDataPort,
    private readonly clock: Clock = new SystemClock(),
    private readonly dailyRiskRecovery?: EngineDailyRiskRecoveryPort,
    private readonly options: EngineRuntimeOptions = {},
  ) {
    const acquire = options.ownershipAcquire;
    if (
      acquire !== undefined &&
      (!Number.isSafeInteger(acquire.windowMilliseconds) ||
        acquire.windowMilliseconds < 0 ||
        !Number.isSafeInteger(acquire.initialBackoffMilliseconds) ||
        acquire.initialBackoffMilliseconds < 1 ||
        !Number.isSafeInteger(acquire.maxBackoffMilliseconds) ||
        acquire.maxBackoffMilliseconds < acquire.initialBackoffMilliseconds)
    ) {
      throw new RangeError("Engine ownership acquire policy is invalid");
    }
    ownership.onLoss?.(() => {
      this.#databaseHealthy = false;
      this.beginStopping();
    });
    marketData.onStateChange(() => {
      if (
        this.#phase === "WAITING_FOR_MARKET_DATA" ||
        this.#phase === "READY" ||
        this.#phase === "RECOVERY_FAILED"
      ) {
        void this.refreshReadiness().catch(() => {
          this.#databaseHealthy = false;
        });
      }
    });
  }

  get hotState(): EngineHotState | null {
    return this.#hotState;
  }

  /** UTC day of the last successful full pass, or undefined when none is trusted for today. */
  get lastFullPassDay(): string | undefined {
    return this.#lastFullPassDay;
  }

  get terminalRecoveryAvailable(): boolean {
    return (
      this.#ownershipAcquired &&
      this.#databaseHealthy &&
      this.#hotState !== null &&
      (this.#phase === "READY" ||
        this.#phase === "WAITING_FOR_MARKET_DATA" ||
        this.#phase === "RECOVERING_OBLIGATIONS" ||
        this.#phase === "RECOVERY_FAILED" ||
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
      throw new EngineRuntimeUnavailableError(
        "Engine terminal recovery ownership is unavailable",
        this.#globalUnavailableReason(),
      );
    return this.#executeSerializedAccountCommand(accountId, () => {
      const account = this.#hotState!.requireAccount(accountId);
      if (!this.terminalRecoveryAvailable || account.status !== "BREACH_PROCESSING")
        throw new EngineRuntimeUnavailableError(
          "Only durable breach-processing authority can reduce terminal exposure",
          this.terminalRecoveryAvailable ? "ACCOUNT_RESTRICTED" : this.#globalUnavailableReason(),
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
      throw new EngineRuntimeUnavailableError(
        "News recovery ownership unavailable",
        this.#globalUnavailableReason(),
      );
    this.#assertAccountCommandsAllowed(accountId);
    return this.#executeSerializedAccountCommand(accountId, () => {
      if (!this.terminalRecoveryAvailable)
        throw new EngineRuntimeUnavailableError(
          "News recovery ownership lost",
          this.#globalUnavailableReason(),
        );
      this.#assertAccountCommandsAllowed(accountId);
      const account = this.#hotState!.requireAccount(accountId);
      if (account.purpose !== "FUNDED" || !["ACTIVE", "BREACH_PROCESSING"].includes(account.status))
        throw new EngineRuntimeUnavailableError(
          "News recovery account unavailable",
          "ACCOUNT_RESTRICTED",
        );
      return operation(account);
    });
  }

  executeFridayRecoveryAccountCommand<Result>(
    accountId: string,
    operation: (account: HydratedTradingAccount) => Promise<Result>,
  ): Promise<Result> {
    if (!this.terminalRecoveryAvailable)
      throw new EngineRuntimeUnavailableError(
        "Friday recovery ownership is unavailable",
        this.#globalUnavailableReason(),
      );
    this.#assertNoPendingBreachClaim(accountId);
    return this.#executeSerializedAccountCommand(accountId, () => {
      const account = this.#hotState!.requireAccount(accountId);
      if (
        !this.terminalRecoveryAvailable ||
        !["ACTIVE", "BREACH_PROCESSING"].includes(account.status)
      )
        throw new EngineRuntimeUnavailableError(
          "Friday recovery account is unavailable",
          this.terminalRecoveryAvailable ? "ACCOUNT_RESTRICTED" : this.#globalUnavailableReason(),
        );
      this.#assertNoPendingBreachClaim(accountId);
      // Persistence requires a durable due intent/attempt and a verified executable session.
      return operation(account);
    });
  }

  /** Lifecycle liquidation lane (P4D D6). Admits ACTIVE and LOCKED accounts only: a breach
   * claim, a risk hold or BREACH_PROCESSING defers the duty to the existing breach recovery.
   * Persistence requires the settlement fence and a verified executable session. */
  executeLifecycleRecoveryAccountCommand<Result>(
    accountId: string,
    operation: (account: HydratedTradingAccount) => Promise<Result>,
  ): Promise<Result> {
    if (!this.terminalRecoveryAvailable)
      throw new EngineRuntimeUnavailableError(
        "Lifecycle recovery ownership is unavailable",
        this.#globalUnavailableReason(),
      );
    this.#assertAccountCommandsAllowed(accountId);
    return this.#executeSerializedAccountCommand(accountId, () => {
      const account = this.#hotState!.requireAccount(accountId);
      if (!this.terminalRecoveryAvailable || !["ACTIVE", "LOCKED"].includes(account.status))
        throw new EngineRuntimeUnavailableError(
          "Lifecycle recovery account is unavailable",
          this.terminalRecoveryAvailable ? "ACCOUNT_RESTRICTED" : this.#globalUnavailableReason(),
        );
      this.#assertAccountCommandsAllowed(accountId);
      return operation(account);
    });
  }

  /** Reloads exactly one account from durable truth in its own lane so hot state equals the
   * database for a lifecycle-liquidated account. Never marks READY and never changes the phase. */
  async synchronizeLifecycleAccount(accountId: string): Promise<"SYNCED" | "ABSENT"> {
    const assertOwnership = () => {
      if (!this.terminalRecoveryAvailable)
        throw new EngineRuntimeUnavailableError(
          "Lifecycle recovery ownership is unavailable",
          this.#globalUnavailableReason(),
        );
    };
    assertOwnership();
    return this.#trackCommand(
      this.#commands.run(accountId, async () => {
        assertOwnership();
        const account =
          this.repository.loadAccount !== undefined
            ? await this.repository.loadAccount(accountId)
            : ((await this.repository.load()).accounts.find((item) => item.id === accountId) ??
              null);
        assertOwnership();
        if (account === null) return "ABSENT" as const;
        this.#assertHydratedDailyRiskTradingDay(account);
        if (this.#hotState!.getAccount(accountId) !== undefined)
          this.#hotState!.removeAccount(accountId);
        this.#hotState!.addAccount(account);
        this.synchronizeMarketDataRequirements();
        return "SYNCED" as const;
      }),
    );
  }

  async synchronizeTerminalAccount(accountId: string): Promise<boolean> {
    if (!this.terminalRecoveryAvailable)
      throw new EngineRuntimeUnavailableError(
        "Engine terminal recovery ownership is unavailable",
        this.#globalUnavailableReason(),
      );
    return this.#trackCommand(
      this.#commands.run(accountId, async () => {
        if (!this.terminalRecoveryAvailable)
          throw new EngineRuntimeUnavailableError(
            "Engine terminal recovery ownership is unavailable",
            this.#globalUnavailableReason(),
          );
        const snapshot = await this.repository.load();
        if (!this.terminalRecoveryAvailable)
          throw new EngineRuntimeUnavailableError(
            "Engine terminal recovery ownership was lost",
            this.#globalUnavailableReason(),
          );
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

  /** Best-effort observers notified after READY is published. A handler failure never changes
   * readiness; safety-critical work belongs in a mandatory recovery participant instead. */
  onReady(handler: () => void | Promise<void>): () => void {
    this.#readyHandlers.add(handler);
    return () => this.#readyHandlers.delete(handler);
  }

  /** Participants load durable obligations after hydration and before market data or any
   * command is admitted, and their mandatory `recover` gates every pass into READY. A load
   * failure fails startup closed. */
  registerRecoveryParticipant(participant: EngineRecoveryParticipant): () => void {
    this.#recoveryParticipants.add(participant);
    return () => this.#recoveryParticipants.delete(participant);
  }

  useAccountRiskFence(fence: EngineAccountRiskFence): void {
    this.#accountRiskFence = fence;
  }

  useRiskContinuity(continuity: EngineRiskContinuityPort): void {
    this.#riskContinuity = continuity;
  }

  /** Risk-increasing admission (placement, activation, fill) for one account. Every P&L
   * dependency of its existing exposure, and of `instrument` when given, must have a genuine
   * current quote; unrelated symbols never participate. Callers re-check inside the account
   * lane immediately before the durable write, where persistence revalidates the quote again. */
  assertAccountReadyForNewExposure(accountId: string, instrument?: string): void {
    this.#assertAccountCommandsAllowed(accountId);
    const restriction = this.#accountRiskFence?.newExposureRestriction(accountId) ?? null;
    if (restriction !== null)
      throw new EngineRuntimeUnavailableError(
        "Account risk evidence is unavailable for new exposure",
        restriction,
      );
    const account = this.#hotState?.getAccount(accountId);
    const dependencies = new Set([
      ...(account?.positions ?? []).flatMap((position) => pnlDependencySymbols(position.symbol)),
      ...(instrument === undefined ? [] : pnlDependencySymbols(instrument)),
    ]);
    for (const symbol of [...dependencies].sort()) {
      const unavailable = this.marketData.symbolAvailability?.(symbol) ?? null;
      if (unavailable !== null)
        throw new EngineRuntimeUnavailableError(
          `Account risk evidence for ${symbol} is unavailable: ${unavailable}`,
          "ACCOUNT_RISK_UNAVAILABLE",
        );
    }
  }

  /** A participant proved that a mandatory obligation lost its owner outside a recovery pass.
   * Ordinary admission closes at once and the next readiness refresh retries recovery. */
  requireMandatoryRecovery(reason: string): void {
    if (this.#phase !== "READY" && this.#phase !== "WAITING_FOR_MARKET_DATA") return;
    this.#failRecovery([reason]);
  }

  readiness(): EngineReadinessReport {
    const status = this.status();
    const hotState = this.#hotState;
    const marketDataAuthority = this.marketData.isReady();
    const availability = this.marketData.availability?.() ?? {
      configuredSymbols: 0,
      executableSymbols: 0,
      unavailableRequiredSymbols: [],
    };
    const quarantined = new Set(this.#reconciliationIssues.map((issue) => issue.tradingAccountId));
    // Exactly the account-scoped admission decision, so the report cannot drift from it.
    const riskRestricted =
      hotState?.accountIds.filter((accountId) => {
        if (hotState.requireAccount(accountId).riskAvailability === "UNAVAILABLE") return true;
        try {
          this.assertAccountReadyForNewExposure(accountId);
          return false;
        } catch (error: unknown) {
          if (error instanceof EngineRuntimeUnavailableError && error.scope === "ACCOUNT")
            return true;
          throw error;
        }
      }).length ?? 0;
    const tradingAdmission =
      !status.ready || availability.executableSymbols === 0
        ? "UNAVAILABLE"
        : availability.executableSymbols < availability.configuredSymbols ||
            availability.unavailableRequiredSymbols.length > 0 ||
            riskRestricted > 0 ||
            quarantined.size > 0
          ? "PARTIAL"
          : "AVAILABLE";
    return Object.freeze({
      contract: ENGINE_READINESS_CONTRACT,
      phase: status.phase,
      serviceReady: status.ready,
      sharedAuthority:
        this.#ownershipAcquired &&
        this.#databaseHealthy &&
        hotState !== null &&
        marketDataAuthority,
      ownership: this.#ownershipAcquired,
      database: this.#databaseHealthy,
      marketDataAuthority,
      recovery: this.#recoveryState,
      configuredSymbols: availability.configuredSymbols,
      executableSymbols: availability.executableSymbols,
      unavailableRequiredSymbols: Object.freeze([...availability.unavailableRequiredSymbols]),
      accountCount: status.accountCount,
      riskRestrictedAccounts: riskRestricted,
      quarantinedAccounts: quarantined.size,
      riskHoldAccounts: this.#accountRiskFence?.heldAccountCount?.() ?? 0,
      riskContinuity: this.#riskContinuity?.status?.().state ?? "NOT_CONFIGURED",
      tradingAdmission,
    });
  }

  /** Mandatory recovery dimension for health, operations and tests. */
  recoveryStatus(): EngineRecoveryStatus {
    return Object.freeze({
      state: this.#recoveryState,
      failedAt: this.#recoveryFailedAt?.toISOString() ?? null,
      failureCount: this.#recoveryFailureCount,
      failures: this.#recoveryFailures,
    });
  }

  status(): EngineRuntimeStatus {
    if (this.#phase === "READY" || this.#phase === "WAITING_FOR_MARKET_DATA") {
      this.#validateDailyRiskTradingDay();
    }
    return Object.freeze({
      phase: this.#phase,
      ready: this.#phase === "READY" && this.#databaseHealthy,
      recovery: this.#recoveryState,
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
    this.#assertAccountCommandsAllowed(accountId);
    return this.#executeSerializedAccountCommand(accountId, () => {
      this.#assertAcceptingCommands();
      this.#assertAccountCommandsAllowed(accountId);
      const account = this.#hotState?.requireAccount(accountId);
      if (account === undefined) {
        throw new EngineRuntimeUnavailableError(
          "Engine hot state is absent",
          "HOT_STATE_UNAVAILABLE",
        );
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
    this.#assertAccountCommandsAllowed(accountId);
    return this.#executeSerializedAccountCommand(accountId, () => {
      this.#assertAcceptedTickCommandReady(capability);
      this.#assertAccountCommandsAllowed(accountId);
      const account = this.#hotState?.requireAccount(accountId);
      if (account === undefined) {
        throw new EngineRuntimeUnavailableError(
          "Engine hot state is absent",
          "HOT_STATE_UNAVAILABLE",
        );
      }
      return operation(account);
    });
  }

  /** Applies a stored breach claim ahead of every other version-changing command. It needs
   * ordinary shared authority and a verified account, but no quote and no tick capability. */
  executeRiskClaimAccountCommand<Result>(
    accountId: string,
    operation: (account: HydratedTradingAccount) => Promise<Result>,
  ): Promise<Result> {
    this.#assertRiskClaimReady();
    this.#assertAccountVerified(accountId);
    return this.#executeSerializedAccountCommand(accountId, () => {
      this.#assertRiskClaimReady();
      this.#assertAccountVerified(accountId);
      return operation(this.#hotState!.requireAccount(accountId));
    });
  }

  /** Pure risk observation while shared command authority is temporarily unavailable. It runs
   * in the account lane against the current immutable account epoch and may only record
   * evidence; it never changes hot or durable account state. */
  executeRiskObservationAccountCommand<Result>(
    accountId: string,
    operation: (account: HydratedTradingAccount) => Promise<Result>,
  ): Promise<Result> {
    this.#assertRiskObservationReady();
    this.#assertAccountVerified(accountId);
    return this.#executeSerializedAccountCommand(accountId, () => {
      this.#assertRiskObservationReady();
      this.#assertAccountVerified(accountId);
      return operation(this.#hotState!.requireAccount(accountId));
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
        throw new EngineRuntimeUnavailableError(
          "Engine hot state is absent",
          "HOT_STATE_UNAVAILABLE",
        );
      }
      return operation(account, () => {
        this.#assertAcceptingCommands();
        this.assertAccountReadyForNewExposure(accountId);
      });
    });
  }

  addHydratedAccount(account: HydratedTradingAccount): Promise<boolean> {
    this.#assertAcceptingCommands();
    const result = this.#commands.run(account.id, () => {
      this.#assertAcceptingCommands();
      const hotState = this.#hotState;
      if (hotState === null) {
        throw new EngineRuntimeUnavailableError(
          "Engine hot state is absent",
          "HOT_STATE_UNAVAILABLE",
        );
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
        throw new EngineRuntimeUnavailableError(
          "Engine hot state is absent",
          "HOT_STATE_UNAVAILABLE",
        );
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
        throw new EngineRuntimeUnavailableError(
          "Engine hot state is absent",
          "HOT_STATE_UNAVAILABLE",
        );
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
    if (hotState === null)
      throw new EngineRuntimeUnavailableError(
        "Engine hot state is absent",
        "HOT_STATE_UNAVAILABLE",
      );
    this.marketData.updateRequiredSymbols(this.#verifiedSymbols());
    if (this.#phase === "READY" && !this.#marketDataAuthority()) {
      this.#phase = "WAITING_FOR_MARKET_DATA";
    }
  }

  /** PF-07: resolves true once no accepted tick is queued or in flight; false on timeout, on
   * lost market-data authority, or when the port cannot wait. Holds no account lane. */
  awaitAcceptedTickDrain(timeoutMilliseconds: number): Promise<boolean> {
    return (
      this.marketData.whenAcceptedTicksDrained?.(timeoutMilliseconds) ?? Promise.resolve(false)
    );
  }

  /** PF-07: READY is left only on a genuine market-data authority loss. A tick in flight is
   * transient: it blocks admission (`isReady()`) but never costs READY and a full mandatory
   * recovery pass. */
  #marketDataAuthority(): boolean {
    return this.marketData.hasProcessAuthority?.() ?? this.marketData.isReady();
  }

  /** Owner recovery for a durable obligation: PostgreSQL proves an ACTIVE account with open
   * exposure that hot state lacks. Reloads exactly that account from durable truth in its lane
   * under current ownership. False means hydration does not own the account at all. */
  restoreAccountOwnership(accountId: string): Promise<boolean> {
    const assertAuthority = () => {
      if (!this.ownsRecoveryAuthority || !this.#databaseHealthy || this.#hotState === null)
        throw new EngineRuntimeUnavailableError(
          "Engine ownership is unavailable for account owner recovery",
          this.#globalUnavailableReason(),
        );
    };
    assertAuthority();
    return this.#trackCommand(
      this.#commands.run(accountId, async () => {
        assertAuthority();
        const snapshot = await this.repository.load();
        assertAuthority();
        const account = snapshot.accounts.find((item) => item.id === accountId);
        if (account === undefined) return false;
        this.#assertHydratedDailyRiskTradingDay(account);
        this.#hotState!.removeAccount(accountId);
        this.#hotState!.addAccount(account);
        this.synchronizeMarketDataRequirements();
        return true;
      }),
    );
  }

  /** Used inside an already serialized replay command. The historical response
   * remains immutable, while hot balances, positions and risk come from current
   * database truth rather than an earlier execution's response snapshot. */
  async rehydrateSerializedAccount(accountId: string): Promise<void> {
    const snapshot = await this.repository.load();
    const account = snapshot.accounts.find((a) => a.id === accountId);
    if (account === undefined)
      throw new EngineRuntimeUnavailableError(
        "Replay account is no longer Engine-owned",
        "ACCOUNT_NOT_OWNED",
      );
    this.#assertHydratedDailyRiskTradingDay(account);
    this.#hotState!.removeAccount(accountId);
    this.#hotState!.addAccount(account);
    this.synchronizeMarketDataRequirements();
  }

  async rehydrateSerializedFridayRecovery(accountId: string): Promise<void> {
    if (!this.terminalRecoveryAvailable)
      throw new EngineRuntimeUnavailableError(
        "Friday recovery ownership unavailable",
        this.#globalUnavailableReason(),
      );
    const snapshot = await this.repository.load();
    if (!this.terminalRecoveryAvailable)
      throw new EngineRuntimeUnavailableError(
        "Friday recovery ownership lost",
        this.#globalUnavailableReason(),
      );
    const account = snapshot.accounts.find((account) => account.id === accountId);
    if (!account)
      throw new EngineRuntimeUnavailableError(
        "Friday recovery account unavailable",
        "ACCOUNT_NOT_OWNED",
      );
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

  /** One non-stealing attempt, then (only if a policy is set) bounded retries while another
   * session still holds ownership. A live owner is never displaced: every attempt is the same
   * try-lock. A shutdown that begins during the wait ends it. Attempt errors propagate. */
  async #acquireOwnership(): Promise<boolean> {
    if (await this.ownership.acquire()) return true;
    const policy = this.options.ownershipAcquire;
    if (policy === undefined || policy.windowMilliseconds === 0) return false;
    const now = policy.monotonicNow ?? (() => performance.now());
    const sleep =
      policy.sleep ??
      ((milliseconds: number) =>
        new Promise<void>((resolve) => {
          setTimeout(resolve, milliseconds);
        }));
    const startedAt = now();
    let backoff = policy.initialBackoffMilliseconds;
    for (;;) {
      const remaining = policy.windowMilliseconds - (now() - startedAt);
      if (remaining <= 0) return false;
      await sleep(Math.min(backoff, remaining));
      backoff = Math.min(backoff * 2, policy.maxBackoffMilliseconds);
      if (this.status().phase === "STOPPING") return false;
      if (await this.ownership.acquire()) return true;
    }
  }

  async start(): Promise<EngineRuntimeStatus> {
    if (this.#phase !== "STARTING" && this.#phase !== "STOPPED") return this.status();
    this.#stopPromise = undefined;
    this.#phase = "ACQUIRING_OWNERSHIP";
    try {
      this.#ownershipAcquired = await this.#acquireOwnership();
      if (!this.#ownershipAcquired) {
        // A shutdown that began during the retry window keeps its STOPPING phase.
        if (this.#phase === "ACQUIRING_OWNERSHIP") this.#phase = "OWNERSHIP_UNRESOLVED";
        return this.status();
      }
      // Durable continuity precedes every risk-bearing observation of this tenure, and any
      // predecessor interval that was not proven complete is contained before hydration.
      await this.#riskContinuity?.open();
      if (!this.#ownershipAcquired || this.status().phase === "STOPPING") return this.status();

      this.#phase = "HYDRATING";
      let snapshot = await this.repository.load();
      this.#databaseHealthy = true;
      this.#hotState = new EngineHotState(snapshot);

      this.#phase = "RECONCILING";
      this.#boundaryGeneration += 1;
      this.#lastFullPassDay = undefined;
      this.#accountQuarantineWritten.clear();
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
      // PF-03: an account whose symbols market data rejects is quarantined alone (R-07 issue).
      this.#reconciliationIssues = this.#withMarketDataRejections(this.#reconciliationIssues);
      if (!boundaryRecoveryFailed && this.dailyRiskRecovery !== undefined) {
        await this.dailyRiskRecovery.quarantine?.(this.#reconciliationIssues);
        this.#lastFullPassDay = this.#validatedDailyRiskTradingDay;
      }
      for (const participant of this.#recoveryParticipants) await participant.load();
      if (!this.#ownershipAcquired || this.status().phase === "STOPPING") return this.status();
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

      await this.#enterReady();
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
    if (this.#phase !== "RECOVERING_OBLIGATIONS") {
      this.#databaseHealthy = await this.repository.ping();
      if (!this.#databaseHealthy) return this.status();
      if (!this.#validateDailyRiskTradingDay()) return this.status();
    }
    // A recovery pass already running decides the outcome; never start a duplicate.
    if (this.#recoveryPromise !== undefined) {
      await this.#recoveryPromise;
      return this.status();
    }
    if (
      (this.#phase === "WAITING_FOR_MARKET_DATA" ||
        (this.#phase === "RECOVERY_FAILED" &&
          this.clock.now().getTime() >= this.#recoveryRetryAt)) &&
      this.marketData.reconcile()
    ) {
      await this.#enterReady();
    } else if (this.#phase === "READY" && !this.#marketDataAuthority()) {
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
    this.#boundaryGeneration += 1;
    this.#accountQuarantineWritten.clear();
    this.#phase = "RECONCILING";
    // A running per-account re-check finishes (and discards its result) before this pass reads.
    await this.#accountReconciliationPromise?.catch(() => undefined);
    await Promise.all([...this.#inFlightAccountCommands]);
    if (!this.#ownershipAcquired || this.status().phase === "STOPPING") return this.status();
    try {
      await this.dailyRiskRecovery!.recover();
      if (!this.#ownershipAcquired || this.status().phase === "STOPPING") return this.status();
      const snapshot = await this.repository.load();
      this.#hotState = new EngineHotState(snapshot);
      this.#databaseHealthy = true;
      this.#validatedDailyRiskTradingDay = this.clock.now().toISOString().slice(0, 10);
      // PF-03: a symbol market data rejects quarantines only that account; the pass completes.
      this.#reconciliationIssues = this.#withMarketDataRejections(
        reconcileHydratedState(snapshot, this.#validatedDailyRiskTradingDay),
      );
      await this.dailyRiskRecovery?.quarantine?.(this.#reconciliationIssues);
      this.#lastFullPassDay = this.#validatedDailyRiskTradingDay;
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
      if (this.marketData.reconcile()) await this.#enterReady();
      else this.#phase = "WAITING_FOR_MARKET_DATA";
      return this.status();
    } catch (error: unknown) {
      this.#lastFullPassDay = undefined;
      if (!this.#ownershipAcquired || this.status().phase === "STOPPING") return this.status();
      this.#databaseHealthy = false;
      this.#phase = "RECONCILIATION_FAILED";
      throw error;
    }
  }

  /** R-07: re-checks up to 16 quarantined accounts, round-robin, between full passes. Never
   * changes the phase and never runs beside a full pass. Each account runs in its own lane:
   * account boundary recovery, a durable reload, reconciliation of that account alone, then
   * its hot state and only its issues are replaced and any remaining issue is quarantined
   * again. A recover or load failure keeps only that account quarantined. A failed quarantine
   * write clears today's full pass, so the next decision is FULL (fail closed), and rejects.
   * An account is released only after market data accepts its requirements; an unchanged
   * quarantine is not re-written; no account re-check starts inside the pre-midnight window. */
  reconcileAccountIssues(): Promise<void> {
    this.#accountReconciliationPromise ??= this.#reconcileAccountIssues().finally(() => {
      this.#accountReconciliationPromise = undefined;
    });
    return this.#accountReconciliationPromise;
  }

  async #reconcileAccountIssues(): Promise<void> {
    if (
      this.dailyRiskRecovery?.recoverAccount === undefined ||
      this.#dailyRecoveryPromise !== undefined ||
      (this.#phase !== "READY" && this.#phase !== "WAITING_FOR_MARKET_DATA") ||
      !this.#databaseHealthy
    )
      return;
    const generation = this.#boundaryGeneration;
    for (const accountId of this.#nextAccountReconciliationBatch()) {
      // The pre-midnight window belongs to the full pass: no new account re-check starts in it.
      if (
        !this.#accountReconciliationCurrent(generation) ||
        withinDailyBoundaryFullPassWindow(this.clock.now())
      )
        return;
      this.#accountReconciliationCursor = accountId;
      try {
        await this.#trackCommand(
          this.#commands.run(accountId, () => this.#reconcileOneAccount(accountId, generation)),
        );
      } catch (error: unknown) {
        // The account stays quarantined in memory; durable evidence of it is now unproven.
        this.#lastFullPassDay = undefined;
        throw error;
      }
    }
  }

  /** Quarantined accounts after the cursor first, wrapping, at most one batch. */
  #nextAccountReconciliationBatch(): readonly string[] {
    const accountIds = [
      ...new Set(this.#reconciliationIssues.map((issue) => issue.tradingAccountId)),
    ].sort();
    const cursor = this.#accountReconciliationCursor;
    const start = cursor === undefined ? 0 : accountIds.findIndex((id) => id > cursor);
    const ordered =
      start <= 0 ? accountIds : [...accountIds.slice(start), ...accountIds.slice(0, start)];
    return ordered.slice(0, ACCOUNT_RECONCILIATION_BATCH_SIZE);
  }

  /** Same full-pass generation, today's full pass still trusted, authority still held. */
  #accountReconciliationCurrent(generation: number): boolean {
    return (
      generation === this.#boundaryGeneration &&
      this.#lastFullPassDay === this.clock.now().toISOString().slice(0, 10) &&
      this.#ownershipAcquired &&
      this.#hotState !== null &&
      this.#phase !== "STOPPING" &&
      this.#phase !== "STOPPED" &&
      this.#phase !== "FAILED"
    );
  }

  async #reconcileOneAccount(accountId: string, generation: number): Promise<void> {
    if (!this.#accountReconciliationCurrent(generation)) return;
    let account: HydratedTradingAccount | null;
    try {
      await this.dailyRiskRecovery!.recoverAccount!(accountId);
      if (!this.#accountReconciliationCurrent(generation)) return;
      account =
        this.repository.loadAccount !== undefined
          ? await this.repository.loadAccount(accountId)
          : ((await this.repository.load()).accounts.find((item) => item.id === accountId) ?? null);
    } catch (error: unknown) {
      try {
        console.error(
          JSON.stringify({
            event: "ENGINE_ACCOUNT_RECONCILIATION_FAILED",
            tradingAccountId: accountId,
            reason: error instanceof Error ? error.message : "UNKNOWN_FAILURE",
          }),
        );
      } catch {
        // Diagnostics never change containment.
      }
      return;
    }
    if (!this.#accountReconciliationCurrent(generation)) return;
    const reconciled =
      account === null
        ? []
        : reconcileHydratedState(
            { accounts: [account], hydratedAt: this.clock.now() },
            this.clock.now().toISOString().slice(0, 10),
          );
    // PF-03: a symbol market data rejects keeps this account quarantined without a full pass.
    const issues =
      account === null
        ? reconciled
        : [...reconciled, ...this.#marketDataRejections([account], reconciled)];
    // An account the database no longer gives to the Engine leaves hot state, as a full pass does.
    const hotState = this.#hotState!;
    if (hotState.getAccount(accountId) !== undefined) hotState.removeAccount(accountId);
    if (account !== null) hotState.addAccount(account);
    const otherIssues = this.#reconciliationIssues.filter(
      (issue) => issue.tradingAccountId !== accountId,
    );
    const nextIssues = Object.freeze([...otherIssues, ...issues]);
    // Requirements only; provider readiness keeps its own path and this pass writes no phase.
    // The account is released only after market data accepts the requirements it would add.
    try {
      this.marketData.updateRequiredSymbols(this.#verifiedSymbols(nextIssues));
    } catch (error: unknown) {
      this.#reconciliationIssues = Object.freeze([
        ...otherIssues,
        ...issues,
        {
          code: "ACCOUNT_SNAPSHOT_INCONSISTENT" as const,
          tradingAccountId: accountId,
          reason: "MARKET_DATA_REQUIREMENT_REJECTED",
        },
      ]);
      this.#accountQuarantineWritten.delete(accountId);
      throw error;
    }
    this.#reconciliationIssues = nextIssues;
    if (issues.length === 0) {
      this.#accountQuarantineWritten.delete(accountId);
      return;
    }
    // An unchanged quarantine is already durable; rewriting it only adds lock pressure.
    const codes = issues
      .map((issue) => issue.code)
      .sort()
      .join(",");
    if (this.#accountQuarantineWritten.get(accountId) === codes) return;
    this.#accountQuarantineWritten.delete(accountId);
    await this.dailyRiskRecovery!.quarantine?.(issues);
    // A full pass that started during the write cleared the map; never re-insert a stale entry.
    if (generation === this.#boundaryGeneration)
      this.#accountQuarantineWritten.set(accountId, codes);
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
    await this.#recoveryPromise;
    if (this.#ownershipAcquired) {
      // Accepted ticks and account commands have drained under ownership; only now can the
      // tenure be proven complete. A failure leaves it open for the successor to contain.
      try {
        await this.#riskContinuity?.close();
      } catch {
        // The open epoch is the durable record that this tenure did not end proven.
      }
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
    if (this.#phase !== "READY" || !this.#databaseHealthy) {
      throw new EngineRuntimeUnavailableError(
        "Engine is not ready to accept account commands",
        this.#globalUnavailableReason(),
      );
    }
    if (!this.marketData.isReady()) {
      throw new EngineRuntimeUnavailableError(
        "Engine is not ready to accept account commands",
        this.marketData.hasProcessAuthority?.() === true
          ? "ACCEPTED_TICK_IN_FLIGHT"
          : "MARKET_DATA_UNAVAILABLE",
      );
    }
  }

  #assertAcceptedTickCommandReady(capability: unknown): void {
    this.#assertDailyRiskTradingDay();
    if (
      typeof capability === "object" &&
      capability !== null &&
      this.#recoveryCapabilities.has(capability)
    ) {
      if (
        this.#phase !== "RECOVERING_OBLIGATIONS" ||
        !this.#databaseHealthy ||
        !this.#ownershipAcquired
      )
        throw new EngineRuntimeUnavailableError(
          "Mandatory recovery authority is no longer held",
          this.#globalUnavailableReason(),
        );
      return;
    }
    if (
      (this.#phase !== "READY" &&
        this.#phase !== "WAITING_FOR_MARKET_DATA" &&
        this.#phase !== "STOPPING") ||
      !this.#databaseHealthy ||
      !this.#ownershipAcquired
    ) {
      throw new EngineRuntimeUnavailableError(
        "Engine is not ready to process an accepted market tick",
        this.#globalUnavailableReason(),
      );
    }
    if (this.marketData.isReadyForAcceptedTick?.(capability) !== true) {
      throw new EngineRuntimeUnavailableError(
        "Engine is not ready to process an accepted market tick",
        "MARKET_DATA_UNAVAILABLE",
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
      throw new EngineRuntimeUnavailableError(
        "Engine cannot safely serve durable replay",
        this.#globalUnavailableReason(),
      );
    }
  }

  /** Most severe shared-authority cause first; account-level causes are raised separately. */
  #globalUnavailableReason(): EngineRuntimeUnavailableReason {
    if (this.#phase === "STOPPING" || this.#phase === "STOPPED" || this.#phase === "FAILED")
      return "RUNTIME_STOPPING";
    if (!this.#ownershipAcquired) return "OWNERSHIP_UNAVAILABLE";
    if (!this.#databaseHealthy) return "DATABASE_UNHEALTHY";
    if (this.#hotState === null) return "HOT_STATE_UNAVAILABLE";
    if (this.#phase === "RECONCILING") return "RUNTIME_RECONCILING";
    if (this.#phase === "RECONCILIATION_FAILED") return "RECONCILIATION_FAILED";
    if (this.#phase === "RECOVERING_OBLIGATIONS") return "RUNTIME_RECOVERING";
    if (this.#phase === "RECOVERY_FAILED") return "MANDATORY_RECOVERY_FAILED";
    if (this.#phase === "WAITING_FOR_MARKET_DATA") return "MARKET_DATA_UNAVAILABLE";
    return "RUNTIME_NOT_READY";
  }

  /** Single-flight mandatory recovery, then READY. A concurrent caller waits for the running
   * pass and re-evaluates; stop, ownership loss or a boundary reconciliation interrupt it. */
  async #enterReady(): Promise<void> {
    while (this.#recoveryPromise !== undefined) await this.#recoveryPromise;
    if (
      !this.#ownershipAcquired ||
      (this.#phase !== "STARTING_MARKET_DATA" &&
        this.#phase !== "WAITING_FOR_MARKET_DATA" &&
        this.#phase !== "RECOVERY_FAILED")
    )
      return;
    const pass = this.#runMandatoryRecovery();
    this.#recoveryPromise = pass.then(() => undefined);
    let published: boolean;
    try {
      published = await pass;
    } finally {
      this.#recoveryPromise = undefined;
    }
    // Observers run after the pass is settled, so one that refreshes readiness cannot wait on it.
    if (published && this.status().phase === "READY") await this.#notifyReady();
  }

  /** True when this pass published READY. */
  async #runMandatoryRecovery(): Promise<boolean> {
    this.#phase = "RECOVERING_OBLIGATIONS";
    this.#recoveryState = "RUNNING";
    const capability = Object.freeze({});
    this.#recoveryCapabilities.add(capability);
    const failures: unknown[] = [];
    try {
      for (const participant of this.#recoveryParticipants) {
        if (participant.recover === undefined) continue;
        try {
          await participant.recover(capability);
        } catch (error: unknown) {
          failures.push(error);
        }
        if (this.#phase !== "RECOVERING_OBLIGATIONS") break;
      }
    } finally {
      this.#recoveryCapabilities.delete(capability);
    }
    // Interrupted by stop, ownership loss or a boundary pass: that owner decides what follows.
    if (this.#phase !== "RECOVERING_OBLIGATIONS" || !this.#ownershipAcquired) {
      if (this.#recoveryState === "RUNNING") this.#recoveryState = "PENDING";
      return false;
    }
    if (failures.length > 0) {
      this.#failRecovery(
        failures.map((error) =>
          error instanceof Error ? `${error.name}: ${error.message}` : "UNKNOWN_FAILURE",
        ),
      );
      return false;
    }
    if (!this.#databaseHealthy || !this.marketData.reconcile()) {
      this.#recoveryState = "PENDING";
      this.#phase = "WAITING_FOR_MARKET_DATA";
      return false;
    }
    this.#recoveryState = "COMPLETE";
    this.#recoveryFailures = Object.freeze([]);
    this.#recoveryFailureCount = 0;
    this.#phase = "READY";
    return true;
  }

  #failRecovery(reasons: readonly string[]): void {
    this.#phase = "RECOVERY_FAILED";
    this.#recoveryState = "FAILED";
    this.#recoveryFailures = Object.freeze([...reasons]);
    this.#recoveryFailedAt = this.clock.now();
    this.#recoveryFailureCount += 1;
    this.#recoveryRetryAt =
      this.#recoveryFailedAt.getTime() +
      Math.min(1_000 * 2 ** Math.min(this.#recoveryFailureCount - 1, 5), 30_000);
    try {
      console.error(
        JSON.stringify({
          event: "ENGINE_MANDATORY_RECOVERY_FAILED",
          failures: reasons,
          attempt: this.#recoveryFailureCount,
        }),
      );
    } catch {
      // Diagnostics never change readiness.
    }
  }

  async #notifyReady(): Promise<void> {
    const results = await Promise.allSettled(
      [...this.#readyHandlers].map((handler) => Promise.resolve().then(handler)),
    );
    // Observers are best-effort by contract; their failure is visible but never changes state.
    for (const result of results)
      if (result.status === "rejected")
        console.warn(JSON.stringify({ event: "ENGINE_READY_OBSERVER_FAILED" }));
  }

  #assertHydratedDailyRiskTradingDay(account: HydratedTradingAccount): void {
    const issues = reconcileHydratedState(
      { accounts: [account], hydratedAt: this.clock.now() },
      this.clock.now().toISOString().slice(0, 10),
    );
    if (issues.length === 0) return;
    this.#blockDailyRisk(issues);
    throw new EngineRuntimeUnavailableError(
      "Authoritative account reconciliation is required",
      "ACCOUNT_QUARANTINED",
    );
  }

  #assertDailyRiskTradingDay(): void {
    if (!this.#validateDailyRiskTradingDay()) {
      throw new EngineRuntimeUnavailableError(
        "Authoritative daily-risk recovery is required",
        this.#hotState === null ? "HOT_STATE_UNAVAILABLE" : "DAILY_RISK_AUTHORITY_UNAVAILABLE",
      );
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
        "ACCOUNT_QUARANTINED",
      );
  }

  #assertNoPendingBreachClaim(accountId: string): void {
    if (this.#accountRiskFence?.pendingBreachClaim(accountId) === true)
      throw new EngineRuntimeUnavailableError(
        "A durable risk breach claim is pending for this account",
        "RISK_OBLIGATION_PENDING",
      );
  }

  #assertAccountCommandsAllowed(accountId: string): void {
    this.#assertAccountVerified(accountId);
    this.#assertNoPendingBreachClaim(accountId);
  }

  #assertRiskClaimReady(): void {
    this.#assertDailyRiskTradingDay();
    if (
      (this.#phase !== "READY" &&
        this.#phase !== "WAITING_FOR_MARKET_DATA" &&
        this.#phase !== "RECOVERING_OBLIGATIONS" &&
        this.#phase !== "RECOVERY_FAILED") ||
      !this.#databaseHealthy ||
      !this.#ownershipAcquired
    ) {
      throw new EngineRuntimeUnavailableError(
        "Engine cannot apply a durable risk claim",
        this.#globalUnavailableReason(),
      );
    }
  }

  #assertRiskObservationReady(): void {
    if (
      this.#hotState === null ||
      !this.#ownershipAcquired ||
      this.#phase === "STOPPED" ||
      this.#phase === "FAILED"
    ) {
      throw new EngineRuntimeUnavailableError(
        "Engine cannot observe account risk",
        this.#globalUnavailableReason(),
      );
    }
  }

  #hasIndependentAccounts(): boolean {
    if (this.#hotState === null) return false;
    if (this.#reconciliationIssues.length === 0) return true;
    const quarantined = new Set(this.#reconciliationIssues.map((issue) => issue.tradingAccountId));
    return this.#hotState.accountIds.some(
      (id) => this.#hotState!.requireAccount(id).status === "ACTIVE" && !quarantined.has(id),
    );
  }

  #verifiedSymbols(
    issues: readonly EngineReconciliationIssue[] = this.#reconciliationIssues,
  ): readonly string[] {
    if (this.#hotState === null) return [];
    const quarantined = new Set(issues.map((issue) => issue.tradingAccountId));
    const accepts = this.marketData.acceptsRequiredSymbol?.bind(this.marketData);
    return [
      ...new Set(
        this.#hotState.accountIds.flatMap((id) => {
          const account = this.#hotState!.requireAccount(id);
          if (!quarantined.has(id)) return accountRequiredSymbols(account);
          // Terminal reduction still needs genuine quotes while regular admission is quarantined.
          if (account.status !== "BREACH_PROCESSING") return [];
          // PF-03: a symbol market data rejects can never be quoted, so it is never required;
          // the account stays quarantined and reported (#marketDataRejections).
          return accountRequiredSymbols(account).filter(
            (symbol) => accepts === undefined || accepts(symbol),
          );
        }),
      ),
    ].sort();
  }

  /** PF-03: the R-07 issue for each account whose required symbols market data rejects. Only
   * accounts whose symbols would be required are checked: not quarantined, or BREACH_PROCESSING. */
  #marketDataRejections(
    accounts: readonly HydratedTradingAccount[],
    issues: readonly EngineReconciliationIssue[],
  ): EngineReconciliationIssue[] {
    const accepts = this.marketData.acceptsRequiredSymbol?.bind(this.marketData);
    if (accepts === undefined) return [];
    const quarantined = new Set(issues.map((issue) => issue.tradingAccountId));
    const rejections: EngineReconciliationIssue[] = [];
    for (const account of accounts) {
      if (quarantined.has(account.id) && account.status !== "BREACH_PROCESSING") continue;
      const rejectedSymbols = [...new Set(accountRequiredSymbols(account))]
        .filter((symbol) => !accepts(symbol))
        .sort();
      if (rejectedSymbols.length === 0) continue;
      try {
        console.error(
          JSON.stringify({
            event: "ENGINE_MARKET_DATA_REQUIREMENT_REJECTED",
            tradingAccountId: account.id,
            accountStatus: account.status,
            rejectedSymbols,
          }),
        );
      } catch {
        // Diagnostics never change containment.
      }
      rejections.push({
        code: "ACCOUNT_SNAPSHOT_INCONSISTENT",
        tradingAccountId: account.id,
        reason: "MARKET_DATA_REQUIREMENT_REJECTED",
      });
    }
    return rejections;
  }

  #withMarketDataRejections(
    issues: readonly EngineReconciliationIssue[],
  ): readonly EngineReconciliationIssue[] {
    const hotState = this.#hotState;
    if (hotState === null) return issues;
    const rejections = this.#marketDataRejections(
      hotState.accountIds.map((id) => hotState.requireAccount(id)),
      issues,
    );
    return rejections.length === 0 ? issues : Object.freeze([...issues, ...rejections]);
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
