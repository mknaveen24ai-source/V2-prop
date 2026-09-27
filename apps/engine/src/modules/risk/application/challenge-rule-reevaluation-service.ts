import { withTransaction, type DatabaseClient, type QueryResultRow } from "@propfirm/database";
import type { Clock } from "@propfirm/shared/time";
import type { EngineRuntime } from "../../runtime/application/index.js";
import type { LiveRiskService } from "./live-risk-service.js";

interface ReevaluationJobRow extends QueryResultRow {
  readonly id: string;
  readonly aggregate_id: string;
  readonly payload: unknown;
  readonly attempt_count: number;
}

interface AccountStatusRow extends QueryResultRow {
  readonly status: string;
}

interface ReevaluationPayload {
  readonly tradingAccountId: string;
  readonly ruleVersion: number;
  readonly ruleVersionId: string | null;
  readonly dailyLossPercent: string | null;
  readonly overallLossPercent: string | null;
}

interface RuleRow extends QueryResultRow {
  readonly rule_version: number;
  readonly daily_loss_percent: string;
  readonly overall_loss_percent: string;
}

export interface ChallengeRuleReevaluationPollResult {
  readonly claimed: number;
  readonly completed: number;
  readonly deferred: number;
}

function payload(value: unknown): ReevaluationPayload {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("Challenge rule reevaluation payload is invalid");
  }
  const row = value as Record<string, unknown>;
  if (
    typeof row["tradingAccountId"] !== "string" ||
    row["tradingAccountId"].length === 0 ||
    typeof row["ruleVersion"] !== "number" ||
    !Number.isSafeInteger(row["ruleVersion"]) ||
    row["ruleVersion"] < 1 ||
    (row["ruleVersionId"] !== undefined && typeof row["ruleVersionId"] !== "string") ||
    (row["dailyLossPercent"] !== undefined && typeof row["dailyLossPercent"] !== "string") ||
    (row["overallLossPercent"] !== undefined && typeof row["overallLossPercent"] !== "string")
  ) {
    throw new TypeError("Challenge rule reevaluation payload is invalid");
  }
  return {
    tradingAccountId: row["tradingAccountId"],
    ruleVersion: row["ruleVersion"],
    ruleVersionId: row["ruleVersionId"] ?? null,
    dailyLossPercent: row["dailyLossPercent"] ?? null,
    overallLossPercent: row["overallLossPercent"] ?? null,
  };
}

function errorCode(error: unknown): string {
  if (error instanceof Error && error.name.length > 0) return error.name.slice(0, 120);
  return "RULE_REEVALUATION_FAILED";
}

/**
 * Consumes the durable per-account jobs emitted in the same transaction as a rule publication.
 * Locks expire so a process crash cannot strand work; financial evaluation remains serialized by
 * EngineRuntime and the durable breach claim is idempotent.
 */
export class ChallengeRuleReevaluationService {
  #timer: ReturnType<typeof setInterval> | undefined;
  #polling: Promise<ChallengeRuleReevaluationPollResult> | undefined;

  constructor(
    private readonly database: DatabaseClient,
    private readonly runtime: EngineRuntime,
    private readonly risk: Pick<LiveRiskService, "reevaluateAccountForPublishedRule">,
    private readonly clock: Clock,
    private readonly intervalMilliseconds = 1_000,
    private readonly batchSize = 50,
  ) {
    if (!Number.isSafeInteger(intervalMilliseconds) || intervalMilliseconds < 250) {
      throw new RangeError("Rule reevaluation interval must be at least 250 milliseconds");
    }
    if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 500) {
      throw new RangeError("Rule reevaluation batch size must be between 1 and 500");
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

  poll(): Promise<ChallengeRuleReevaluationPollResult> {
    if (this.#polling !== undefined) return this.#polling;
    const operation = this.#poll();
    this.#polling = operation;
    const clear = () => {
      if (this.#polling === operation) this.#polling = undefined;
    };
    void operation.then(clear, clear);
    return operation;
  }

  async #poll(): Promise<ChallengeRuleReevaluationPollResult> {
    if (!this.runtime.status().ready)
      return Object.freeze({ claimed: 0, completed: 0, deferred: 0 });
    const now = this.clock.now();
    const jobs = await withTransaction(this.database.pool, async (transaction) => {
      const selected = await transaction.query<ReevaluationJobRow>(
        `SELECT id,aggregate_id,payload,attempt_count
           FROM outbox_messages
          WHERE event_type='ChallengeRuleReevaluationRequested'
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

    let completed = 0;
    let deferred = 0;
    for (const job of jobs) {
      try {
        const input = payload(job.payload);
        if (input.tradingAccountId !== job.aggregate_id) {
          throw new TypeError("Challenge rule reevaluation aggregate does not match payload");
        }
        const hotAccount = this.runtime.hotState?.getAccount(input.tradingAccountId);
        if (hotAccount === undefined) {
          const durable = await this.database.query<AccountStatusRow>(
            "SELECT status FROM trading_accounts WHERE id=$1",
            [input.tradingAccountId],
          );
          if (durable.rows[0]?.status === "ACTIVE") {
            throw new Error("Active account is absent from Engine hot state");
          }
        } else {
          const rule = await this.#publishedRule(input);
          await this.risk.reevaluateAccountForPublishedRule(input.tradingAccountId, rule);
        }
        const finished = await this.database.query(
          `UPDATE outbox_messages
              SET published_at=$3,locked_by=NULL,locked_at=NULL,last_error_code=NULL
            WHERE id=$1 AND published_at IS NULL AND locked_by=$2`,
          [job.id, this.runtime.instanceId, this.clock.now()],
        );
        if (finished.rowCount !== 1) throw new Error("Rule reevaluation job lock was lost");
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
    return Object.freeze({ claimed: jobs.length, completed, deferred });
  }

  async #publishedRule(input: ReevaluationPayload) {
    if (input.dailyLossPercent !== null && input.overallLossPercent !== null) {
      return Object.freeze({
        ruleVersion: input.ruleVersion,
        dailyLossPercent: input.dailyLossPercent,
        overallLossPercent: input.overallLossPercent,
      });
    }
    if (input.ruleVersionId === null) {
      throw new TypeError("Published challenge rule values are absent from reevaluation payload");
    }
    const result = await this.database.query<RuleRow>(
      `SELECT rule_version,daily_loss_percent::text,overall_loss_percent::text
         FROM challenge_model_rule_versions
        WHERE id=$1 AND rule_version=$2`,
      [input.ruleVersionId, input.ruleVersion],
    );
    const row = result.rows[0];
    if (row === undefined) throw new Error("Published challenge rule is unavailable");
    return Object.freeze({
      ruleVersion: row.rule_version,
      dailyLossPercent: row.daily_loss_percent,
      overallLossPercent: row.overall_loss_percent,
    });
  }
}
