import { withTransaction, type DatabaseClient, type QueryResultRow } from "@propfirm/database";
import type { Clock } from "@propfirm/shared/time";
import type { HydratedTradingAccount } from "../domain/index.js";
import type { EngineRuntime } from "./engine-runtime.js";

interface LifecycleJobRow extends QueryResultRow {
  readonly id: string;
  readonly event_type:
    | "ChallengePhaseActivated"
    | "FundedAccountActivated"
    | "ChallengeFailed"
    | "FundedFailed"
    | "UniversalFundedFailed"
    | "UniversalFundedInactivityFailed"
    | "ChallengePhaseReviewRequested"
    | "UniversalPayoutRequested"
    | "UniversalPayoutREJECTED"
    | "UniversalPayoutCANCELLED"
    | "UniversalPayoutPaid"
    | "PayoutProceedAuthorized"
    | "AdminAccountLocked"
    | "AdminAccountUnlocked"
    | "FridayWorkingOrderCancelled"
    | "DailyRiskRolledOver";
  readonly payload: unknown;
  readonly attempt_count: number;
}

interface AccountIdRow extends QueryResultRow {
  readonly trading_account_id: string;
}

interface AccountHydrationPort {
  loadAccount(accountId: string): Promise<HydratedTradingAccount | null>;
}

export interface EngineAccountLifecyclePollResult {
  readonly claimed: number;
  readonly added: number;
  readonly removed: number;
  readonly completed: number;
  readonly deferred: number;
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("Engine account lifecycle payload is invalid");
  }
  return value as Record<string, unknown>;
}

function errorCode(error: unknown): string {
  if (error instanceof Error && error.name.length > 0) return error.name.slice(0, 120);
  return "ENGINE_ACCOUNT_LIFECYCLE_FAILED";
}

const ACTIVATION_EVENTS = new Set<LifecycleJobRow["event_type"]>([
  "ChallengePhaseActivated",
  "FundedAccountActivated",
]);

const ACCOUNT_REHYDRATION_EVENTS = new Set<LifecycleJobRow["event_type"]>([
  "DailyRiskRolledOver",
  "FridayWorkingOrderCancelled",
  "AdminAccountLocked",
  "AdminAccountUnlocked",
  "ChallengePhaseReviewRequested",
  "UniversalPayoutRequested",
  "UniversalPayoutREJECTED",
  "UniversalPayoutCANCELLED",
  "UniversalPayoutPaid",
  "PayoutProceedAuthorized",
]);

/** Synchronizes durable activation/removal events without waiting for an Engine restart. */
export class EngineAccountLifecycleService {
  #timer: ReturnType<typeof setInterval> | undefined;
  #polling: Promise<EngineAccountLifecyclePollResult> | undefined;

  constructor(
    private readonly database: DatabaseClient,
    private readonly runtime: EngineRuntime,
    private readonly hydration: AccountHydrationPort,
    private readonly clock: Clock,
    private readonly intervalMilliseconds = 1_000,
    private readonly batchSize = 50,
  ) {
    if (!Number.isSafeInteger(intervalMilliseconds) || intervalMilliseconds < 250) {
      throw new RangeError("Account lifecycle interval must be at least 250 milliseconds");
    }
    if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 500) {
      throw new RangeError("Account lifecycle batch size must be between 1 and 500");
    }
  }

  start(): void {
    if (this.#timer !== undefined) return;
    const run = () => void this.poll().catch(() => undefined);
    run();
    this.#timer = setInterval(run, this.intervalMilliseconds);
  }

  stop(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
  }

  poll(): Promise<EngineAccountLifecyclePollResult> {
    if (this.#polling !== undefined) return this.#polling;
    const operation = this.#poll();
    this.#polling = operation;
    const clear = () => {
      if (this.#polling === operation) this.#polling = undefined;
    };
    void operation.then(clear, clear);
    return operation;
  }

  async #poll(): Promise<EngineAccountLifecyclePollResult> {
    if (!this.runtime.status().ready) {
      return Object.freeze({ claimed: 0, added: 0, removed: 0, completed: 0, deferred: 0 });
    }
    const now = this.clock.now();
    const jobs = await withTransaction(this.database.pool, async (transaction) => {
      const selected = await transaction.query<LifecycleJobRow>(
        `SELECT id,event_type,payload,attempt_count
           FROM outbox_messages
          WHERE event_type IN (
            'ChallengePhaseActivated','FundedAccountActivated','ChallengeFailed','FundedFailed',
            'UniversalFundedFailed','UniversalFundedInactivityFailed',
            'ChallengePhaseReviewRequested','UniversalPayoutRequested','UniversalPayoutREJECTED',
            'UniversalPayoutCANCELLED','UniversalPayoutPaid','PayoutProceedAuthorized','AdminAccountLocked','AdminAccountUnlocked','DailyRiskRolledOver','FridayWorkingOrderCancelled'
          )
            AND published_at IS NULL AND available_at <= $1
            AND (locked_at IS NULL OR locked_at < $1::timestamptz - interval '1 minute')
          ORDER BY created_at,id
          LIMIT $2
          FOR UPDATE SKIP LOCKED`,
        [now, this.batchSize],
      );
      for (const job of selected.rows) {
        await transaction.query(
          `UPDATE outbox_messages
              SET locked_by=$2,locked_at=$3,attempt_count=attempt_count+1,last_error_code=NULL
            WHERE id=$1 AND published_at IS NULL`,
          [job.id, this.runtime.instanceId, now],
        );
      }
      return selected.rows;
    });

    let added = 0;
    let removed = 0;
    let completed = 0;
    let deferred = 0;
    for (const job of jobs) {
      try {
        const accountId = await this.#accountId(job);
        if (ACCOUNT_REHYDRATION_EVENTS.has(job.event_type)) {
          const account = await this.hydration.loadAccount(accountId);
          if (account === null) {
            if (await this.runtime.removeHydratedAccount(accountId)) removed += 1;
          } else if (await this.runtime.synchronizeHydratedAccount(account)) {
            added += 1;
          }
        } else if (ACTIVATION_EVENTS.has(job.event_type)) {
          const account = await this.hydration.loadAccount(accountId);
          if (account !== null && (await this.runtime.addHydratedAccount(account))) added += 1;
        } else {
          const account = await this.hydration.loadAccount(accountId);
          if (account === null && (await this.runtime.removeHydratedAccount(accountId))) {
            removed += 1;
          }
        }
        const finished = await this.database.query(
          `UPDATE outbox_messages
              SET published_at=$3,locked_by=NULL,locked_at=NULL,last_error_code=NULL
            WHERE id=$1 AND published_at IS NULL AND locked_by=$2`,
          [job.id, this.runtime.instanceId, this.clock.now()],
        );
        if (finished.rowCount !== 1) throw new Error("Account lifecycle job lock was lost");
        completed += 1;
      } catch (error: unknown) {
        const retryAt = new Date(
          this.clock.now().getTime() +
            Math.min(60_000, Math.max(2_000, (job.attempt_count + 1) * 2_000)),
        );
        await this.database.query(
          `UPDATE outbox_messages
              SET available_at=$3,locked_by=NULL,locked_at=NULL,last_error_code=$4
            WHERE id=$1 AND published_at IS NULL AND locked_by=$2`,
          [job.id, this.runtime.instanceId, retryAt, errorCode(error)],
        );
        deferred += 1;
      }
    }
    return Object.freeze({ claimed: jobs.length, added, removed, completed, deferred });
  }

  async #accountId(job: LifecycleJobRow): Promise<string> {
    const payload = record(job.payload);
    if (typeof payload["tradingAccountId"] === "string") return payload["tradingAccountId"];
    if (
      (job.event_type === "ChallengePhaseActivated" ||
        job.event_type === "ChallengePhaseReviewRequested") &&
      typeof payload["attemptId"] === "string"
    ) {
      const result = await this.database.query<AccountIdRow>(
        "SELECT trading_account_id FROM challenge_phase_attempts WHERE id=$1",
        [payload["attemptId"]],
      );
      const accountId = result.rows[0]?.trading_account_id;
      if (accountId !== undefined) return accountId;
    }
    if (
      job.event_type.startsWith("UniversalPayout") &&
      typeof payload["fundedAccountId"] === "string"
    ) {
      const result = await this.database.query<AccountIdRow>(
        `SELECT trading_account_id
           FROM funded_account_instances
          WHERE funded_account_id=$1 AND status='ACTIVE'
          ORDER BY instance_number DESC
          LIMIT 1`,
        [payload["fundedAccountId"]],
      );
      const accountId = result.rows[0]?.trading_account_id;
      if (accountId !== undefined) return accountId;
    }
    if (job.event_type === "FundedFailed" && typeof payload["fundedAccountId"] === "string") {
      const result = await this.database.query<AccountIdRow>(
        `SELECT trading_account_id
           FROM funded_account_instances
          WHERE funded_account_id=$1
          ORDER BY instance_number DESC
          LIMIT 1`,
        [payload["fundedAccountId"]],
      );
      const accountId = result.rows[0]?.trading_account_id;
      if (accountId !== undefined) return accountId;
    }
    throw new TypeError("Activated trading account ID is unavailable");
  }
}
