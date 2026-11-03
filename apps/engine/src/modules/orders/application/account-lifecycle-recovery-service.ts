import type { AccountLiquidationCause, AccountLiquidationIntentState } from "@propfirm/database";
import { decimalFromString } from "@propfirm/shared/decimal";
import type { Clock } from "@propfirm/shared/time";
import type { EngineRuntime } from "../../runtime/application/index.js";
import { EngineRuntimeUnavailableError } from "../../runtime/application/index.js";
import type { PositionCloseResult } from "../infrastructure/postgres-position-close-persistence.js";
import { PositionCloseError, type PositionCloseService } from "./position-close-service.js";

/**
 * PV-ROLLING-MODEL-002 Phase 4 (P4D section 3): drains durable account liquidation intents.
 * Working orders are cancelled, then every open position is closed through the one authoritative
 * close path (`PositionCloseService.close` with the intent cause as the close reason and a
 * settlement fence). This class never writes a position, order, balance or lifecycle row itself;
 * `RECONCILED` is written only by the persistence port and re-checked by the database guards.
 */

export interface IntentScanRow {
  readonly id: string;
  readonly tradingAccountId: string;
  readonly cause: AccountLiquidationCause;
  readonly state: AccountLiquidationIntentState;
  /** Durable creation order of the duty, used only to pre-select one lead intent per account. */
  readonly requiredAt: Date;
  readonly due: boolean;
  readonly leaseLive: boolean;
}

export interface IntentLease {
  readonly intentId: string;
  readonly lifecycleId: string;
  readonly tradingAccountId: string;
  readonly cause: AccountLiquidationCause;
  readonly state: "CANCELLING" | "CLOSING";
  readonly leaseToken: string;
  readonly ownerId: string;
  readonly accountStatus: string;
  readonly attempts: number;
}

export type ClaimSkipReason =
  "NOT_DUE" | "LEASE_HELD" | "NOT_LEAD" | "RECONCILED" | "DEFERRED_BREACH" | "GONE";

export type ClaimOutcome =
  | { readonly kind: "CLAIMED"; readonly lease: IntentLease }
  | { readonly kind: "SKIPPED"; readonly reason: ClaimSkipReason };

export interface CancelledOrder {
  readonly id: string;
  readonly previousStatus: "PENDING" | "ACCEPTED" | "TRIGGERED";
}

export interface PlannedClosure {
  readonly attemptId: string;
  readonly positionId: string;
  readonly positionVersion: bigint;
  readonly symbol: string;
  readonly requestedVolume: string;
  readonly closeCommandId: string;
}

export type ClosurePlan =
  | {
      readonly kind: "WORK";
      readonly closures: readonly PlannedClosure[];
      readonly linkedFromReplay: number;
      readonly supersededFailed: number;
    }
  | { readonly kind: "FLAT"; readonly supersededFailed: number }
  | {
      readonly kind: "BUSY";
      readonly reason: "POSITION_CLOSING" | "ACCOUNT_STATUS_UNSUPPORTED";
    };

export type ReleaseState = "WAITING_EXECUTABLE_MARKET" | "RETRY_REQUIRED";

/** The `PositionCloseResult` fields the attempt linkage records as evidence. */
export type SettledCloseEvidence = Pick<
  PositionCloseResult,
  | "executionId"
  | "positionId"
  | "closedVolume"
  | "remainingVolume"
  | "positionVersion"
  | "balance"
  | "netRealizedPnl"
  | "replayed"
>;

export type ReconcileOutcome =
  | { readonly kind: "RECONCILED"; readonly proofSha256: string }
  | { readonly kind: "NOT_RECONCILABLE"; readonly reason: string };

export interface AccountLifecycleRecoveryPersistence {
  scan(limit: number): Promise<readonly IntentScanRow[]>;
  claim(intentId: string, ownerId: string, leaseSeconds: number): Promise<ClaimOutcome>;
  /** False when the lease was lost. */
  renew(lease: IntentLease, leaseSeconds: number): Promise<boolean>;
  cancelAndAdvance(
    lease: IntentLease,
    leaseSeconds: number,
  ): Promise<readonly CancelledOrder[] | "LEASE_LOST">;
  planClosures(lease: IntentLease): Promise<ClosurePlan | "LEASE_LOST">;
  /** Unlocked pre-check used only to report the precise code; the close transaction decides. */
  readSession(symbol: string): Promise<{ readonly executable: boolean; readonly code: string }>;
  linkAttempt(
    lease: IntentLease,
    attemptId: string,
    settled: SettledCloseEvidence,
  ): Promise<"LINKED" | "ALREADY_RESOLVED" | "LEASE_LOST">;
  release(
    lease: IntentLease,
    next: ReleaseState,
    errorCode: string,
    retryAfterSeconds: number,
  ): Promise<boolean>;
  reconcile(lease: IntentLease): Promise<ReconcileOutcome | "LEASE_LOST">;
}

export type LifecycleRecoveryEvent =
  | {
      readonly kind: "RECONCILED";
      readonly intentId: string;
      readonly cause: AccountLiquidationCause;
      readonly proofSha256: string;
    }
  | {
      readonly kind: "RELEASED";
      readonly intentId: string;
      readonly cause: AccountLiquidationCause;
      readonly state: ReleaseState;
      readonly code: string;
    }
  | {
      readonly kind: "INVARIANT";
      readonly intentId: string;
      readonly cause: AccountLiquidationCause;
    }
  | {
      readonly kind: "TICK_FAILED";
      readonly stage: "SCAN" | "ACCOUNT" | "UNEXPECTED";
      readonly code: string;
    };

export interface AccountLifecycleRecoveryOptions {
  /** Milliseconds between the end of one tick and the start of the next. Default 2000, min 250. */
  readonly intervalMilliseconds?: number;
  readonly batchSize?: number;
  readonly leaseSeconds?: number;
  readonly waitingRetrySeconds?: number;
  readonly maxRoundsPerClaim?: number;
  readonly retryBaseSeconds?: number;
  readonly retryMaxSeconds?: number;
}

export interface AccountLifecycleRecoveryResult {
  readonly scanned: number;
  readonly claimed: number;
  readonly reconciled: number;
  readonly waiting: number;
  readonly retryable: number;
  readonly deferred: number;
  readonly skipped: number;
}

export interface AccountLifecycleRecoveryDependencies {
  readonly runtime: EngineRuntime;
  readonly persistence: AccountLifecycleRecoveryPersistence;
  readonly positions: Pick<PositionCloseService, "close">;
  readonly clock: Clock;
  readonly ownerId: string;
  readonly onEvent?: (event: LifecycleRecoveryEvent) => void;
}

type MutableResult = { -readonly [K in keyof AccountLifecycleRecoveryResult]: number };

const ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const DAY_FENCE_MESSAGE = /^(ACCOUNT_DAY_FENCED|EXECUTION_DAY_CONFLICT)/;

/** How one claim ended; the caller counts it. */
type ClaimEnd = "RECONCILED" | "WAITING" | "RETRY" | "DEFERRED" | "ABANDONED";

export class AccountLifecycleRecoveryService {
  readonly #deps: AccountLifecycleRecoveryDependencies;
  readonly #intervalMilliseconds: number;
  readonly #batchSize: number;
  readonly #leaseSeconds: number;
  readonly #waitingRetrySeconds: number;
  readonly #maxRounds: number;
  readonly #retryBaseSeconds: number;
  readonly #retryMaxSeconds: number;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #running = false;
  #stopping = false;
  #recovering: Promise<AccountLifecycleRecoveryResult> | undefined;
  #loopTick: Promise<void> | undefined;

  constructor(
    deps: AccountLifecycleRecoveryDependencies,
    options: AccountLifecycleRecoveryOptions = {},
  ) {
    this.#deps = deps;
    this.#intervalMilliseconds = options.intervalMilliseconds ?? 2_000;
    this.#batchSize = options.batchSize ?? 50;
    this.#leaseSeconds = options.leaseSeconds ?? 30;
    this.#waitingRetrySeconds = options.waitingRetrySeconds ?? 30;
    this.#maxRounds = options.maxRoundsPerClaim ?? 4;
    this.#retryBaseSeconds = options.retryBaseSeconds ?? 5;
    this.#retryMaxSeconds = options.retryMaxSeconds ?? 300;
    if (!Number.isSafeInteger(this.#intervalMilliseconds) || this.#intervalMilliseconds < 250) {
      throw new RangeError("Lifecycle recovery interval must be at least 250 milliseconds");
    }
    for (const [name, value] of [
      ["batchSize", this.#batchSize],
      ["leaseSeconds", this.#leaseSeconds],
      ["waitingRetrySeconds", this.#waitingRetrySeconds],
      ["maxRoundsPerClaim", this.#maxRounds],
      ["retryBaseSeconds", this.#retryBaseSeconds],
      ["retryMaxSeconds", this.#retryMaxSeconds],
    ] as const) {
      if (!Number.isSafeInteger(value) || value < 1) {
        throw new RangeError(`Lifecycle recovery ${name} must be a positive integer`);
      }
    }
  }

  /** Starts the loop: one tick now, then the next tick one interval after the previous settled. */
  start(): void {
    if (this.#running) return;
    this.#running = true;
    this.#stopping = false;
    this.#runLoopTick();
  }

  /** Stops scheduling and waits for the in-flight tick. Never rejects. */
  async stop(): Promise<void> {
    this.#running = false;
    this.#stopping = true;
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
    try {
      await this.#recovering;
      await this.#loopTick;
    } catch {
      // recover() never rejects; this only guards an unforeseen failure during shutdown.
    } finally {
      this.#stopping = false;
    }
  }

  /** One single-flight pass. Never rejects: a failure is reported through `onEvent`. */
  recover(): Promise<AccountLifecycleRecoveryResult> {
    if (this.#recovering !== undefined) return this.#recovering;
    const operation = this.#recoverGuarded();
    this.#recovering = operation;
    const clear = () => {
      if (this.#recovering === operation) this.#recovering = undefined;
    };
    void operation.then(clear, clear);
    return operation;
  }

  #runLoopTick(): void {
    const tick = (async () => {
      try {
        await this.recover();
      } catch (error: unknown) {
        this.#emit({ kind: "TICK_FAILED", stage: "UNEXPECTED", code: errorCode(error) });
      } finally {
        if (this.#running) {
          this.#timer = setTimeout(() => {
            this.#timer = undefined;
            if (this.#running) this.#runLoopTick();
          }, this.#intervalMilliseconds);
        }
      }
    })();
    this.#loopTick = tick;
    void tick.finally(() => {
      if (this.#loopTick === tick) this.#loopTick = undefined;
    });
  }

  async #recoverGuarded(): Promise<AccountLifecycleRecoveryResult> {
    const result = emptyResult();
    try {
      await this.#recover(result);
    } catch (error: unknown) {
      this.#emit({ kind: "TICK_FAILED", stage: "UNEXPECTED", code: errorCode(error) });
    }
    return Object.freeze({ ...result });
  }

  async #recover(result: MutableResult): Promise<void> {
    const { runtime, persistence } = this.#deps;
    if (!runtime.terminalRecoveryAvailable) return;
    let rows: readonly IntentScanRow[];
    try {
      rows = await persistence.scan(this.#batchSize * 4);
    } catch (error: unknown) {
      this.#emit({ kind: "TICK_FAILED", stage: "SCAN", code: errorCode(error) });
      return;
    }
    result.scanned = rows.length;
    if (rows.length === 0) return;

    // One lead candidate per account: the oldest unreconciled duty (D5). The claim re-decides it.
    const leads = new Map<string, IntentScanRow>();
    for (const row of rows) {
      const current = leads.get(row.tradingAccountId);
      if (current === undefined || isOlder(row, current)) leads.set(row.tradingAccountId, row);
    }
    const candidates = rows
      .filter((row) => leads.get(row.tradingAccountId) === row && row.due && !row.leaseLive)
      .slice(0, this.#batchSize);

    for (const row of candidates) {
      if (this.#stopping) return;
      if (!runtime.terminalRecoveryAvailable) return;
      try {
        const claim = await persistence.claim(row.id, this.#deps.ownerId, this.#leaseSeconds);
        if (claim.kind === "SKIPPED") {
          if (claim.reason === "DEFERRED_BREACH") result.deferred += 1;
          else result.skipped += 1;
          continue;
        }
        result.claimed += 1;
        const end = await this.#work(claim.lease);
        if (end === "RECONCILED") result.reconciled += 1;
        else if (end === "WAITING") result.waiting += 1;
        else if (end === "RETRY") result.retryable += 1;
        else if (end === "DEFERRED") result.deferred += 1;
      } catch (error: unknown) {
        result.retryable += 1;
        this.#emit({ kind: "TICK_FAILED", stage: "ACCOUNT", code: errorCode(error) });
      }
    }
  }

  async #work(lease: IntentLease): Promise<ClaimEnd> {
    try {
      return await this.#drain(lease);
    } catch (error: unknown) {
      return this.#fail(lease, error);
    }
  }

  async #drain(initial: IntentLease): Promise<ClaimEnd> {
    const { runtime, persistence } = this.#deps;
    let lease = initial;
    const synced = await runtime.synchronizeLifecycleAccount(lease.tradingAccountId);

    if (lease.state === "CANCELLING") {
      const cancelled = await persistence.cancelAndAdvance(lease, this.#leaseSeconds);
      if (cancelled === "LEASE_LOST") return "ABANDONED";
      this.#removeCancelled(lease.tradingAccountId, cancelled);
      lease = { ...lease, state: "CLOSING" };
    }

    for (let round = 1; round <= this.#maxRounds; round += 1) {
      if (this.#stopping) return "ABANDONED";
      const plan = await persistence.planClosures(lease);
      if (plan === "LEASE_LOST") return "ABANDONED";
      if (plan.kind === "FLAT") return this.#reconcile(lease);
      if (plan.kind === "BUSY") {
        return this.#release(lease, "RETRY_REQUIRED", plan.reason, this.#backoff(lease));
      }
      if (synced === "ABSENT") {
        // Exposure remains for an account the Engine cannot hydrate: nothing may be dispatched.
        return this.#release(
          lease,
          "RETRY_REQUIRED",
          "ACCOUNT_ABSENT_FROM_HOT_STATE",
          this.#backoff(lease),
        );
      }

      let waitingCode: string | undefined;
      let resynchronized = false;
      for (const closure of plan.closures) {
        if (this.#stopping) return "ABANDONED";
        if (!(await persistence.renew(lease, this.#leaseSeconds))) return "ABANDONED";
        if (!runtime.terminalRecoveryAvailable) return "ABANDONED";
        const session = await persistence.readSession(closure.symbol);
        if (!session.executable) {
          waitingCode ??= safeCode(session.code, "MARKET_CLOSED");
          continue;
        }
        if (!this.#hotStateAgrees(lease.tradingAccountId, closure)) {
          if (!resynchronized) {
            resynchronized = true;
            await runtime.synchronizeLifecycleAccount(lease.tradingAccountId);
          }
          continue;
        }
        let settled: PositionCloseResult;
        try {
          settled = await this.#deps.positions.close({
            accountId: lease.tradingAccountId,
            positionId: closure.positionId,
            clientCommandId: closure.closeCommandId,
            volume: closure.requestedVolume,
            reason: lease.cause,
            lifecycleFence: {
              intentId: lease.intentId,
              leaseToken: lease.leaseToken,
              attemptId: closure.attemptId,
            },
          });
        } catch (error: unknown) {
          if (error instanceof PositionCloseError) {
            if (error.code === "LIFECYCLE_AUTHORITY_LOST") return "ABANDONED";
            if (error.code === "FEED_UNAVAILABLE") {
              waitingCode ??= "QUOTE_UNAVAILABLE";
              continue;
            }
            if (error.code === "POSITION_NOT_OPEN" || error.code === "POSITION_NOT_FOUND") {
              if (!resynchronized) {
                resynchronized = true;
                await runtime.synchronizeLifecycleAccount(lease.tradingAccountId);
              }
              continue;
            }
          }
          throw error;
        }
        const linked = await persistence.linkAttempt(lease, closure.attemptId, {
          executionId: settled.executionId,
          positionId: settled.positionId,
          closedVolume: settled.closedVolume,
          remainingVolume: settled.remainingVolume,
          positionVersion: settled.positionVersion,
          balance: settled.balance,
          netRealizedPnl: settled.netRealizedPnl,
          replayed: settled.replayed,
        });
        if (linked === "LEASE_LOST") return "ABANDONED";
      }
      if (waitingCode !== undefined) {
        return this.#release(
          lease,
          "WAITING_EXECUTABLE_MARKET",
          waitingCode,
          this.#waitingRetrySeconds,
        );
      }
    }
    return this.#release(lease, "RETRY_REQUIRED", "ROUNDS_EXHAUSTED", this.#backoff(lease));
  }

  async #reconcile(lease: IntentLease): Promise<ClaimEnd> {
    const outcome = await this.#deps.persistence.reconcile(lease);
    if (outcome === "LEASE_LOST") return "ABANDONED";
    if (outcome.kind === "RECONCILED") {
      this.#emit({
        kind: "RECONCILED",
        intentId: lease.intentId,
        cause: lease.cause,
        proofSha256: outcome.proofSha256,
      });
      return "RECONCILED";
    }
    return this.#release(lease, "RETRY_REQUIRED", outcome.reason, this.#backoff(lease));
  }

  async #release(
    lease: IntentLease,
    state: ReleaseState,
    code: string,
    seconds: number,
  ): Promise<ClaimEnd> {
    const safe = safeCode(code, "RECOVERY_FAILURE");
    const released = await this.#deps.persistence.release(lease, state, safe, seconds);
    if (!released) return "ABANDONED";
    this.#emit({
      kind: "RELEASED",
      intentId: lease.intentId,
      cause: lease.cause,
      state,
      code: safe,
    });
    if (safe === "DEFERRED_TO_BREACH_RECOVERY") return "DEFERRED";
    return state === "WAITING_EXECUTABLE_MARKET" ? "WAITING" : "RETRY";
  }

  /** Maps a thrown error to a durable release; a failure to release is left for the lease expiry. */
  async #fail(lease: IntentLease, error: unknown): Promise<ClaimEnd> {
    let code = "RECOVERY_FAILURE";
    const direct = error as { invariant?: unknown } | null;
    if (error instanceof EngineRuntimeUnavailableError) {
      code =
        error.reason === "ACCOUNT_RESTRICTED" || error.reason === "ACCOUNT_RISK_HOLD"
          ? "DEFERRED_TO_BREACH_RECOVERY"
          : error.reason;
    } else if (typeof direct === "object" && direct !== null && direct.invariant === true) {
      code = "SETTLEMENT_INVARIANT";
      this.#emit({ kind: "INVARIANT", intentId: lease.intentId, cause: lease.cause });
    } else if (error instanceof PositionCloseError) {
      const cause = error.cause as { invariant?: unknown; message?: unknown } | undefined;
      if (cause?.invariant === true) {
        code = "SETTLEMENT_INVARIANT";
        this.#emit({ kind: "INVARIANT", intentId: lease.intentId, cause: lease.cause });
      } else if (error.code === "ACCOUNT_NOT_ACTIVE") {
        // U2 DEV-1: a LOCKED challenge account is refused with nothing written. The duty is kept
        // (never FAILED, never a second close) and retried; an admin unlock lets it proceed.
        code = "ACCOUNT_NOT_ACTIVE";
      } else if (error.code === "ENGINE_UNAVAILABLE") code = "ENGINE_UNAVAILABLE";
      else if (typeof cause?.message === "string" && DAY_FENCE_MESSAGE.test(cause.message))
        code = "DAY_WRITE_FENCED";
    }
    try {
      return await this.#release(lease, "RETRY_REQUIRED", code, this.#backoff(lease));
    } catch {
      // The release itself failed (for example the database is down): the lease expires and the
      // next owner continues. Nothing durable was changed by this failure.
      this.#emit({ kind: "TICK_FAILED", stage: "ACCOUNT", code: errorCode(error) });
      return "RETRY";
    }
  }

  #backoff(lease: IntentLease): number {
    const exponent = Math.min(Math.max(lease.attempts - 1, 0), 16);
    return Math.min(this.#retryBaseSeconds * 2 ** exponent, this.#retryMaxSeconds);
  }

  /** Hot state must show the planned position version and volume before a close is dispatched. */
  #hotStateAgrees(accountId: string, closure: PlannedClosure): boolean {
    const position = this.#deps.runtime.hotState
      ?.getAccount(accountId)
      ?.positions.find((item) => item.id === closure.positionId);
    if (position === undefined) return false;
    try {
      return (
        position.version === closure.positionVersion &&
        decimalFromString(position.openVolume).equals(decimalFromString(closure.requestedVolume))
      );
    } catch {
      return false;
    }
  }

  #removeCancelled(accountId: string, cancelled: readonly CancelledOrder[]): void {
    const hotState = this.#deps.runtime.hotState;
    if (hotState === null || hotState === undefined) return;
    if (hotState.getAccount(accountId) !== undefined) {
      for (const order of cancelled) {
        if (order.previousStatus === "PENDING") hotState.removePendingOrder(order.id, accountId);
        else if (order.previousStatus === "ACCEPTED")
          hotState.removeAcceptedOrder(order.id, accountId);
        else hotState.removeTriggeredOrder(order.id, accountId);
      }
    }
    this.#deps.runtime.synchronizeMarketDataRequirements();
  }

  #emit(event: LifecycleRecoveryEvent): void {
    try {
      this.#deps.onEvent?.(event);
    } catch {
      // Observability never affects recovery.
    }
  }
}

function emptyResult(): MutableResult {
  return {
    scanned: 0,
    claimed: 0,
    reconciled: 0,
    waiting: 0,
    retryable: 0,
    deferred: 0,
    skipped: 0,
  };
}

function isOlder(candidate: IntentScanRow, current: IntentScanRow): boolean {
  const left = candidate.requiredAt.getTime();
  const right = current.requiredAt.getTime();
  return left < right || (left === right && candidate.id < current.id);
}

function safeCode(value: string, fallback: string): string {
  return ERROR_CODE.test(value) ? value : fallback;
}

/** A stable, secret-free label: a typed code when the error has one, otherwise its class name. */
function errorCode(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && ERROR_CODE.test(code)) return code;
    const name = (error as { name?: unknown }).name;
    if (typeof name === "string" && name.length > 0) return name.slice(0, 64);
  }
  return "UNKNOWN";
}
