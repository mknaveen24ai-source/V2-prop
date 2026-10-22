import { decimalFromString } from "@propfirm/shared/decimal";
import { SystemClock, type Clock } from "@propfirm/shared/time";
import { pnlDependencySymbols } from "@propfirm/shared/trading";
import { TradableQuoteUnavailableError } from "../../market-data/application/engine-market-data.js";
import type { AcceptedQuote } from "../../market-data/domain/index.js";
import {
  EngineRuntimeUnavailableError,
  type EngineRuntime,
} from "../../runtime/application/index.js";
import { EngineHotStateError, type HydratedPosition } from "../../runtime/domain/index.js";
import {
  protectionObligationKey,
  protectiveExitReason,
  type ProtectiveExitReason,
} from "../domain/index.js";
import { PositionClosePersistenceError } from "../infrastructure/postgres-position-close-persistence.js";
import { PositionCloseError, type PositionCloseService } from "./position-close-service.js";
import type {
  ProtectionObligation,
  ProtectionObligationResolution,
  ProtectionTriggerPersistencePort,
  ProtectionTriggerQuoteEvidence,
} from "./ports.js";

export interface PositionProtectionTickResult {
  /** Positions whose persisted SL/TP the accepted tick touched. */
  readonly candidates: number;
  /** New durable trigger obligations created. */
  readonly captured: number;
  /** Obligations closed by a durable settlement (including a replayed settlement). */
  readonly settled: number;
  /** Obligations resolved because PostgreSQL proved the position already flat. */
  readonly raced: number;
  /** Obligations still pending after transient runtime, feed or persistence unavailability. */
  readonly deferred: number;
  /** Obligations still pending behind an account-scoped restriction. */
  readonly restricted: number;
}

/** PostgreSQL proves an ACTIVE account still holds a protected open position, yet no Engine hot
 * state owns it even after exact account rehydration. Never a close race: recovery must fail. */
export class ProtectionOwnerDivergenceError extends Error {
  override readonly name = "ProtectionOwnerDivergenceError";

  constructor(
    readonly accountId: string,
    readonly positionId: string,
  ) {
    super(`Durable protected position ${positionId} of account ${accountId} has no Engine owner`);
  }
}

export interface PositionProtectionStatistics {
  readonly pendingObligations: number;
  readonly ownerRestorations: number;
  readonly ownerDivergences: number;
  readonly captured: number;
  readonly settled: number;
  readonly raced: number;
  readonly deferredAttempts: number;
  readonly restrictedAttempts: number;
}

export interface PositionProtectionOptions {
  /** Pre-checks executable quotes so an unavailable symbol costs no database round trip. */
  readonly quotes?: Readonly<{ requireTradableQuote(symbol: string): unknown }>;
  readonly clock?: Clock;
  readonly onDiagnostic?: (event: Readonly<Record<string, string>>) => void;
}

type AttemptOutcome = "SETTLED" | "RACED" | "DEFERRED" | "RESTRICTED" | "SKIPPED";

/** Runtime authority the service needs: hot state, plus exact owner restoration and the
 * mandatory-recovery escalation used when a durable obligation has lost its owner. */
export type PositionProtectionRuntime = Pick<EngineRuntime, "hotState"> &
  Partial<Pick<EngineRuntime, "restoreAccountOwnership" | "requireMandatoryRecovery">>;

/** A mandatory recovery pass may only finish with each obligation settled, proven flat, or
 * pending behind a typed expected condition with a verified owner; anything else throws. */
interface AttemptMode {
  readonly mandatory: boolean;
  readonly ownerRestored: boolean;
}

const TICK_ATTEMPT: AttemptMode = Object.freeze({ mandatory: false, ownerRestored: false });

interface TrackedObligation {
  readonly obligation: ProtectionObligation;
  readonly dependencySymbols: readonly string[];
  failures: number;
  notBefore: number;
}

const MINIMUM_RETRY_MILLISECONDS = 1_000;
const MAXIMUM_RETRY_MILLISECONDS = 30_000;

function quoteEvidence(quote: AcceptedQuote): ProtectionTriggerQuoteEvidence {
  return Object.freeze({
    providerId: quote.providerId,
    feedInstanceId: quote.feedInstanceId,
    normalizedSequence: quote.normalizedSequence.toString(),
    bid: quote.bid,
    ask: quote.ask,
    providerTimestamp: quote.providerTimestamp,
    receivedTimestamp: quote.receivedTimestamp,
    marketState: quote.marketState ?? null,
  });
}

class TickCounts {
  candidates = 0;
  captured = 0;
  settled = 0;
  raced = 0;
  deferred = 0;
  restricted = 0;

  record(outcome: AttemptOutcome): void {
    if (outcome === "SETTLED") this.settled += 1;
    else if (outcome === "RACED") this.raced += 1;
    else if (outcome === "DEFERRED") this.deferred += 1;
    else if (outcome === "RESTRICTED") this.restricted += 1;
  }

  result(): PositionProtectionTickResult {
    return Object.freeze({
      candidates: this.candidates,
      captured: this.captured,
      settled: this.settled,
      raced: this.raced,
      deferred: this.deferred,
      restricted: this.restricted,
    });
  }
}

/** Latches every accepted SL/TP touch as a durable obligation before dispatching its close,
 * then retries through the account lane until PostgreSQL proves the position flat. Expected
 * unavailability leaves the obligation pending; invariant and authority failures escalate. */
export class PositionProtectionService {
  readonly #tracked = new Map<string, TrackedObligation>();
  readonly #bySymbol = new Map<string, Set<string>>();
  readonly #inFlight = new Set<string>();
  readonly #clock: Clock;
  #loading: Promise<void> | undefined;
  #loaded = false;
  #captured = 0;
  #settled = 0;
  #raced = 0;
  #deferredAttempts = 0;
  #restrictedAttempts = 0;
  #ownerRestorations = 0;
  #ownerDivergences = 0;

  constructor(
    private readonly runtime: PositionProtectionRuntime,
    private readonly positions: Pick<PositionCloseService, "close">,
    private readonly triggers: ProtectionTriggerPersistencePort,
    private readonly options: PositionProtectionOptions = {},
  ) {
    this.#clock = options.clock ?? new SystemClock();
  }

  /** Loads unresolved obligations; startup admission waits for it through the runtime. */
  load(): Promise<void> {
    this.#loading ??= (async () => {
      try {
        for (const obligation of await this.triggers.listUnresolved()) this.#track(obligation);
        this.#loaded = true;
      } finally {
        this.#loading = undefined;
      }
    })();
    return this.#loading;
  }

  statistics(): PositionProtectionStatistics {
    return Object.freeze({
      pendingObligations: this.#tracked.size,
      ownerRestorations: this.#ownerRestorations,
      ownerDivergences: this.#ownerDivergences,
      captured: this.#captured,
      settled: this.#settled,
      raced: this.#raced,
      deferredAttempts: this.#deferredAttempts,
      restrictedAttempts: this.#restrictedAttempts,
    });
  }

  async onAcceptedTick(
    quote: AcceptedQuote,
    capability: unknown,
  ): Promise<PositionProtectionTickResult> {
    const counts = new TickCounts();
    // Neither an unsafe spread nor a closed/suspended provider quote is executable trigger evidence.
    if (quote.qualityFlags.includes("ABNORMAL_SPREAD")) return counts.result();
    if (quote.marketState !== undefined && quote.marketState !== "OPEN") return counts.result();
    const hotState = this.runtime.hotState;
    if (hotState === null) return counts.result();
    if (!this.#loaded) await this.load();

    const candidates = hotState
      .accountIdsForSymbol(quote.symbol)
      .flatMap((accountId) => {
        const account = hotState.getAccount(accountId);
        if (account === undefined || account.status !== "ACTIVE") return [];
        return account.positions
          .filter((position) => position.status === "OPEN" && position.symbol === quote.symbol)
          .map((position) => ({ position, reason: protectiveExitReason(position, quote) }));
      })
      .filter(
        (candidate): candidate is { position: HydratedPosition; reason: ProtectiveExitReason } =>
          candidate.reason !== null,
      )
      .sort(
        (left, right) =>
          left.position.tradingAccountId.localeCompare(right.position.tradingAccountId) ||
          left.position.id.localeCompare(right.position.id),
      );
    counts.candidates = candidates.length;

    // Capture before any dispatch. A capture failure escalates: the trigger cannot be secured.
    const capturedOnThisTick = new Set<string>();
    for (const { position } of candidates) {
      if (this.#tracked.has(protectionObligationKey(position.tradingAccountId, position.id)))
        continue;
      const captured = await this.triggers.capture({
        accountId: position.tradingAccountId,
        positionId: position.id,
        symbol: quote.symbol,
        quote: quoteEvidence(quote),
        observedAt: this.#clock.now(),
      });
      if (captured.outcome !== "CAPTURED" && captured.outcome !== "PENDING") continue;
      this.#track(captured.obligation);
      if (captured.outcome === "CAPTURED") {
        counts.captured += 1;
        this.#captured += 1;
        capturedOnThisTick.add(captured.obligation.key);
      }
    }

    for (const key of this.#keysForSymbol(quote.symbol)) {
      counts.record(
        await this.#attempt(key, capability, capturedOnThisTick.has(key) ? quote : undefined),
      );
    }
    return counts.result();
  }

  /** Retries every pending obligation outside a tick, honoring retry backoff. */
  async drainAll(): Promise<PositionProtectionTickResult> {
    const counts = new TickCounts();
    if (!this.#loaded) await this.load();
    for (const key of [...this.#tracked.keys()].sort()) {
      counts.record(await this.#attempt(key, undefined, undefined));
    }
    return counts.result();
  }

  /** Mandatory recovery before ordinary admission. Every durable obligation is attempted with
   * the runtime's recovery capability regardless of backoff, so each one ends settled, proven
   * flat, or pending with a verified owner behind a typed expected condition. Owner divergence,
   * shared-authority loss and unexpected failures reject and keep the Engine non-ready. */
  async recover(capability: object): Promise<void> {
    if (!this.#loaded) await this.load();
    const mode: AttemptMode = Object.freeze({ mandatory: true, ownerRestored: false });
    for (const key of [...this.#tracked.keys()].sort()) {
      const tracked = this.#tracked.get(key);
      // A concurrent tick attempt already owns this obligation's lane.
      if (tracked === undefined || this.#inFlight.has(key)) continue;
      this.#inFlight.add(key);
      try {
        await this.#attemptTracked(tracked, capability, undefined, mode);
      } finally {
        this.#inFlight.delete(key);
      }
    }
  }

  #track(obligation: ProtectionObligation): void {
    if (this.#tracked.has(obligation.key)) return;
    const dependencySymbols = pnlDependencySymbols(obligation.evidence.symbol);
    this.#tracked.set(obligation.key, {
      obligation,
      dependencySymbols,
      failures: 0,
      notBefore: 0,
    });
    for (const symbol of dependencySymbols) {
      const keys = this.#bySymbol.get(symbol) ?? new Set<string>();
      keys.add(obligation.key);
      this.#bySymbol.set(symbol, keys);
    }
  }

  #untrack(tracked: TrackedObligation): void {
    this.#tracked.delete(tracked.obligation.key);
    for (const symbol of tracked.dependencySymbols) {
      const keys = this.#bySymbol.get(symbol);
      keys?.delete(tracked.obligation.key);
      if (keys?.size === 0) this.#bySymbol.delete(symbol);
    }
  }

  #keysForSymbol(symbol: string): readonly string[] {
    return [...(this.#bySymbol.get(symbol) ?? [])].sort();
  }

  async #attempt(
    key: string,
    capability: unknown,
    triggeringQuote: AcceptedQuote | undefined,
  ): Promise<AttemptOutcome> {
    const tracked = this.#tracked.get(key);
    if (tracked === undefined || this.#inFlight.has(key)) return "SKIPPED";
    if (this.#clock.now().getTime() < tracked.notBefore) return "SKIPPED";
    this.#inFlight.add(key);
    try {
      return await this.#attemptTracked(tracked, capability, triggeringQuote, TICK_ATTEMPT);
    } finally {
      this.#inFlight.delete(key);
    }
  }

  async #attemptTracked(
    tracked: TrackedObligation,
    capability: unknown,
    triggeringQuote: AcceptedQuote | undefined,
    mode: AttemptMode,
  ): Promise<AttemptOutcome> {
    const { accountId, positionId, reason } = tracked.obligation.evidence;
    const account = this.runtime.hotState?.getAccount(accountId);
    const position = account?.positions.find((item) => item.id === positionId);
    if (account === undefined || position === undefined)
      return this.#reconcileOwner(tracked, capability, triggeringQuote, mode);
    // Durable closes of a STOP_LOSS/TAKE_PROFIT require an ACTIVE account; terminal
    // liquidation or a lifecycle owner reduces other states. Never infer flatness here.
    if (account.status !== "ACTIVE") return this.#defer(tracked, "RESTRICTED", false);
    if (!this.#executableQuotesAvailable(position.symbol))
      return this.#defer(tracked, "DEFERRED", false);
    // Deterministic per remaining position version: identical to the pre-obligation key on the
    // first attempt, and never a new random financial identity on retry.
    const closeCommandId = `protection:${position.id}:${position.version.toString()}:${reason}`;
    try {
      const settled = await this.positions.close(
        {
          accountId,
          positionId,
          clientCommandId: closeCommandId,
          volume: position.openVolume,
          reason,
          // Only the capturing tick keeps its provider time; delayed closes record actual time.
          ...(triggeringQuote?.providerTimestamp === null ||
          triggeringQuote?.providerTimestamp === undefined
            ? {}
            : { occurredAt: new Date(triggeringQuote.providerTimestamp) }),
        },
        capability,
      );
      if (!decimalFromString(settled.remainingVolume).equals(0))
        return this.#defer(tracked, "DEFERRED", true);
      const resolved = await this.#resolve(tracked, mode, {
        kind: "SETTLED",
        executionId: settled.executionId,
        closeCommandId,
        closedVolume: settled.closedVolume,
        positionVersion: settled.positionVersion.toString(),
        resolvedAt: this.#clock.now(),
      });
      return resolved ? "SETTLED" : "DEFERRED";
    } catch (error: unknown) {
      return this.#classify(tracked, error, capability, triggeringQuote, mode);
    }
  }

  #classify(
    tracked: TrackedObligation,
    error: unknown,
    capability: unknown,
    triggeringQuote: AcceptedQuote | undefined,
    mode: AttemptMode,
  ): Promise<AttemptOutcome> | AttemptOutcome {
    if (error instanceof EngineRuntimeUnavailableError) {
      // The obligation is durable; only lost authority escalates to shared fail-closed handling.
      // A mandatory pass cannot complete without shared authority either.
      if (error.reason === "OWNERSHIP_UNAVAILABLE" || (mode.mandatory && error.scope === "GLOBAL"))
        throw error;
      return this.#defer(tracked, error.scope === "ACCOUNT" ? "RESTRICTED" : "DEFERRED", false);
    }
    // Hot state disagrees with the close: durable truth decides between a race and divergence.
    if (error instanceof EngineHotStateError)
      return this.#reconcileOwner(tracked, capability, triggeringQuote, mode);
    if (error instanceof PositionCloseError) {
      if (error.code === "FEED_UNAVAILABLE") return this.#defer(tracked, "DEFERRED", false);
      if (error.code === "ACCOUNT_NOT_ACTIVE") return this.#defer(tracked, "RESTRICTED", false);
      if (error.code === "POSITION_NOT_FOUND" || error.code === "POSITION_NOT_OPEN")
        return this.#reconcileOwner(tracked, capability, triggeringQuote, mode);
      if (mode.mandatory) throw error;
      if (error.code === "ENGINE_UNAVAILABLE") return this.#defer(tracked, "DEFERRED", true);
      if (
        error.code === "PERSISTENCE_FAILURE" &&
        !(error.cause instanceof PositionClosePersistenceError && error.cause.invariant)
      ) {
        // Commit outcome unknown: the next attempt replays the same close identity first.
        return this.#defer(tracked, "DEFERRED", true);
      }
    }
    // INVALID_CLOSE, IDEMPOTENCY_KEY_CONFLICT, settlement invariants and unknown failures.
    throw error;
  }

  /** The hot owner is missing or disagrees. A durably flat position is a legitimate close race;
   * a durably open position on an ACTIVE account is owner divergence, never resolved because
   * hot state lacks it: the exact account is rehydrated under current ownership and retried
   * once, otherwise mandatory recovery fails until an owner exists. */
  async #reconcileOwner(
    tracked: TrackedObligation,
    capability: unknown,
    triggeringQuote: AcceptedQuote | undefined,
    mode: AttemptMode,
  ): Promise<AttemptOutcome> {
    const { accountId, positionId } = tracked.obligation.evidence;
    let durable;
    try {
      durable = await this.triggers.inspect(accountId, positionId);
    } catch (error: unknown) {
      if (mode.mandatory) throw error;
      return this.#defer(tracked, "DEFERRED", true);
    }
    const flat =
      durable.positionStatus === "CLOSED" ||
      (durable.openVolume !== null && decimalFromString(durable.openVolume).equals(0));
    if (flat) {
      const resolved = await this.#resolve(tracked, mode, {
        kind: "POSITION_FLAT",
        resolvedAt: this.#clock.now(),
      });
      return resolved ? "RACED" : "DEFERRED";
    }
    // Terminal liquidation and lifecycle owners reduce non-ACTIVE accounts.
    if (durable.accountStatus !== "ACTIVE") return this.#defer(tracked, "RESTRICTED", true);
    if (!mode.ownerRestored && this.runtime.restoreAccountOwnership !== undefined) {
      let restored: boolean;
      try {
        restored = await this.runtime.restoreAccountOwnership(accountId);
      } catch (error: unknown) {
        // An explicit account quarantine contains the exposure until authoritative reconciliation.
        if (
          error instanceof EngineRuntimeUnavailableError &&
          error.reason === "ACCOUNT_QUARANTINED"
        )
          return this.#defer(tracked, "RESTRICTED", true);
        if (mode.mandatory || !(error instanceof EngineRuntimeUnavailableError)) throw error;
        return this.#defer(tracked, error.scope === "ACCOUNT" ? "RESTRICTED" : "DEFERRED", true);
      }
      const owner = this.runtime.hotState
        ?.getAccount(accountId)
        ?.positions.find((item) => item.id === positionId);
      if (restored && owner !== undefined) {
        this.#ownerRestorations += 1;
        this.#diagnostic({
          event: "PROTECTION_OWNER_RESTORED",
          tradingAccountId: accountId,
          positionId,
        });
        return this.#attemptTracked(tracked, capability, triggeringQuote, {
          ...mode,
          ownerRestored: true,
        });
      }
    }
    this.#ownerDivergences += 1;
    const divergence = new ProtectionOwnerDivergenceError(accountId, positionId);
    this.#diagnostic({
      event: "PROTECTION_OWNER_DIVERGENCE",
      tradingAccountId: accountId,
      positionId,
    });
    if (mode.mandatory) throw divergence;
    // Never deferred silently: ordinary admission closes and recovery retries the owner.
    this.runtime.requireMandatoryRecovery?.(`${divergence.name}: ${divergence.message}`);
    return this.#defer(tracked, "DEFERRED", true);
  }

  async #resolve(
    tracked: TrackedObligation,
    mode: AttemptMode,
    resolution: ProtectionObligationResolution,
  ): Promise<boolean> {
    let result;
    try {
      result = await this.triggers.resolve(
        tracked.obligation.key,
        tracked.obligation.evidence.positionId,
        resolution,
      );
    } catch (error: unknown) {
      if (mode.mandatory) throw error;
      // The settlement (if any) is durable; completion is retried from durable flat proof.
      this.#defer(tracked, "DEFERRED", true);
      return false;
    }
    if (result === "NOT_FLAT") {
      this.#defer(tracked, "DEFERRED", true);
      return false;
    }
    this.#untrack(tracked);
    if (resolution.kind === "SETTLED") this.#settled += 1;
    else this.#raced += 1;
    return true;
  }

  #defer(
    tracked: TrackedObligation,
    outcome: "DEFERRED" | "RESTRICTED",
    backoff: boolean,
  ): AttemptOutcome {
    if (backoff) {
      tracked.failures += 1;
      tracked.notBefore =
        this.#clock.now().getTime() +
        Math.min(
          MINIMUM_RETRY_MILLISECONDS * 2 ** Math.min(tracked.failures - 1, 16),
          MAXIMUM_RETRY_MILLISECONDS,
        );
    }
    if (outcome === "DEFERRED") this.#deferredAttempts += 1;
    else this.#restrictedAttempts += 1;
    return outcome;
  }

  /** Only the typed quote-unavailability refusal is ordinary market unavailability; any other
   * failure is a fault and escalates. */
  #executableQuotesAvailable(symbol: string): boolean {
    if (this.options.quotes === undefined) return true;
    try {
      for (const dependency of pnlDependencySymbols(symbol))
        this.options.quotes.requireTradableQuote(dependency);
      return true;
    } catch (error: unknown) {
      if (error instanceof TradableQuoteUnavailableError) return false;
      throw error;
    }
  }

  #diagnostic(event: Readonly<Record<string, string>>): void {
    try {
      (this.options.onDiagnostic ?? ((value) => console.warn(JSON.stringify(value))))(event);
    } catch {
      // Diagnostics never change protection outcomes.
    }
  }
}
