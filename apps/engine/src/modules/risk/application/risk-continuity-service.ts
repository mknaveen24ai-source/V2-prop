import type { Clock } from "@propfirm/shared/time";
import type { EngineRiskContinuityPort } from "../../runtime/application/index.js";

/** How a tenure began: what the predecessor proved, and how many accounts were held because it
 * could not prove its last interval complete. */
export interface RiskContinuityOpening {
  readonly epochId: string;
  readonly predecessorEpochId: string | null;
  readonly predecessorState: "NONE_BOOTSTRAP" | "CLEAN" | "UNCLEAN";
  readonly heldAccounts: number;
}

export interface RiskContinuityPersistencePort {
  /** One transaction: contain any unproven predecessor interval, then open this tenure. */
  open(epochId: string, engineInstanceId: string): Promise<RiskContinuityOpening>;
  /** Proven-complete horizon = PostgreSQL risk time minus `lagMilliseconds`. False when the
   * epoch is no longer OPEN (a successor contained it): this tenure has lost authority. */
  checkpoint(epochId: string, lagMilliseconds: number): Promise<boolean>;
  closeClean(
    epochId: string,
    lagMilliseconds: number,
    proof: Readonly<Record<string, string | number>>,
  ): Promise<boolean>;
}

/** Sources of risk obligations that only memory holds. Any such obligation means the tenure
 * cannot be proven complete. */
export interface RiskContinuityProofSource {
  statistics(): { readonly unpersistedBreachClaims: number };
}

export interface RiskContinuityStatus {
  readonly state: "UNOPENED" | "OPEN" | "UNPROVEN" | "CLOSED_CLEAN" | "LEFT_OPEN" | "LOST";
  readonly epochId: string | null;
  readonly predecessorState: RiskContinuityOpening["predecessorState"] | null;
  readonly heldAccountsAtOpen: number;
  readonly unprovenSince: string | null;
  readonly inFlightObservations: number;
  readonly lastCheckpointAt: string | null;
  readonly checkpointFailures: number;
}

export interface EngineRiskContinuityDependencies {
  readonly persistence: RiskContinuityPersistencePort;
  readonly proof: RiskContinuityProofSource;
  readonly clock: Clock;
  readonly engineInstanceId: string;
  readonly createId: () => string;
  /** True only while this tenure still owns risk authority (not stopping, ownership held). */
  readonly authority: () => boolean;
  /** A successor contained this tenure's epoch: authority is gone. */
  readonly onAuthorityLost?: () => void;
  readonly onDiagnostic?: (event: Readonly<Record<string, string>>) => void;
  readonly checkpointMilliseconds?: number;
}

/** Durable risk continuity (CTO-PV1-004, zero grace). Every accepted market observation runs
 * inside `track`. The proven horizon advances only to the start of the oldest observation still
 * in flight; any failed observation latches the tenure unproven from its start, so the epoch can
 * never close clean and the successor holds every account exposed since then. */
export class EngineRiskContinuity implements EngineRiskContinuityPort {
  readonly #inFlight = new Map<symbol, number>();
  #epochId: string | null = null;
  #opening: RiskContinuityOpening | undefined;
  #unprovenSince: number | undefined;
  #state: RiskContinuityStatus["state"] = "UNOPENED";
  #timer: ReturnType<typeof setInterval> | undefined;
  #checkpointing: Promise<void> | undefined;
  #lastCheckpointAt: Date | undefined;
  #checkpointFailures = 0;

  constructor(private readonly dependencies: EngineRiskContinuityDependencies) {}

  get epochId(): string | null {
    return this.#epochId;
  }

  async open(): Promise<void> {
    this.stopCheckpoints();
    this.#inFlight.clear();
    this.#unprovenSince = undefined;
    this.#epochId = null;
    const epochId = this.dependencies.createId();
    const opening = await this.dependencies.persistence.open(
      epochId,
      this.dependencies.engineInstanceId,
    );
    this.#epochId = opening.epochId;
    this.#opening = opening;
    this.#state = "OPEN";
    this.#diagnostic({
      event: "ENGINE_RISK_CONTINUITY_OPENED",
      epochId: opening.epochId,
      predecessorState: opening.predecessorState,
      predecessorEpochId: opening.predecessorEpochId ?? "",
      heldAccounts: opening.heldAccounts.toString(),
    });
    const interval = this.dependencies.checkpointMilliseconds ?? 1_000;
    this.#timer = setInterval(() => void this.checkpoint(), interval);
    this.#timer.unref?.();
  }

  /** Wraps the whole accepted-tick path. A rejection anywhere in it means some account's risk
   * for that quote may be unaccounted for. */
  async track<Result>(operation: () => Promise<Result>): Promise<Result> {
    const token = Symbol("observation");
    const startedAt = this.dependencies.clock.now().getTime();
    this.#inFlight.set(token, startedAt);
    try {
      return await operation();
    } catch (error: unknown) {
      this.#latch(startedAt, error);
      throw error;
    } finally {
      this.#inFlight.delete(token);
    }
  }

  /** Advances the proven horizon; never past an unproven observation. */
  checkpoint(): Promise<void> {
    this.#checkpointing ??= this.#checkpoint().finally(() => {
      this.#checkpointing = undefined;
    });
    return this.#checkpointing;
  }

  stopCheckpoints(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  /** Clean only on positive proof: no latched failure, nothing in flight, no memory-only
   * obligation, and the database records it while this tenure is still the open one. */
  async close(): Promise<void> {
    this.stopCheckpoints();
    await this.#checkpointing;
    const epochId = this.#epochId;
    if (epochId === null || this.#state === "LOST") return;
    const unpersisted = this.dependencies.proof.statistics().unpersistedBreachClaims;
    const blocker =
      this.#unprovenSince !== undefined
        ? "OBSERVATION_FAILED"
        : this.#inFlight.size > 0
          ? "OBSERVATION_IN_FLIGHT"
          : unpersisted > 0
            ? "UNPERSISTED_RISK_EVIDENCE"
            : null;
    if (blocker !== null) {
      this.#state = "LEFT_OPEN";
      this.#diagnostic({ event: "ENGINE_RISK_CONTINUITY_LEFT_OPEN", epochId, reason: blocker });
      return;
    }
    let closed: boolean;
    try {
      closed = await this.dependencies.persistence.closeClean(epochId, 0, {
        unpersistedBreachClaims: unpersisted,
        inFlightObservations: 0,
        engineInstanceId: this.dependencies.engineInstanceId,
      });
    } catch (error: unknown) {
      this.#state = "LEFT_OPEN";
      this.#diagnostic({
        event: "ENGINE_RISK_CONTINUITY_LEFT_OPEN",
        epochId,
        reason: error instanceof Error ? error.name : "DATABASE_FAILURE",
      });
      throw error;
    }
    this.#state = closed ? "CLOSED_CLEAN" : "LOST";
    if (!closed)
      this.#diagnostic({ event: "ENGINE_RISK_CONTINUITY_SUPERSEDED", epochId, reason: "CLOSE" });
  }

  status(): RiskContinuityStatus {
    return Object.freeze({
      state: this.#state,
      epochId: this.#epochId,
      predecessorState: this.#opening?.predecessorState ?? null,
      heldAccountsAtOpen: this.#opening?.heldAccounts ?? 0,
      unprovenSince:
        this.#unprovenSince === undefined ? null : new Date(this.#unprovenSince).toISOString(),
      inFlightObservations: this.#inFlight.size,
      lastCheckpointAt: this.#lastCheckpointAt?.toISOString() ?? null,
      checkpointFailures: this.#checkpointFailures,
    });
  }

  async #checkpoint(): Promise<void> {
    const epochId = this.#epochId;
    if (epochId === null || this.#state !== "OPEN" || !this.dependencies.authority()) return;
    // Evidence a failed capture left only in memory freezes the horizon where it stands.
    if (this.dependencies.proof.statistics().unpersistedBreachClaims > 0) return;
    const now = this.dependencies.clock.now().getTime();
    const oldest = Math.min(now, ...this.#inFlight.values());
    try {
      const current = await this.dependencies.persistence.checkpoint(
        epochId,
        Math.max(0, now - oldest),
      );
      if (!current) {
        this.#state = "LOST";
        this.stopCheckpoints();
        this.#diagnostic({
          event: "ENGINE_RISK_CONTINUITY_SUPERSEDED",
          epochId,
          reason: "CHECKPOINT",
        });
        this.dependencies.onAuthorityLost?.();
        return;
      }
      this.#lastCheckpointAt = this.dependencies.clock.now();
    } catch {
      // The horizon simply stays where it was; the interval since then remains unproven.
      this.#checkpointFailures += 1;
    }
  }

  #latch(startedAt: number, error: unknown): void {
    if (this.#unprovenSince !== undefined && this.#unprovenSince <= startedAt) return;
    this.#unprovenSince = startedAt;
    if (this.#state === "OPEN") this.#state = "UNPROVEN";
    this.#diagnostic({
      event: "ENGINE_RISK_CONTINUITY_UNPROVEN",
      epochId: this.#epochId ?? "",
      since: new Date(startedAt).toISOString(),
      reason: error instanceof Error ? error.name : "UNKNOWN_FAILURE",
    });
  }

  #diagnostic(event: Readonly<Record<string, string>>): void {
    try {
      (this.dependencies.onDiagnostic ?? ((value) => console.warn(JSON.stringify(value))))(event);
    } catch {
      // Diagnostics never change continuity outcomes.
    }
  }
}
