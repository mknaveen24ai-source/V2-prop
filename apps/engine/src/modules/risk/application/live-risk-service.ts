import { createHash } from "node:crypto";
import { TradableQuoteUnavailableError } from "../../market-data/application/engine-market-data.js";
import type { AcceptedQuote } from "../../market-data/domain/index.js";
import { DAILY_REFERENCE_MODES } from "@propfirm/shared/challenge-products";
import { decimalFromString } from "@propfirm/shared/decimal";
import {
  assertCompetitionRuleSnapshot,
  evaluateCompetitionRisk,
  type CompetitionRuleSnapshot,
} from "@propfirm/shared/competitions";
import {
  EngineRuntimeUnavailableError,
  type EngineAccountRiskFence,
  type EngineRuntimeUnavailableReason,
} from "../../runtime/application/index.js";
import {
  EngineHotStateError,
  reconcileDailyRiskTradingDay,
  type EngineReconciliationIssue,
  type HydratedTradingAccount,
} from "../../runtime/domain/index.js";
import { ChallengeRiskError } from "./challenge-risk-use-cases.js";
import {
  calculateLiveAccountRisk,
  challengeFloors,
  effectiveHighestClosedBalance,
  evaluateChallengeRisk,
  LiveRiskCalculationError,
  riskFloor,
  type AuthoritativeRiskQuote,
  type LiveAccountRiskSnapshot,
} from "../domain/index.js";
import type {
  ChallengeTerminalBreachRecord,
  CompetitionBreachRecord,
  FundedStaticBreachRecord,
  ActiveChallengeRule,
  LiveRiskServiceDependencies,
  PendingLateClaim,
  RiskBreachCandidate,
  RiskBreachDecision,
  RiskQuoteEvidence,
} from "./ports.js";
import type { BreachLatencyDependencies } from "./breach-latency.js";

const DEFAULT_LIVE_RISK_CONCURRENCY = 32;
const MAXIMUM_LIVE_RISK_CONCURRENCY = 1_024;
const DEFAULT_MAXIMUM_PENDING_RISK_OBLIGATIONS = 65_536;

export class DailyRiskRecoveryRequiredError extends ChallengeRiskError {
  constructor(readonly diagnostic: EngineReconciliationIssue) {
    super(
      "MISSING_AUTHORITATIVE_BOUNDARY_EVIDENCE",
      "Authoritative UTC daily-risk boundary evidence is unavailable; recovery is required",
    );
  }
}

/** Complete threshold-decisive evidence could not be secured in PostgreSQL. This is a loss of
 * shared database authority: the accepted tick fails closed and the evidence stays fenced in
 * memory, never reported as durably retained. */
export class RiskEvidencePersistenceError extends Error {
  override readonly name = "RiskEvidencePersistenceError";

  constructor(
    readonly candidateKey: string,
    options?: ErrorOptions,
  ) {
    super(`Risk breach evidence ${candidateKey} could not be secured durably`, options);
  }
}

export interface LiveRiskAccountUpdate {
  readonly accountId: string;
  readonly publicAccountId: string;
  readonly status: HydratedTradingAccount["status"];
  readonly balance: string;
  readonly riskAsOf: string;
  readonly snapshot: LiveAccountRiskSnapshot;
  readonly breach?:
    ChallengeTerminalBreachRecord | FundedStaticBreachRecord | CompetitionBreachRecord;
}

export interface LiveRiskTickResult {
  readonly affectedAccounts: number;
  readonly evaluatedAccounts: number;
  readonly updates: readonly LiveRiskAccountUpdate[];
}

export interface LiveRiskObligationStatistics {
  readonly pendingBreachClaims: number;
  readonly unpersistedBreachClaims: number;
  readonly supersededBreachCandidates: number;
  /** Accounts under a pending shared durable risk hold (migration 0048). */
  readonly riskHoldAccounts: number;
  readonly lateClaims: number;
  readonly riskUnavailableAccounts: number;
  readonly capacityPressure: boolean;
  readonly observations: number;
  readonly quoteGaps: number;
  readonly claimedCandidates: number;
}

interface AccountRiskObligations {
  /** Threshold-decisive breach awaiting its serialized claim; fences version changes. */
  candidate: RiskBreachCandidate | undefined;
  persisted: boolean;
  /** Candidate whose epoch changed before it could be claimed; retained for operator review. */
  superseded: RiskBreachCandidate | undefined;
  /** The last evaluation lacked a complete authoritative quote vector. */
  quoteGap: boolean;
}

interface PreparedEvaluation {
  readonly account: HydratedTradingAccount;
  readonly previousEquity: string;
  readonly snapshot: LiveAccountRiskSnapshot;
  readonly quotes: readonly RiskQuoteEvidence[];
  readonly evaluatedAt: Date;
  readonly decision: RiskBreachDecision | null;
}

const LATE_CLAIM_PURPOSE: Readonly<Record<RiskBreachDecision["kind"], string>> = Object.freeze({
  CHALLENGE: "CHALLENGE",
  FUNDED_STATIC: "FUNDED",
  COMPETITION: "COMPETITION",
});

/** Deterministic same-lifecycle proof for applying captured evidence after its epoch moved: the
 * same account is still ACTIVE in the same purpose and the very rule snapshot the evidence was
 * judged under. The frozen claim adapters then re-verify their own lifecycle and evidence
 * (challenge attempt/phase/challenge ACTIVE, funded static floor, competition rules). Anything
 * else is a possible successor lifecycle and stays held for authorized review. */
function lateClaimBlocker(
  account: HydratedTradingAccount,
  candidate: RiskBreachCandidate,
): string | null {
  if (account.id !== candidate.accountId) return "ACCOUNT_MISMATCH";
  if (account.status !== "ACTIVE") return "ACCOUNT_NOT_ACTIVE";
  const decision = candidate.decision;
  if (LATE_CLAIM_PURPOSE[decision.kind] !== account.purpose) return "LIFECYCLE_PURPOSE_CHANGED";
  const ruleVersion =
    decision.kind === "CHALLENGE"
      ? decision.evidence.ruleSnapshotVersion
      : decision.ruleSnapshotVersion;
  if (ruleVersion !== account.ruleSnapshotVersion) return "RULE_SNAPSHOT_CHANGED";
  if (account.version < BigInt(candidate.accountVersion)) return "ACCOUNT_VERSION_REGRESSED";
  return null;
}

/** Typed refusal codes of the frozen claim adapters; anything else is an unexpected fault. */
function claimRefusalCode(error: unknown): string | null {
  if (error instanceof ChallengeRiskError) return error.code;
  if (error instanceof Error && /^(FUNDED|COMPETITION)_[A-Z_]+$/.test(error.message))
    return error.message;
  return null;
}

/** A missing, stale, closed or otherwise non-executable quote: no equity exists. Only the typed
 * market-data refusal is a gap; any other resolver failure is a fault and escalates. */
function isQuoteGap(error: unknown): boolean {
  return (
    error instanceof LiveRiskCalculationError &&
    error.code === "QUOTE_UNAVAILABLE" &&
    error.cause instanceof TradableQuoteUnavailableError
  );
}

function quoteEvidence(
  quote: AuthoritativeRiskQuote & Partial<Omit<AcceptedQuote, "symbol" | "bid" | "ask">>,
): RiskQuoteEvidence {
  return Object.freeze({
    symbol: quote.symbol,
    bid: quote.bid,
    ask: quote.ask,
    providerId: quote.providerId ?? null,
    feedInstanceId: quote.feedInstanceId ?? null,
    normalizedSequence: quote.normalizedSequence?.toString() ?? null,
    providerTimestamp: quote.providerTimestamp ?? null,
    receivedTimestamp: quote.receivedTimestamp ?? null,
  });
}

/** Everything a breach decision depends on besides quotes. Two observations may only be
 * compared or applied when this fingerprint is identical. */
export function liveRiskEpoch(account: HydratedTradingAccount): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        account.id,
        account.version.toString(),
        account.status,
        account.ruleSnapshotVersion,
        account.balance,
        account.dailyRiskState?.brokerTradingDay ?? null,
        account.dailyRiskState?.dailyFloor ?? null,
        account.drawdownState?.currentFloor ?? null,
        account.drawdownState?.highestBalance ?? null,
        [...account.positions]
          .sort((left, right) => left.id.localeCompare(right.id))
          .map((position) => [
            position.id,
            position.version.toString(),
            position.symbol,
            position.side,
            position.openVolume,
            position.entryPrice,
          ]),
      ]),
    )
    .digest("hex");
}

/** Minimum interval between equity-witness gate checks for one account (OI-5). */
export const EQUITY_WITNESS_MINIMUM_INTERVAL_MS = 5_000;

export class LiveRiskService implements EngineAccountRiskFence {
  readonly #concurrency: number;
  readonly #maximumPendingRiskObligations: number;
  readonly #obligations = new Map<string, AccountRiskObligations>();
  #loaded = false;
  #loading: Promise<void> | undefined;
  #capacityPressure = false;
  #observations = 0;
  #quoteGaps = 0;
  #claimedCandidates = 0;
  #lateClaims = 0;
  /** Accounts with a pending durable hold, as last read from PostgreSQL. */
  #held: ReadonlySet<string> = new Set();
  /** Last equity-witness gate check per account (design 4 item 6: at most one per 5 s). */
  readonly #lastWitnessAt = new Map<string, number>();

  constructor(
    private readonly dependencies: LiveRiskServiceDependencies & BreachLatencyDependencies,
  ) {
    this.#concurrency = dependencies.concurrency ?? DEFAULT_LIVE_RISK_CONCURRENCY;
    if (
      !Number.isSafeInteger(this.#concurrency) ||
      this.#concurrency < 1 ||
      this.#concurrency > MAXIMUM_LIVE_RISK_CONCURRENCY
    ) {
      throw new Error("Live-risk concurrency must be an integer between 1 and 1024");
    }
    this.#maximumPendingRiskObligations =
      dependencies.maximumPendingRiskObligations ?? DEFAULT_MAXIMUM_PENDING_RISK_OBLIGATIONS;
    if (
      !Number.isSafeInteger(this.#maximumPendingRiskObligations) ||
      this.#maximumPendingRiskObligations < 1
    ) {
      throw new Error("Maximum pending risk obligations must be a positive safe integer");
    }
  }

  /** Bounded by owned accounts: at most one candidate and one superseded record per account. */
  get pendingRiskObligationCount(): number {
    return [...this.#obligations.values()].filter((item) => item.candidate !== undefined).length;
  }

  statistics(): LiveRiskObligationStatistics {
    const states = [...this.#obligations.values()];
    return Object.freeze({
      pendingBreachClaims: states.filter((item) => item.candidate !== undefined).length,
      unpersistedBreachClaims: states.filter(
        (item) => item.candidate !== undefined && !item.persisted,
      ).length,
      supersededBreachCandidates: states.filter((item) => item.superseded !== undefined).length,
      riskHoldAccounts: this.#held.size,
      lateClaims: this.#lateClaims,
      riskUnavailableAccounts: states.filter((item) => item.quoteGap).length,
      capacityPressure: this.#capacityPressure,
      observations: this.#observations,
      quoteGaps: this.#quoteGaps,
      claimedCandidates: this.#claimedCandidates,
    });
  }

  /** Restores durable candidates before market data or commands are admitted. */
  load(): Promise<void> {
    this.#loading ??= (async () => {
      try {
        const stored = (await this.dependencies.obligations?.listOpen()) ?? [];
        for (const item of stored) {
          const state = this.#state(item.candidate.accountId);
          if (item.status === "PENDING" && state.candidate === undefined) {
            state.candidate = item.candidate;
            state.persisted = true;
          } else {
            state.superseded = item.candidate;
          }
        }
        if (this.dependencies.holds !== undefined)
          this.#held = await this.dependencies.holds.pendingAccounts();
        this.#loaded = true;
        this.#updateCapacity();
      } finally {
        this.#loading = undefined;
      }
    })();
    return this.#loading;
  }

  heldAccountCount(): number {
    return this.#held.size;
  }

  pendingBreachClaim(accountId: string): boolean {
    return this.#obligations.get(accountId)?.candidate !== undefined;
  }

  newExposureRestriction(accountId: string): EngineRuntimeUnavailableReason | null {
    if (this.#capacityPressure) return "ACCOUNT_RISK_UNAVAILABLE";
    if (this.#held.has(accountId)) return "ACCOUNT_RISK_HOLD";
    const state = this.#obligations.get(accountId);
    if (state === undefined) return null;
    if (state.candidate !== undefined) return "RISK_OBLIGATION_PENDING";
    if (state.superseded !== undefined || state.quoteGap) return "ACCOUNT_RISK_UNAVAILABLE";
    return null;
  }

  async ensureDailyRiskForSettlement(
    account: HydratedTradingAccount,
    instant: Date,
  ): Promise<HydratedTradingAccount> {
    return this.#rolloverDailyRiskIfRequired(account, instant);
  }

  /** Post-settlement evaluation. A dependency quote gap leaves the committed settlement intact
   * and marks the account's risk unavailable rather than reporting the close as failed. */
  async evaluateSettledAccount(
    accountId: string,
    quote: AcceptedQuote | null,
  ): Promise<LiveRiskAccountUpdate | undefined> {
    const hotState = this.dependencies.runtime.hotState;
    if (hotState === null)
      throw new EngineRuntimeUnavailableError(
        "Engine hot state is absent",
        "HOT_STATE_UNAVAILABLE",
      );
    return this.#evaluateGuarded(hotState.requireAccount(accountId), quote);
  }

  async reevaluateAccountForPublishedRule(
    accountId: string,
    rule: ActiveChallengeRule,
  ): Promise<LiveRiskAccountUpdate> {
    if (!Number.isSafeInteger(rule.ruleVersion) || rule.ruleVersion < 1) {
      throw new RangeError("Published challenge rule version is invalid");
    }
    if (this.dependencies.runtime.executeAccountCommand === undefined) {
      throw new EngineRuntimeUnavailableError("Engine account reevaluation is unavailable");
    }
    decimalFromString(rule.dailyLossPercent);
    decimalFromString(rule.overallLossPercent);
    return this.dependencies.runtime.executeAccountCommand(accountId, async (account) => {
      const hotState = this.dependencies.runtime.hotState;
      if (hotState === null)
        throw new EngineRuntimeUnavailableError(
          "Engine hot state is absent",
          "HOT_STATE_UNAVAILABLE",
        );
      const updated = hotState.updateAccountRuleSnapshot(account.id, rule);
      return this.#evaluateAccount(updated, null, rule.ruleVersion);
    });
  }

  async rollAllAccountsAtBoundary(boundary: Date): Promise<void> {
    const hotState = this.dependencies.runtime.hotState;
    if (
      hotState === null ||
      hotState.accountIds === undefined ||
      this.dependencies.runtime.executeAccountCommand === undefined
    ) {
      throw new EngineRuntimeUnavailableError("Engine account rollover is unavailable");
    }
    for (const accountId of hotState.accountIds) {
      await this.dependencies.runtime.executeAccountCommand(accountId, async (account) => {
        await this.#rolloverDailyRiskIfRequired(account, boundary);
      });
    }
  }

  async onAcceptedTick(quote: AcceptedQuote, capability: unknown): Promise<LiveRiskTickResult> {
    const hotState = this.dependencies.runtime.hotState;
    if (hotState === null) return this.#result(0, []);
    if (!this.#loaded) await this.load();
    // Every tick, executable or not, reaches each affected account: a non-executable quote
    // produces no number and marks that account's risk unavailable through quote authority.
    const accountIds = hotState.riskAccountIdsForSymbol(quote.symbol);
    // One evaluation per affected account per tick: no backlog exists to grow or replay.
    const updates = accountIds.map((): LiveRiskAccountUpdate | undefined => undefined);
    let next = 0;
    const worker = async () => {
      while (next < accountIds.length) {
        const index = next++;
        const accountId = accountIds[index];
        if (accountId === undefined) return;
        const update = await this.#processTick(accountId, quote, capability);
        updates[index] = update;
        // FI-03: per account, right after its own claim returned (not once the whole fan-out ends).
        if (update?.breach !== undefined) this.#reportBreachLatency(quote, update);
      }
    };
    const settled = await Promise.allSettled(
      Array.from({ length: Math.min(this.#concurrency, accountIds.length) }, worker),
    );
    const failure = settled.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (failure !== undefined) throw failure.reason;
    return this.#result(
      accountIds.length,
      updates.filter((update): update is LiveRiskAccountUpdate => update !== undefined),
    );
  }

  /** Mandatory recovery before ordinary admission: claims every stored breach, then applies
   * every deterministic hold resolution. A held account stays contained; only a shared-authority
   * or unexpected failure fails recovery. */
  async recover(): Promise<void> {
    await this.drainObligations();
    await this.reconcileHolds();
  }

  /** Rereads the pending durable holds; an authorized resolution elsewhere lifts the fence here. */
  async refreshHolds(): Promise<void> {
    const holds = this.dependencies.holds;
    if (holds === undefined) return;
    const held = await holds.pendingAccounts();
    this.#held = held;
    for (const state of this.#obligations.values())
      if (state.superseded !== undefined && !held.has(state.superseded.accountId))
        state.superseded = undefined;
    this.#updateCapacity();
  }

  /** Deterministic reconciliation of pending holds. Moot holds (the account already carries a
   * terminal breach) resolve first; captured evidence whose lifecycle is provably unchanged is
   * then claimed exactly once through the frozen claim adapters. Returns late claims made. */
  async reconcileHolds(): Promise<number> {
    const holds = this.dependencies.holds;
    if (holds === undefined) return 0;
    await holds.resolveWithExistingBreaches(100, this.dependencies.clock.now());
    let claimed = 0;
    for (const item of await holds.pendingLateClaims(50))
      if (await this.#lateClaim(holds, item)) claimed += 1;
    await this.refreshHolds();
    return claimed;
  }

  async #lateClaim(
    holds: NonNullable<LiveRiskServiceDependencies["holds"]>,
    item: PendingLateClaim,
  ): Promise<boolean> {
    const runtime = this.dependencies.runtime;
    if (runtime.executeRiskClaimAccountCommand === undefined) return false;
    let outcome: string | Awaited<ReturnType<LiveRiskService["applyLateDecision"]>>;
    try {
      outcome = await runtime.executeRiskClaimAccountCommand(item.accountId, (account) =>
        this.applyLateDecision(account, item.candidate),
      );
    } catch (error: unknown) {
      if (error instanceof EngineRuntimeUnavailableError && error.scope === "GLOBAL") throw error;
      const code =
        error instanceof EngineRuntimeUnavailableError
          ? error.reason
          : error instanceof EngineHotStateError
            ? "ACCOUNT_NOT_OWNED"
            : claimRefusalCode(error);
      // An unexpected fault stays visible and contained to this account: its hold remains
      // pending, so every benefit and all new exposure stay refused. It never halts other
      // accounts; a database outage still fails the attempt record and propagates.
      if (code === null)
        this.#diagnostic({
          event: "RISK_HOLD_LATE_CLAIM_FAULT",
          tradingAccountId: item.accountId,
          holdId: item.holdId,
          reason: error instanceof Error ? error.name : "UNKNOWN_FAILURE",
        });
      outcome =
        code ?? `LATE_CLAIM_FAULT:${error instanceof Error ? error.name : "UNKNOWN_FAILURE"}`;
    }
    const at = this.dependencies.clock.now();
    if (typeof outcome === "string") {
      await holds.recordAttempt(item.holdId, outcome, at);
      return false;
    }
    await holds.resolveLateClaim(item.holdId, outcome.riskBreachId, at);
    this.#lateClaims += 1;
    this.#diagnostic({
      event: "RISK_HOLD_LATE_CLAIMED",
      tradingAccountId: item.accountId,
      holdId: item.holdId,
      riskBreachId: outcome.riskBreachId,
    });
    return true;
  }

  /** Inside the account lane: the late claim of captured evidence, or the reason it is not
   * provably the same lifecycle. */
  async applyLateDecision(
    account: HydratedTradingAccount,
    candidate: RiskBreachCandidate,
  ): Promise<
    string | ChallengeTerminalBreachRecord | FundedStaticBreachRecord | CompetitionBreachRecord
  > {
    const blocker = lateClaimBlocker(account, candidate);
    if (blocker !== null) return blocker;
    return this.#applyDecision(account, candidate.decision);
  }

  /** Claims every stored breach before other work. Account-scoped refusals leave the breach
   * fenced to its account; a shared-authority refusal or persistence failure fails the drain. */
  async drainObligations(): Promise<number> {
    if (!this.#loaded) await this.load();
    let claimed = 0;
    const pending = [...this.#obligations.entries()]
      .filter(([, state]) => state.candidate !== undefined)
      .map(([accountId]) => accountId)
      .sort();
    const runtime = this.dependencies.runtime;
    for (const accountId of pending) {
      if (runtime.executeRiskClaimAccountCommand === undefined) return claimed;
      try {
        const update = await runtime.executeRiskClaimAccountCommand(accountId, (account) =>
          this.#applyCandidate(account),
        );
        if (update?.breach !== undefined) claimed += 1;
      } catch (error: unknown) {
        if (error instanceof EngineHotStateError) await this.#releaseUnownedCandidate(accountId);
        else if (!(error instanceof EngineRuntimeUnavailableError) || error.scope === "GLOBAL")
          throw error;
      }
    }
    return claimed;
  }

  /** Graceful shutdown, while ownership is still held: one last attempt to secure evidence that
   * a failed capture left only in memory. Returns the keys that remain unsecured. */
  async secureUnpersistedEvidence(): Promise<readonly string[]> {
    const unsecured: string[] = [];
    for (const state of this.#obligations.values()) {
      const candidate = state.candidate;
      if (candidate === undefined || state.persisted) continue;
      try {
        await this.#persistCandidate(state, candidate);
      } catch {
        unsecured.push(candidate.key);
        this.#diagnostic({
          event: "RISK_BREACH_EVIDENCE_UNSECURED",
          tradingAccountId: candidate.accountId,
          candidateKey: candidate.key,
          evidence: JSON.stringify(candidate, (_key, value: unknown) =>
            typeof value === "bigint" ? value.toString() : value,
          ),
        });
      }
    }
    return Object.freeze(unsecured.sort());
  }

  async #processTick(
    accountId: string,
    quote: AcceptedQuote,
    capability: unknown,
  ): Promise<LiveRiskAccountUpdate | undefined> {
    const runtime = this.dependencies.runtime;
    if (
      this.#obligations.get(accountId)?.candidate !== undefined &&
      runtime.executeRiskClaimAccountCommand !== undefined
    ) {
      // A stored breach is claimed before this tick may change or evaluate the account.
      try {
        return await runtime.executeRiskClaimAccountCommand(accountId, async (account) => {
          const claimed = await this.#applyCandidate(account);
          if (claimed !== undefined || this.#obligations.get(accountId)?.candidate !== undefined)
            return claimed;
          return this.#evaluateGuarded(runtime.hotState!.requireAccount(accountId), quote);
        });
      } catch (error: unknown) {
        if (error instanceof EngineRuntimeUnavailableError) return undefined;
        throw error;
      }
    }
    try {
      return await runtime.executeAcceptedTickAccountCommand(capability, accountId, (account) =>
        this.#evaluateGuarded(account, quote),
      );
    } catch (error: unknown) {
      if (!(error instanceof EngineRuntimeUnavailableError)) throw error;
      // Account restrictions (quarantine) admit no risk evidence; the restriction itself fences.
      if (error.scope === "ACCOUNT") return undefined;
      return this.#observe(accountId, quote, error.reason);
    }
  }

  /** Normal serialized evaluation; a quote gap becomes account-scoped unavailability. */
  async #evaluateGuarded(
    account: HydratedTradingAccount,
    quote: AcceptedQuote | null,
  ): Promise<LiveRiskAccountUpdate | undefined> {
    try {
      const update = await this.#evaluateAccount(account, quote);
      const state = this.#obligations.get(account.id);
      if (state !== undefined) {
        state.quoteGap = false;
        if (state.candidate === undefined && state.superseded === undefined)
          this.#obligations.delete(account.id);
      }
      return update;
    } catch (error: unknown) {
      if (!isQuoteGap(error)) throw error;
      this.#recordQuoteGap(account.id);
      return undefined;
    }
  }

  async #observe(
    accountId: string,
    quote: AcceptedQuote,
    reason: EngineRuntimeUnavailableReason,
  ): Promise<undefined> {
    const runtime = this.dependencies.runtime;
    if (runtime.executeRiskObservationAccountCommand === undefined) return undefined;
    try {
      await runtime.executeRiskObservationAccountCommand(accountId, (account) =>
        this.#observeAccount(account, quote, reason),
      );
    } catch (error: unknown) {
      if (!(error instanceof EngineRuntimeUnavailableError)) throw error;
    }
    return undefined;
  }

  /** Pure evaluation of the immutable current epoch while the account cannot be changed. Only
   * a complete, threshold-decisive snapshot is retained; nothing else is queued. */
  async #observeAccount(
    account: HydratedTradingAccount,
    acceptedQuote: AcceptedQuote,
    reason: EngineRuntimeUnavailableReason,
  ): Promise<void> {
    this.#observations += 1;
    if (account.status !== "ACTIVE") return;
    const existing = this.#obligations.get(account.id)?.candidate;
    // First complete breach of an epoch wins; a later observation cannot replace it.
    if (existing !== undefined) return;
    const evaluatedAt = this.dependencies.clock.now();
    if (!this.#dayAuthorityCurrent(account, evaluatedAt)) return;
    const quotes: RiskQuoteEvidence[] = [];
    let snapshot: LiveAccountRiskSnapshot;
    let trigger: AcceptedQuote | null = null;
    try {
      snapshot = calculateLiveAccountRisk(account, (symbol) => {
        const resolved = this.#resolveQuote(symbol, acceptedQuote);
        if (symbol === acceptedQuote.symbol) trigger = resolved as AcceptedQuote;
        quotes.push(quoteEvidence(resolved));
        return resolved;
      });
    } catch (error: unknown) {
      if (!isQuoteGap(error)) throw error;
      this.#recordQuoteGap(account.id);
      return;
    }
    const decision = this.#decide(account, snapshot, account.equitySnapshot, trigger, evaluatedAt);
    if (decision === null) return;
    await this.#retainCandidate(account, decision, snapshot, quotes, reason, evaluatedAt);
  }

  /** Same-epoch authority for floors: an old day's floor never judges a new day's quote. */
  #dayAuthorityCurrent(account: HydratedTradingAccount, instant: Date): boolean {
    if (account.purpose === "FUNDED") return true;
    if (account.purpose === "COMPETITION")
      return (
        account.dailyRiskState?.brokerTradingDay ===
        this.dependencies.brokerCalendar.brokerTradingDay(instant)
      );
    return reconcileDailyRiskTradingDay(account, instant.toISOString().slice(0, 10)) === null;
  }

  async #retainCandidate(
    account: HydratedTradingAccount,
    decision: RiskBreachDecision,
    snapshot: LiveAccountRiskSnapshot,
    quotes: readonly RiskQuoteEvidence[],
    reason: string,
    observedAt: Date,
  ): Promise<void> {
    const candidate: RiskBreachCandidate = Object.freeze({
      key: `${account.id}:${account.version.toString()}`,
      accountId: account.id,
      accountVersion: account.version.toString(),
      epoch: liveRiskEpoch(account),
      decision,
      snapshot,
      quotes: Object.freeze([...quotes]),
      observedAt: observedAt.toISOString(),
      unavailableReason: reason,
    });
    const state = this.#state(account.id);
    if (state.candidate !== undefined) return;
    state.candidate = candidate;
    state.persisted = false;
    this.#updateCapacity();
    await this.#persistCandidate(state, candidate);
  }

  async #persistCandidate(state: AccountRiskObligations, candidate: RiskBreachCandidate) {
    const obligations = this.dependencies.obligations;
    if (obligations === undefined) return;
    let result;
    try {
      // The deterministic key makes a retry after an unknown commit outcome converge on the row.
      result = await obligations.capture(candidate);
    } catch (error: unknown) {
      // The fence stays in memory, but the evidence is not secured: escalate, never acknowledge.
      throw new RiskEvidencePersistenceError(candidate.key, { cause: error });
    }
    if (
      result.outcome === "CAPTURED" ||
      (result.outcome === "EXISTING" && result.status === "PENDING")
    ) {
      state.persisted = true;
      return;
    }
    state.candidate = undefined;
    state.persisted = false;
    if (
      result.outcome === "SUPERSEDED" ||
      (result.outcome === "EXISTING" && result.status === "SUPERSEDED")
    ) {
      state.superseded = candidate;
      if (this.dependencies.holds !== undefined)
        this.#held = new Set([...this.#held, candidate.accountId]);
      this.#diagnostic({
        event: "RISK_BREACH_CANDIDATE_SUPERSEDED",
        tradingAccountId: candidate.accountId,
        candidateKey: candidate.key,
      });
    }
    this.#updateCapacity();
  }

  /** Inside the account lane with claim authority: claim exactly the stored epoch's decision. */
  async #applyCandidate(
    account: HydratedTradingAccount,
  ): Promise<LiveRiskAccountUpdate | undefined> {
    const state = this.#obligations.get(account.id);
    const candidate = state?.candidate;
    if (state === undefined || candidate === undefined) return undefined;
    // Durable deployments claim only evidence that is already secured in PostgreSQL.
    if (!state.persisted && this.dependencies.obligations !== undefined) {
      await this.#persistCandidate(state, candidate);
      if (state.candidate !== candidate || !state.persisted) return undefined;
    }
    if (account.status !== "ACTIVE") {
      await this.#resolveCandidate(state, candidate, {
        kind: "ACCOUNT_NOT_ACTIVE",
        resolvedAt: this.dependencies.clock.now(),
      });
      return undefined;
    }
    if (liveRiskEpoch(account) !== candidate.epoch) {
      // Applying old evidence to a different portfolio/version would fabricate a claim.
      await this.dependencies.obligations?.supersede(
        candidate,
        "EPOCH_CHANGED_BEFORE_CLAIM",
        this.dependencies.clock.now(),
      );
      state.candidate = undefined;
      state.superseded = candidate;
      // The supersession transaction created the durable shared hold.
      if (this.dependencies.holds !== undefined) this.#held = new Set([...this.#held, account.id]);
      this.#updateCapacity();
      this.#diagnostic({
        event: "RISK_BREACH_CANDIDATE_SUPERSEDED",
        tradingAccountId: candidate.accountId,
        candidateKey: candidate.key,
      });
      return undefined;
    }
    const breach = await this.#applyDecision(account, candidate.decision);
    this.#claimedCandidates += 1;
    await this.#resolveCandidate(state, candidate, {
      kind: "CLAIMED",
      riskBreachId: breach.riskBreachId,
      resolvedAt: this.dependencies.clock.now(),
    });
    const hotState = this.dependencies.runtime.hotState;
    return Object.freeze({
      accountId: account.id,
      publicAccountId: account.publicAccountId,
      status: hotState?.requireAccount(account.id).status ?? "BREACH_PROCESSING",
      balance: account.balance,
      riskAsOf: candidate.observedAt,
      snapshot: candidate.snapshot,
      breach,
    });
  }

  async #resolveCandidate(
    state: AccountRiskObligations,
    candidate: RiskBreachCandidate,
    resolution: Parameters<NonNullable<LiveRiskServiceDependencies["obligations"]>["resolve"]>[1],
  ): Promise<void> {
    let result: "RESOLVED" | "ALREADY_RESOLVED" | "ACCOUNT_ACTIVE" = "RESOLVED";
    try {
      result = (await this.dependencies.obligations?.resolve(candidate, resolution)) ?? "RESOLVED";
    } catch {
      // The claim (if any) is durable; startup resolves the record from durable status.
      if (resolution.kind === "ACCOUNT_NOT_ACTIVE") return;
    }
    if (result === "ACCOUNT_ACTIVE") return;
    if (state.candidate === candidate) state.candidate = undefined;
    this.#updateCapacity();
  }

  async #releaseUnownedCandidate(accountId: string): Promise<void> {
    const state = this.#obligations.get(accountId);
    const candidate = state?.candidate;
    if (state === undefined || candidate === undefined) return;
    await this.#resolveCandidate(state, candidate, {
      kind: "ACCOUNT_NOT_ACTIVE",
      resolvedAt: this.dependencies.clock.now(),
    });
  }

  #recordQuoteGap(accountId: string): void {
    this.#quoteGaps += 1;
    this.#state(accountId).quoteGap = true;
    this.dependencies.runtime.hotState?.markAccountRiskUnavailable?.(accountId);
  }

  #state(accountId: string): AccountRiskObligations {
    let state = this.#obligations.get(accountId);
    if (state === undefined) {
      state = { candidate: undefined, persisted: false, superseded: undefined, quoteGap: false };
      this.#obligations.set(accountId, state);
    }
    return state;
  }

  #updateCapacity(): void {
    const pending = this.pendingRiskObligationCount;
    const pressure = pending > this.#maximumPendingRiskObligations;
    if (pressure && !this.#capacityPressure)
      this.#diagnostic({
        event: "RISK_OBLIGATION_CAPACITY_PRESSURE",
        pending: pending.toString(),
        maximum: this.#maximumPendingRiskObligations.toString(),
      });
    this.#capacityPressure = pressure;
    for (const [accountId, state] of this.#obligations) {
      if (state.candidate === undefined && state.superseded === undefined && !state.quoteGap)
        this.#obligations.delete(accountId);
    }
  }

  /**
   * FI-03: hands the tick-path breach claim's timing to the optional metrics sink. Called only
   * from `onAcceptedTick`, after `#processTick` returned: the claim transaction has committed
   * and the hot state already reads BREACH_PROCESSING. Settlement, published-rule reevaluation
   * and late claims do not come through here. Best-effort: a sink fault never changes a claim.
   */
  #reportBreachLatency(quote: AcceptedQuote, update: LiveRiskAccountUpdate): void {
    const sink = this.dependencies.onBreachLatency;
    if (sink === undefined) return;
    try {
      sink({
        tickReceivedAtMs: Date.parse(quote.receivedTimestamp),
        detectedAtMs: Date.parse(update.riskAsOf),
        disabledAtMs: this.dependencies.clock.now().getTime(),
      });
    } catch {
      this.#diagnostic({
        event: "BREACH_LATENCY_REPORT_FAILED",
        tradingAccountId: update.accountId,
      });
    }
  }

  #diagnostic(event: Readonly<Record<string, string>>): void {
    try {
      (this.dependencies.onDiagnostic ?? ((value) => console.warn(JSON.stringify(value))))(event);
    } catch {
      // Diagnostics never change risk outcomes.
    }
  }

  async #evaluateAccount(
    account: HydratedTradingAccount,
    acceptedQuote: AcceptedQuote | null,
    minimumRuleVersion?: number,
  ): Promise<LiveRiskAccountUpdate> {
    const prepared = await this.#prepare(account, acceptedQuote, minimumRuleVersion);
    const current = prepared.account;
    if (prepared.decision === null) {
      await this.#witnessEquityTarget(current, prepared);
      return Object.freeze({
        accountId: current.id,
        publicAccountId: current.publicAccountId,
        status: current.status,
        balance: current.balance,
        riskAsOf: prepared.evaluatedAt.toISOString(),
        snapshot: prepared.snapshot,
      });
    }
    let breach;
    try {
      breach = await this.#applyDecision(current, prepared.decision);
    } catch (error: unknown) {
      // The claim did not complete: secure the complete evidence before escalating. A failure
      // to secure it is itself a typed shared-authority failure carrying the claim failure.
      try {
        await this.#retainCandidate(
          current,
          prepared.decision,
          prepared.snapshot,
          prepared.quotes,
          "CLAIM_FAILED",
          prepared.evaluatedAt,
        );
      } catch (persistence: unknown) {
        if (persistence instanceof RiskEvidencePersistenceError)
          throw new RiskEvidencePersistenceError(persistence.candidateKey, {
            cause: new AggregateError(
              [error, persistence.cause],
              "Breach claim and capture failed",
            ),
          });
        throw persistence;
      }
      throw error;
    }
    const hotState = this.dependencies.runtime.hotState!;
    return Object.freeze({
      accountId: current.id,
      publicAccountId: current.publicAccountId,
      status: hotState.requireAccount(current.id).status,
      balance: current.balance,
      riskAsOf: prepared.evaluatedAt.toISOString(),
      snapshot: prepared.snapshot,
      breach,
    });
  }

  /**
   * T08 trigger (design 4 item 6): a complete, non-breaching snapshot of a mapped EOD-equity
   * evaluation account whose equity is at or above its starting balance gets one SQL gate check.
   * The gate (target, lifecycle mapping, no qualification) lives in the port. At most one check
   * per account every 5 s; an unwitnessed account is simply re-observed. It never alters or
   * fails the risk evaluation.
   */
  async #witnessEquityTarget(
    account: HydratedTradingAccount,
    prepared: PreparedEvaluation,
  ): Promise<void> {
    const witness = this.dependencies.equityWitness;
    const expiresAt = this.dependencies.quoteExpiresAt;
    if (
      witness === undefined ||
      expiresAt === undefined ||
      account.purpose !== "CHALLENGE" ||
      account.status !== "ACTIVE" ||
      prepared.quotes.length === 0 ||
      (account.ruleSnapshot as Record<string, unknown> | null)?.["dailyReferenceMode"] !==
        DAILY_REFERENCE_MODES.EQUITY ||
      decimalFromString(prepared.snapshot.equity).lessThan(account.startingBalance)
    ) {
      return;
    }
    const observedAt = this.dependencies.clock.now();
    const last = this.#lastWitnessAt.get(account.id);
    if (last !== undefined && observedAt.getTime() - last < EQUITY_WITNESS_MINIMUM_INTERVAL_MS) {
      return;
    }
    this.#lastWitnessAt.set(account.id, observedAt.getTime());
    try {
      const expiries = prepared.quotes.map((quote) =>
        expiresAt({
          symbol: quote.symbol,
          ...(quote.receivedTimestamp === null
            ? {}
            : { receivedTimestamp: quote.receivedTimestamp }),
        }),
      );
      const validUntil = new Date(Math.min(...expiries.map((value) => value.getTime())));
      if (!Number.isFinite(validUntil.getTime()) || validUntil.getTime() <= observedAt.getTime()) {
        return;
      }
      await witness.observe({
        accountId: account.id,
        accountVersion: account.version.toString(),
        positionVersions: account.positions.map((position) => ({
          id: position.id,
          version: position.version.toString(),
        })),
        equity: prepared.snapshot.equity,
        balance: account.balance,
        quotes: prepared.quotes,
        observedAt,
        validUntil,
      });
    } catch (error: unknown) {
      // Fail open for the witness only: the next observation retries and the risk path is intact.
      this.#lastWitnessAt.delete(account.id);
      (this.dependencies.onDiagnostic ?? ((value) => console.warn(JSON.stringify(value))))({
        event: "EQUITY_WITNESS_FAILED",
        accountId: account.id,
        reason: error instanceof Error ? error.name : "UNKNOWN",
      });
    }
  }

  async #prepare(
    account: HydratedTradingAccount,
    acceptedQuote: AcceptedQuote | null,
    minimumRuleVersion?: number,
  ): Promise<PreparedEvaluation> {
    const hotState = this.dependencies.runtime.hotState;
    if (hotState === null)
      throw new EngineRuntimeUnavailableError(
        "Engine hot state is absent",
        "HOT_STATE_UNAVAILABLE",
      );
    const brokerDayInstant = this.dependencies.clock.now();
    const currentAccount = await this.#rolloverDailyRiskIfRequired(account, brokerDayInstant);
    const previousEquity = currentAccount.equitySnapshot;
    const quotes: RiskQuoteEvidence[] = [];
    let trigger: AcceptedQuote | null = null;
    const snapshot = calculateLiveAccountRisk(currentAccount, (symbol) => {
      const resolved = this.#resolveQuote(symbol, acceptedQuote);
      if (symbol === acceptedQuote?.symbol) trigger = resolved as AcceptedQuote;
      quotes.push(quoteEvidence(resolved));
      return resolved;
    });
    const evaluatedAt = this.dependencies.clock.now();
    hotState.updateAccountRiskSnapshot(currentAccount.id, snapshot, evaluatedAt);
    return {
      account: currentAccount,
      previousEquity,
      snapshot,
      quotes,
      evaluatedAt,
      decision: this.#decide(
        currentAccount,
        snapshot,
        previousEquity,
        trigger,
        evaluatedAt,
        minimumRuleVersion,
      ),
    };
  }

  /** Every price, including the accepted tick's own, passes the same executable authority. */
  #resolveQuote(symbol: string, acceptedQuote: AcceptedQuote | null) {
    return acceptedQuote !== null && symbol === acceptedQuote.symbol
      ? this.dependencies.marketData.requireTradableAcceptedQuote(acceptedQuote)
      : this.dependencies.marketData.requireTradableQuote(symbol);
  }

  /** Pure, exact-Decimal breach decision for one complete snapshot of one account epoch. */
  #decide(
    currentAccount: HydratedTradingAccount,
    snapshot: LiveAccountRiskSnapshot,
    previousEquity: string,
    acceptedQuote: AcceptedQuote | null,
    evaluatedAt: Date,
    minimumRuleVersion?: number,
  ): RiskBreachDecision | null {
    const quoteTimestamp = new Date(
      acceptedQuote?.providerTimestamp ?? acceptedQuote?.receivedTimestamp ?? evaluatedAt,
    ).toISOString();
    if (currentAccount.purpose === "FUNDED" && currentAccount.status === "ACTIVE") {
      const drawdown = currentAccount.drawdownState;
      if (drawdown === null || drawdown.drawdownType !== "STATIC") {
        throw new Error(`Funded static risk state is unavailable for account ${currentAccount.id}`);
      }
      const staticFloor = riskFloor(currentAccount.startingBalance, "2");
      if (
        drawdown.referenceBalance === null ||
        !decimalFromString(drawdown.referenceBalance).equals(currentAccount.startingBalance) ||
        !decimalFromString(drawdown.currentFloor).equals(staticFloor) ||
        !decimalFromString(drawdown.rulePercent).equals("2")
      ) {
        throw new Error(
          `Funded immutable static floor is inconsistent for account ${currentAccount.id}`,
        );
      }
      if (!decimalFromString(snapshot.equity).lessThanOrEqualTo(staticFloor)) return null;
      return Object.freeze({
        kind: "FUNDED_STATIC",
        ruleSnapshotVersion: currentAccount.ruleSnapshotVersion,
        observedEquity: snapshot.equity,
        staticFloor: drawdown.currentFloor,
        previousEquity,
        evaluationTimestamp: evaluatedAt.toISOString(),
        quoteTimestamp,
      });
    }

    if (currentAccount.purpose === "COMPETITION" && currentAccount.status === "ACTIVE") {
      const rules = assertCompetitionRuleSnapshot(
        currentAccount.ruleSnapshot as CompetitionRuleSnapshot,
      );
      const daily = currentAccount.dailyRiskState;
      const drawdown = currentAccount.drawdownState;
      if (daily === null || drawdown === null || drawdown.drawdownType !== "STATIC") {
        throw new Error(`Competition risk state is unavailable for account ${currentAccount.id}`);
      }
      const decision = evaluateCompetitionRisk({
        startingBalance: currentAccount.startingBalance,
        brokerDayStartBalance: daily.dailyReference,
        equity: snapshot.equity,
        rule: rules.risk,
      });
      if (!decision.breached) return null;
      return Object.freeze({
        kind: "COMPETITION",
        ruleSnapshotVersion: currentAccount.ruleSnapshotVersion,
        ruleType:
          decision.breachCode === "DAILY_LOSS"
            ? "COMPETITION_DAILY_LOSS"
            : "COMPETITION_MAXIMUM_DRAWDOWN",
        brokerTradingDay: daily.brokerTradingDay,
        observedBalance: currentAccount.balance,
        observedEquity: snapshot.equity,
        previousEquity,
        dailyReference: daily.dailyReference,
        dailyFloor: rules.risk.maxDailyLossPercent === null ? null : daily.dailyFloor,
        maximumDrawdownReference: currentAccount.startingBalance,
        maximumDrawdownFloor: rules.risk.maxDrawdownPercent === null ? null : drawdown.currentFloor,
        evaluationTimestamp: evaluatedAt.toISOString(),
        quoteTimestamp,
      });
    }

    if (currentAccount.purpose !== "CHALLENGE" || currentAccount.status !== "ACTIVE") return null;
    if (currentAccount.dailyRiskState === null || currentAccount.drawdownState === null) {
      throw new Error(`Challenge risk state is unavailable for account ${currentAccount.id}`);
    }
    const activeRule = this.#activeRule(currentAccount);
    if (minimumRuleVersion !== undefined && activeRule.ruleVersion < minimumRuleVersion) {
      throw new Error(
        `Published challenge rule ${minimumRuleVersion} is not active for account ${currentAccount.id}`,
      );
    }
    const drawdownReference =
      currentAccount.drawdownState.highestBalance ?? currentAccount.drawdownState.referenceBalance;
    if (drawdownReference === null) {
      throw new Error(
        `Challenge drawdown reference is unavailable for account ${currentAccount.id}`,
      );
    }
    // Spec D1 to D3: an EOD-equity account measures the maximum floor from the effective highest
    // closed balance, so a stale hot drawdown state is never more permissive than durable state.
    const equityMode = activeRule.dailyReferenceMode === DAILY_REFERENCE_MODES.EQUITY;
    const highestReference = equityMode
      ? effectiveHighestClosedBalance(drawdownReference, currentAccount.balance)
      : drawdownReference;
    const floors = equityMode
      ? challengeFloors({
          mode: DAILY_REFERENCE_MODES.EQUITY,
          dailyReference: currentAccount.dailyRiskState.dailyReference,
          highestClosedBalance: highestReference,
          principal: currentAccount.startingBalance,
          dailyLossPercent: activeRule.dailyLossPercent,
          overallLossPercent: activeRule.overallLossPercent,
        })
      : {
          dailyFloor: riskFloor(
            currentAccount.dailyRiskState.dailyReference,
            activeRule.dailyLossPercent,
          ),
          trailingFloor: riskFloor(drawdownReference, activeRule.overallLossPercent),
        };
    const { dailyFloor, trailingFloor } = floors;
    const evaluation = evaluateChallengeRisk({
      accountStatus: currentAccount.status,
      liveEquity: snapshot.equity,
      dailyFloor,
      trailingFloor,
      eligibility: "ELIGIBLE",
    });
    if (
      evaluation.type !== "DAILY_LOSS" &&
      evaluation.type !== "MAX_DRAWDOWN" &&
      evaluation.type !== "MULTIPLE"
    ) {
      return null;
    }
    return Object.freeze({
      kind: "CHALLENGE",
      evaluation,
      evidence: {
        triggeredRuleIds: evaluation.triggeredRuleIds,
        ruleSnapshotVersion: activeRule.ruleVersion,
        brokerTradingDay: currentAccount.dailyRiskState.brokerTradingDay,
        observedBalance: currentAccount.balance,
        observedEquity: snapshot.equity,
        daily: {
          dailyReference: currentAccount.dailyRiskState.dailyReference,
          dailyFloor,
        },
        drawdown: {
          highestBalance: highestReference,
          trailingFloor,
        },
        previousEquity,
        evaluationTimestamp: evaluatedAt.toISOString(),
        quoteTimestamp,
      },
      detectedAt: evaluatedAt.toISOString(),
    });
  }

  /** Durable, version-guarded claim followed by hot status reconciliation. */
  async #applyDecision(
    account: HydratedTradingAccount,
    decision: RiskBreachDecision,
  ): Promise<ChallengeTerminalBreachRecord | FundedStaticBreachRecord | CompetitionBreachRecord> {
    const hotState = this.dependencies.runtime.hotState;
    if (hotState === null)
      throw new EngineRuntimeUnavailableError(
        "Engine hot state is absent",
        "HOT_STATE_UNAVAILABLE",
      );
    if (decision.kind === "FUNDED_STATIC") {
      if (this.dependencies.fundedBreachClaim === undefined) {
        throw new Error("Funded static breach persistence is unavailable");
      }
      const breach = await this.dependencies.fundedBreachClaim.claim({
        riskBreachId: this.dependencies.createId(),
        tradingAccountId: account.id,
        lifecycleVersion: account.version,
        ruleSnapshotVersion: decision.ruleSnapshotVersion,
        observedEquity: decision.observedEquity,
        staticFloor: decision.staticFloor,
        ruleType: "FUNDED_STATIC_MAX_LOSS",
        previousEquity: decision.previousEquity,
        evaluationTimestamp: new Date(decision.evaluationTimestamp),
        quoteTimestamp: new Date(decision.quoteTimestamp),
      });
      hotState.updateAccountStatus(account.id, "BREACH_PROCESSING", account.version + 1n);
      return breach;
    }
    if (decision.kind === "COMPETITION") {
      if (this.dependencies.competitionRisk === undefined) {
        throw new Error("Competition risk persistence is unavailable");
      }
      const breach = await this.dependencies.competitionRisk.claim({
        riskBreachId: this.dependencies.createId(),
        tradingAccountId: account.id,
        lifecycleVersion: account.version,
        ruleSnapshotVersion: decision.ruleSnapshotVersion,
        ruleType: decision.ruleType,
        brokerTradingDay: decision.brokerTradingDay,
        observedBalance: decision.observedBalance,
        observedEquity: decision.observedEquity,
        previousEquity: decision.previousEquity,
        dailyReference: decision.dailyReference,
        dailyFloor: decision.dailyFloor,
        maximumDrawdownReference: decision.maximumDrawdownReference,
        maximumDrawdownFloor: decision.maximumDrawdownFloor,
        evaluationTimestamp: new Date(decision.evaluationTimestamp),
        quoteTimestamp: new Date(decision.quoteTimestamp),
      });
      hotState.updateAccountStatus(account.id, "BREACH_PROCESSING", breach.lifecycleVersion + 1n);
      return breach;
    }
    const result = await this.dependencies.breachClaim.execute({
      riskBreachId: this.dependencies.createId(),
      tradingAccountId: account.id,
      lifecycleVersion: account.version,
      evaluation: decision.evaluation,
      evidence: decision.evidence,
      detectedAt: new Date(decision.detectedAt),
    });
    hotState.updateAccountStatus(
      account.id,
      "BREACH_PROCESSING",
      result.breach.lifecycleVersion + 1n,
    );
    return result.breach;
  }

  async #rolloverDailyRiskIfRequired(
    account: HydratedTradingAccount,
    instant: Date,
  ): Promise<HydratedTradingAccount> {
    if (account.status !== "ACTIVE" || account.purpose === "FUNDED") return account;
    if (account.purpose === "COMPETITION") {
      const daily = account.dailyRiskState;
      if (daily === null) {
        throw new Error(`Competition daily-risk state is unavailable for account ${account.id}`);
      }
      const brokerTradingDay = this.dependencies.brokerCalendar.brokerTradingDay(instant);
      if (daily.brokerTradingDay === brokerTradingDay) return account;
      if (brokerTradingDay < daily.brokerTradingDay) {
        throw new Error(`Broker trading day moved backwards for account ${account.id}`);
      }
      if (this.dependencies.competitionRisk === undefined) {
        throw new Error("Competition risk persistence is unavailable");
      }
      const rules = assertCompetitionRuleSnapshot(account.ruleSnapshot as CompetitionRuleSnapshot);
      const state = await this.dependencies.competitionRisk.rollover({
        tradingAccountId: account.id,
        brokerTradingDay,
        referenceBalance: account.balance,
        referenceEquity: account.equitySnapshot,
        dailyLossPercent: rules.risk.maxDailyLossPercent ?? "100",
        ruleSnapshotVersion: account.ruleSnapshotVersion,
        capturedAt: instant,
      });
      const hotState = this.dependencies.runtime.hotState;
      if (hotState === null)
        throw new EngineRuntimeUnavailableError(
          "Engine hot state is absent",
          "HOT_STATE_UNAVAILABLE",
        );
      return hotState.updateAccountDailyRiskState(account.id, state);
    }
    const issue = reconcileDailyRiskTradingDay(account, instant.toISOString().slice(0, 10));
    if (issue !== null) throw new DailyRiskRecoveryRequiredError(issue);
    return account;
  }

  #activeRule(account: HydratedTradingAccount) {
    const snapshot = account.ruleSnapshot;
    if (typeof snapshot !== "object" || snapshot === null || Array.isArray(snapshot)) {
      throw new Error(`Challenge rule snapshot is unavailable for account ${account.id}`);
    }
    const values = snapshot as Record<string, unknown>;
    const daily =
      values["dailyLossPercent"] ??
      (account.dailyRiskState === null
        ? undefined
        : decimalFromString("100")
            .minus(
              decimalFromString(account.dailyRiskState.dailyFloor)
                .dividedBy(account.dailyRiskState.dailyReference)
                .times(100),
            )
            .toString());
    const overall =
      values["overallLossPercent"] ??
      values["maxDrawdownPercent"] ??
      account.drawdownState?.rulePercent;
    if (typeof daily !== "string" || typeof overall !== "string") {
      throw new Error(`Challenge risk percentages are unavailable for account ${account.id}`);
    }
    decimalFromString(daily);
    decimalFromString(overall);
    return {
      ruleVersion: account.ruleSnapshotVersion,
      dailyReferenceMode: values["dailyReferenceMode"],
      dailyLossPercent: daily,
      overallLossPercent: overall,
    };
  }

  #result(affectedAccounts: number, updates: readonly LiveRiskAccountUpdate[]): LiveRiskTickResult {
    return Object.freeze({
      affectedAccounts,
      evaluatedAccounts: updates.length,
      updates: Object.freeze([...updates]),
    });
  }
}
