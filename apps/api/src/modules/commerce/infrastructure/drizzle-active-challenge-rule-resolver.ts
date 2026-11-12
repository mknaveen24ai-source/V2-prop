import type { JsonObject, JsonValue } from "@propfirm/contracts/api";
import type { DatabaseClient, QueryResultRow } from "@propfirm/database";
import { dailyReferenceModeForRuleVersion } from "@propfirm/shared/challenge-products";
import type { ChallengeCreationTransaction } from "../../challenges/application/index.js";
import { databaseTransactionForChallengeCreation } from "../../challenges/infrastructure/index.js";
import type {
  ChallengeRuleSnapshotProvider,
  ChallengeRuleSnapshotResult,
} from "../application/index.js";
import { commerceError } from "../domain/index.js";

interface RuleRow extends QueryResultRow {
  readonly product_id: string;
  readonly challenge_model_id: string;
  readonly model_code: string;
  readonly model_number: number;
  readonly model_name: string;
  readonly challenge_type: "ONE_STEP" | "TWO_STEP";
  readonly model_rule_version_id: string;
  readonly rule_version: number;
  readonly daily_loss_percent: string;
  readonly overall_loss_percent: string;
  readonly consistency_percent: string | null;
  readonly duration_days: number | null;
  readonly journey_minimum_trading_days: number;
  readonly special_rule_type: "NONE" | "PRECISION_SCORE" | "AXIS_IDEA_RISK";
  readonly precision_required_score: number | null;
  readonly precision_average_planned_risk_percent: string | null;
  readonly precision_max_best_day_percent: string | null;
  readonly precision_max_single_day_loss_percent: string | null;
  readonly axis_max_combined_planned_risk_percent: string | null;
  readonly ea_bots_allowed: boolean;
  readonly scalping_allowed: boolean;
  readonly swing_allowed: boolean;
  readonly overnight_allowed: boolean;
  readonly weekend_allowed: boolean;
  readonly copy_trading_allowed: boolean;
  readonly maximum_open_positions: number | null;
  readonly news_provider: "FOREX_FACTORY";
  readonly news_impact: "HIGH";
  readonly news_window_minutes: number;
  readonly news_strike_limit: number;
  readonly phases: JsonValue;
}

interface CacheEntry {
  readonly expiresAt: number;
  readonly value: ChallengeRuleSnapshotResult;
}

const RULE_SELECT = `
SELECT products.id AS product_id, models.id AS challenge_model_id, models.model_code,
       models.model_number, models.model_name, models.challenge_type,
       versions.id AS model_rule_version_id, versions.rule_version,
       versions.daily_loss_percent::text, versions.overall_loss_percent::text,
       versions.consistency_percent::text, versions.duration_days,
       versions.journey_minimum_trading_days, versions.special_rule_type,
       versions.precision_required_score, versions.precision_average_planned_risk_percent::text,
       versions.precision_max_best_day_percent::text,
       versions.precision_max_single_day_loss_percent::text,
       versions.axis_max_combined_planned_risk_percent::text,
       versions.ea_bots_allowed, versions.scalping_allowed, versions.swing_allowed,
       versions.overnight_allowed, versions.weekend_allowed, versions.copy_trading_allowed,
       versions.maximum_open_positions, versions.news_provider, versions.news_impact,
       versions.news_window_minutes, versions.news_strike_limit,
       jsonb_agg(jsonb_build_object(
         'phaseNumber', phases.phase_number,
         'profitTargetPercent', phases.profit_target_percent::text,
         'minimumTradingDays', phases.minimum_trading_days,
         'requiredProfitableDays', phases.required_profitable_days,
         'requiredGreenDays', phases.required_green_days,
         'qualifyingDayPercent', phases.qualifying_day_percent::text,
         'requiredProfitableWeeks', phases.required_profitable_weeks,
         'qualifyingWeekPercent', phases.qualifying_week_percent::text
       ) ORDER BY phases.phase_number) AS phases
  FROM challenge_products products
  JOIN challenge_models models ON models.id=products.model_id AND models.status='ACTIVE'
    AND ((models.model_code='PROP_VENTURAS_ONE_STEP' AND models.challenge_type='ONE_STEP')
      OR (models.model_code='PROP_VENTURAS_TWO_STEP' AND models.challenge_type='TWO_STEP'))
  JOIN challenge_model_rule_versions versions ON versions.model_id=models.id
    AND versions.status='ACTIVE' AND versions.effective_at <= clock_timestamp()
  JOIN challenge_model_phase_rules phases ON phases.rule_version_id=versions.id
 WHERE products.id=$1 AND products.status='ACTIVE'
 GROUP BY products.id, models.id, versions.id`;

function isPhase(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function snapshot(row: RuleRow): ChallengeRuleSnapshotResult {
  if (!Array.isArray(row.phases)) {
    throw commerceError("CHALLENGE_RULE_CONFIGURATION_INVALID", "Challenge phases are invalid");
  }
  // The product's model selects the approved shape (spec 4.4): One-Step 12%; Two-Step 6% then 6%.
  const targets =
    row.model_code === "PROP_VENTURAS_ONE_STEP" && row.challenge_type === "ONE_STEP"
      ? ["12.00000000"]
      : row.model_code === "PROP_VENTURAS_TWO_STEP" && row.challenge_type === "TWO_STEP"
        ? ["6.00000000", "6.00000000"]
        : undefined;
  if (targets === undefined) {
    throw commerceError("CHALLENGE_RULE_CONFIGURATION_INVALID", "Challenge model is not supported");
  }
  const stepCount = targets.length;
  if (row.phases.length !== stepCount) {
    throw commerceError("CHALLENGE_RULE_CONFIGURATION_INVALID", "Challenge phase count is invalid");
  }
  const phasesValid = row.phases.every((value: unknown, index) => {
    return (
      isPhase(value) &&
      value["phaseNumber"] === index + 1 &&
      value["profitTargetPercent"] === targets[index]
    );
  });
  if (
    row.duration_days !== null ||
    row.daily_loss_percent !== "2.00000000" ||
    row.overall_loss_percent !== "4.00000000" ||
    row.consistency_percent !== "35.00000000" ||
    !phasesValid
  ) {
    throw commerceError(
      "CHALLENGE_RULE_CONFIGURATION_INVALID",
      "Current challenge rules contradict the approved business model",
    );
  }
  const qualification: JsonObject = Object.freeze({
    specialRuleType: row.special_rule_type,
    precisionRequiredScore: row.precision_required_score,
    precisionAveragePlannedRiskPercent: row.precision_average_planned_risk_percent,
    precisionMaxBestDayPercent: row.precision_max_best_day_percent,
    precisionMaxSingleDayLossPercent: row.precision_max_single_day_loss_percent,
    axisMaxCombinedPlannedRiskPercent: row.axis_max_combined_planned_risk_percent,
  });
  const ruleSnapshot: JsonObject = Object.freeze({
    schemaVersion: 2,
    ...(row.challenge_type === "ONE_STEP" ? { businessModel: "ONE_STEP_2026_10" } : {}),
    // Spec D1 to D3: rule version 4 and later capture verified equity at 00:00 UTC; earlier
    // versions keep the closed-balance reference they were sold with.
    dailyReferenceMode: dailyReferenceModeForRuleVersion(row.rule_version),
    brokerTimeZone: "UTC",
    maxDrawdownType: "TRAILING_BALANCE_REFERENCE",
    maxDrawdownLock: false,
    challengeModelId: row.challenge_model_id,
    modelRuleVersionId: row.model_rule_version_id,
    modelId: row.model_code,
    modelNumber: row.model_number,
    modelName: row.model_name,
    challengeType: row.challenge_type,
    stepCount,
    ruleVersion: row.rule_version,
    dailyLossPercent: row.daily_loss_percent,
    overallLossPercent: row.overall_loss_percent,
    consistencyPercent: row.consistency_percent,
    durationDays: row.duration_days,
    journeyMinimumTradingDays: row.journey_minimum_trading_days,
    qualification,
    permissions: Object.freeze({
      eaBotsAllowed: row.ea_bots_allowed,
      scalpingAllowed: row.scalping_allowed,
      swingAllowed: row.swing_allowed,
      overnightAllowed: row.overnight_allowed,
      weekendAllowed: row.weekend_allowed,
      copyTradingAllowed: row.copy_trading_allowed,
      maximumOpenPositions: row.maximum_open_positions,
    }),
    news: Object.freeze({
      enabled: false,
      provider: row.news_provider,
      impact: row.news_impact,
      windowMinutes: row.news_window_minutes,
      strikeLimit: row.news_strike_limit,
    }),
    phases: Object.freeze([...(row.phases as readonly JsonValue[])]),
  });
  return Object.freeze({ ruleSnapshot, ruleSnapshotVersion: row.rule_version });
}

export class DrizzleActiveChallengeRuleResolver implements ChallengeRuleSnapshotProvider {
  readonly #cache = new Map<string, CacheEntry>();

  constructor(
    private readonly database: DatabaseClient,
    private readonly ttlMilliseconds = 0,
  ) {
    if (!Number.isSafeInteger(ttlMilliseconds) || ttlMilliseconds < 0) {
      throw new RangeError("Challenge rule cache TTL must be a non-negative safe integer");
    }
  }

  async current(
    challengeProductId: string,
    transaction?: ChallengeCreationTransaction,
  ): Promise<ChallengeRuleSnapshotResult> {
    const now = Date.now();
    const cached = this.#cache.get(challengeProductId);
    if (cached !== undefined && cached.expiresAt > now) return cached.value;
    // P0-9: a caller's open transaction is used as is; only a caller without one uses the pool.
    const executor =
      transaction === undefined
        ? this.database
        : databaseTransactionForChallengeCreation(transaction);
    const result = await executor.query<RuleRow>(RULE_SELECT, [challengeProductId]);
    const row = result.rows[0];
    if (row === undefined || result.rows.length !== 1) {
      throw commerceError(
        "CHALLENGE_RULE_CONFIGURATION_INVALID",
        "A single active challenge rule version is required",
      );
    }
    const value = snapshot(row);
    this.#cache.set(challengeProductId, { value, expiresAt: now + this.ttlMilliseconds });
    return value;
  }

  invalidate(challengeProductId?: string): void {
    if (challengeProductId === undefined) this.#cache.clear();
    else this.#cache.delete(challengeProductId);
  }
}
