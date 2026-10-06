import { randomUUID } from "node:crypto";
import { withTransaction, type DatabaseClient, type QueryResultRow } from "@propfirm/database";
import { commerceError } from "../domain/index.js";
import type { PublishChallengeRuleRequest } from "../presentation/admin-product-api.schemas.js";

interface ModelRow extends QueryResultRow {
  readonly id: string;
  readonly model_code: string;
  readonly model_number: number;
  readonly model_name: string;
  readonly challenge_type: "ONE_STEP" | "TWO_STEP" | "THREE_STEP";
  readonly model_status: string;
  readonly rule_id: string;
  readonly rule_version: number;
  readonly effective_at: Date;
  readonly daily_loss_percent: string;
  readonly overall_loss_percent: string;
  readonly consistency_percent: string | null;
  readonly duration_days: number | null;
  readonly journey_minimum_trading_days: number;
  readonly special_rule_type: string;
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
  readonly news_provider: string;
  readonly news_impact: string;
  readonly news_window_minutes: number;
  readonly news_strike_limit: number;
}

interface PhaseRow extends QueryResultRow {
  readonly id: string;
  readonly rule_version_id: string;
  readonly phase_number: number;
  readonly profit_target_percent: string;
  readonly minimum_trading_days: number;
  readonly required_profitable_days: number;
  readonly required_green_days: number;
  readonly qualifying_day_percent: string | null;
  readonly required_profitable_weeks: number;
  readonly qualifying_week_percent: string | null;
}

const MODEL_SELECT = `SELECT model.id,model.model_code,model.model_number,model.model_name,
       model.challenge_type,model.status AS model_status,rule.id AS rule_id,
       rule.rule_version,rule.effective_at,rule.daily_loss_percent::text,
       rule.overall_loss_percent::text,rule.consistency_percent::text,rule.duration_days,
       rule.journey_minimum_trading_days,rule.special_rule_type,rule.precision_required_score,
       rule.precision_average_planned_risk_percent::text,
       rule.precision_max_best_day_percent::text,
       rule.precision_max_single_day_loss_percent::text,
       rule.axis_max_combined_planned_risk_percent::text,rule.ea_bots_allowed,
       rule.scalping_allowed,rule.swing_allowed,rule.overnight_allowed,rule.weekend_allowed,
       rule.copy_trading_allowed,rule.maximum_open_positions,rule.news_provider,
       rule.news_impact,rule.news_window_minutes,rule.news_strike_limit
  FROM challenge_models model
  JOIN challenge_model_rule_versions rule ON rule.model_id=model.id AND rule.status='ACTIVE'`;

const PHASE_SELECT = `SELECT id,rule_version_id,phase_number,profit_target_percent::text,
       minimum_trading_days,required_profitable_days,required_green_days,
       qualifying_day_percent::text,required_profitable_weeks,qualifying_week_percent::text
  FROM challenge_model_phase_rules`;

function ruleValue(row: ModelRow) {
  return {
    id: row.rule_id,
    ruleVersion: row.rule_version,
    effectiveAt: row.effective_at.toISOString(),
    dailyLossPercent: row.daily_loss_percent,
    overallLossPercent: row.overall_loss_percent,
    consistencyPercent: row.consistency_percent,
    durationDays: row.duration_days,
    journeyMinimumTradingDays: row.journey_minimum_trading_days,
    specialRuleType: row.special_rule_type,
    precisionRequiredScore: row.precision_required_score,
    precisionAveragePlannedRiskPercent: row.precision_average_planned_risk_percent,
    precisionMaxBestDayPercent: row.precision_max_best_day_percent,
    precisionMaxSingleDayLossPercent: row.precision_max_single_day_loss_percent,
    axisMaxCombinedPlannedRiskPercent: row.axis_max_combined_planned_risk_percent,
    eaBotsAllowed: row.ea_bots_allowed,
    scalpingAllowed: row.scalping_allowed,
    swingAllowed: row.swing_allowed,
    overnightAllowed: row.overnight_allowed,
    weekendAllowed: row.weekend_allowed,
    copyTradingAllowed: row.copy_trading_allowed,
    maximumOpenPositions: row.maximum_open_positions,
    newsProvider: row.news_provider,
    newsImpact: row.news_impact,
    newsWindowMinutes: row.news_window_minutes,
    newsStrikeLimit: row.news_strike_limit,
  };
}

function phaseValue(row: PhaseRow) {
  return {
    phaseNumber: row.phase_number,
    profitTargetPercent: row.profit_target_percent,
    minimumTradingDays: row.minimum_trading_days,
    requiredProfitableDays: row.required_profitable_days,
    requiredGreenDays: row.required_green_days,
    qualifyingDayPercent: row.qualifying_day_percent,
    requiredProfitableWeeks: row.required_profitable_weeks,
    qualifyingWeekPercent: row.qualifying_week_percent,
  };
}

export class DrizzleProductAdministration {
  constructor(private readonly database: DatabaseClient) {}

  async list() {
    const [models, phases, products, audits] = await Promise.all([
      this.database.query<ModelRow>(`${MODEL_SELECT} ORDER BY model.model_number`, []),
      this.database.query<PhaseRow>(`${PHASE_SELECT} ORDER BY rule_version_id,phase_number`, []),
      this.database.query<
        {
          id: string;
          model_id: string;
          account_size: string;
          base_price: string;
          currency: string;
          status: string;
          product_version: number;
        } & QueryResultRow
      >(
        `SELECT id,model_id,account_size::text,base_price::text,currency,status,product_version
           FROM challenge_products WHERE model_id IS NOT NULL ORDER BY model_id,account_size`,
        [],
      ),
      this.database.query<
        {
          id: string;
          admin_id: string;
          target_entity: string;
          attribute_name: string;
          old_value: unknown;
          new_value: unknown;
          reason: string;
          effective_timestamp: Date;
          affected_scope: string;
          rule_version: number;
          created_at: Date;
        } & QueryResultRow
      >(
        `SELECT id,admin_id,target_entity,attribute_name,old_value,new_value,reason,
                effective_timestamp,affected_scope,rule_version,created_at
           FROM rule_audit_history WHERE target_entity LIKE 'challenge_model:%'
          ORDER BY created_at DESC LIMIT 500`,
        [],
      ),
    ]);
    const phasesByRule = new Map<string, ReturnType<typeof phaseValue>[]>();
    for (const phase of phases.rows) {
      const values = phasesByRule.get(phase.rule_version_id) ?? [];
      values.push(phaseValue(phase));
      phasesByRule.set(phase.rule_version_id, values);
    }
    return Object.freeze({
      models: Object.freeze(
        models.rows.map((row) =>
          Object.freeze({
            id: row.id,
            code: row.model_code,
            number: row.model_number,
            name: row.model_name,
            challengeType: row.challenge_type,
            status: row.model_status,
            activeRule: Object.freeze({
              ...ruleValue(row),
              phases: Object.freeze(phasesByRule.get(row.rule_id) ?? []),
            }),
            products: Object.freeze(
              products.rows
                .filter((product) => product.model_id === row.id)
                .map((product) =>
                  Object.freeze({
                    id: product.id,
                    accountSize: product.account_size,
                    basePrice: product.base_price,
                    currency: product.currency,
                    status: product.status,
                    productVersion: product.product_version,
                  }),
                ),
            ),
          }),
        ),
      ),
      auditHistory: Object.freeze(
        audits.rows.map((audit) =>
          Object.freeze({
            id: audit.id,
            adminId: audit.admin_id,
            targetEntity: audit.target_entity,
            attributeName: audit.attribute_name,
            oldValue: audit.old_value,
            newValue: audit.new_value,
            reason: audit.reason,
            effectiveAt: audit.effective_timestamp.toISOString(),
            affectedScope: audit.affected_scope,
            ruleVersion: audit.rule_version,
            createdAt: audit.created_at.toISOString(),
          }),
        ),
      ),
    });
  }

  publish(modelId: string, input: PublishChallengeRuleRequest, adminId: string, effectiveAt: Date) {
    return withTransaction(this.database.pool, async (transaction) => {
      const selected = await transaction.query<ModelRow>(
        `${MODEL_SELECT} WHERE model.id=$1 FOR UPDATE OF model,rule`,
        [modelId],
      );
      const current = selected.rows[0];
      if (current === undefined) throw new Error("CHALLENGE_MODEL_NOT_FOUND");
      if (current.model_code === "PIPZORA_ONE_STEP")
        throw commerceError("CHALLENGE_RULE_CONFIGURATION_INVALID", "ONE_STEP_RULES_FIXED");
      if (current.rule_version !== input.expectedRuleVersion)
        throw new Error("STALE_CHALLENGE_RULE_VERSION");
      const phaseResult = await transaction.query<PhaseRow>(
        `${PHASE_SELECT} WHERE rule_version_id=$1 ORDER BY phase_number FOR UPDATE`,
        [current.rule_id],
      );
      const requiredPhaseCount =
        current.challenge_type === "ONE_STEP" ? 1 : current.challenge_type === "TWO_STEP" ? 2 : 3;
      const patchByPhase = new Map(
        (input.patch.phases ?? []).map((phase) => [phase.phaseNumber, phase]),
      );
      if (
        [...patchByPhase].some(([phase]) => phase > requiredPhaseCount) ||
        patchByPhase.size !== (input.patch.phases?.length ?? 0)
      ) {
        throw new Error("CHALLENGE_PHASE_PATCH_INVALID");
      }
      const value = <T>(key: keyof typeof input.patch, fallback: T): T =>
        input.patch[key] === undefined ? fallback : (input.patch[key] as T);
      const nextId = randomUUID();
      const nextVersion = current.rule_version + 1;
      await transaction.query(
        "UPDATE challenge_model_rule_versions SET status='SUPERSEDED' WHERE id=$1 AND status='ACTIVE'",
        [current.rule_id],
      );
      await transaction.query(
        `INSERT INTO challenge_model_rule_versions
           (id,model_id,rule_version,status,effective_at,daily_loss_percent,overall_loss_percent,
            consistency_percent,duration_days,journey_minimum_trading_days,special_rule_type,
            precision_required_score,precision_average_planned_risk_percent,
            precision_max_best_day_percent,precision_max_single_day_loss_percent,
            axis_max_combined_planned_risk_percent,ea_bots_allowed,scalping_allowed,swing_allowed,
            overnight_allowed,weekend_allowed,copy_trading_allowed,maximum_open_positions,
            news_provider,news_impact,news_window_minutes,news_strike_limit,created_at)
         VALUES ($1,$2,$3,'ACTIVE',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$4)`,
        [
          nextId,
          modelId,
          nextVersion,
          effectiveAt,
          value("dailyLossPercent", current.daily_loss_percent),
          value("overallLossPercent", current.overall_loss_percent),
          value("consistencyPercent", current.consistency_percent),
          value("durationDays", current.duration_days),
          value("journeyMinimumTradingDays", current.journey_minimum_trading_days),
          current.special_rule_type,
          current.precision_required_score,
          current.precision_average_planned_risk_percent,
          current.precision_max_best_day_percent,
          current.precision_max_single_day_loss_percent,
          current.axis_max_combined_planned_risk_percent,
          value("eaBotsAllowed", current.ea_bots_allowed),
          value("scalpingAllowed", current.scalping_allowed),
          value("swingAllowed", current.swing_allowed),
          value("overnightAllowed", current.overnight_allowed),
          value("weekendAllowed", current.weekend_allowed),
          value("copyTradingAllowed", current.copy_trading_allowed),
          value("maximumOpenPositions", current.maximum_open_positions),
          current.news_provider,
          current.news_impact,
          value("newsWindowMinutes", current.news_window_minutes),
          value("newsStrikeLimit", current.news_strike_limit),
        ],
      );
      const nextPhases: ReturnType<typeof phaseValue>[] = [];
      for (const phase of phaseResult.rows) {
        const patch = patchByPhase.get(phase.phase_number);
        const currentPhase = phaseValue(phase);
        const next = {
          phaseNumber: currentPhase.phaseNumber,
          profitTargetPercent: patch?.profitTargetPercent ?? currentPhase.profitTargetPercent,
          minimumTradingDays: patch?.minimumTradingDays ?? currentPhase.minimumTradingDays,
          requiredProfitableDays:
            patch?.requiredProfitableDays ?? currentPhase.requiredProfitableDays,
          requiredGreenDays: patch?.requiredGreenDays ?? currentPhase.requiredGreenDays,
          qualifyingDayPercent:
            patch !== undefined && "qualifyingDayPercent" in patch
              ? (patch.qualifyingDayPercent ?? null)
              : currentPhase.qualifyingDayPercent,
          requiredProfitableWeeks:
            patch?.requiredProfitableWeeks ?? currentPhase.requiredProfitableWeeks,
          qualifyingWeekPercent:
            patch !== undefined && "qualifyingWeekPercent" in patch
              ? (patch.qualifyingWeekPercent ?? null)
              : currentPhase.qualifyingWeekPercent,
        };
        nextPhases.push(next);
        await transaction.query(
          `INSERT INTO challenge_model_phase_rules
             (id,rule_version_id,phase_number,profit_target_percent,minimum_trading_days,
              required_profitable_days,required_green_days,qualifying_day_percent,
              required_profitable_weeks,qualifying_week_percent)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            randomUUID(),
            nextId,
            next.phaseNumber,
            next.profitTargetPercent,
            next.minimumTradingDays,
            next.requiredProfitableDays,
            next.requiredGreenDays,
            next.qualifyingDayPercent,
            next.requiredProfitableWeeks,
            next.qualifyingWeekPercent,
          ],
        );
      }
      const oldSnapshot = { ...ruleValue(current), phases: phaseResult.rows.map(phaseValue) };
      const nextSnapshot = {
        ...oldSnapshot,
        id: nextId,
        ruleVersion: nextVersion,
        effectiveAt: effectiveAt.toISOString(),
        ...input.patch,
        phases: nextPhases,
      };
      const attributes = Object.keys(input.patch);
      for (const attribute of attributes) {
        await transaction.query(
          `INSERT INTO rule_audit_history
             (id,admin_id,target_entity,attribute_name,old_value,new_value,reason,
              effective_timestamp,affected_scope,rule_version,created_at)
           VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,'ACTIVE_AND_FUTURE',$9,$8)`,
          [
            randomUUID(),
            adminId,
            `challenge_model:${current.model_code}`,
            attribute,
            JSON.stringify(oldSnapshot[attribute as keyof typeof oldSnapshot] ?? null),
            JSON.stringify(nextSnapshot[attribute as keyof typeof nextSnapshot] ?? null),
            input.reason,
            effectiveAt,
            nextVersion,
          ],
        );
      }
      const affectedAccounts = await transaction.query<
        { trading_account_id: string } & QueryResultRow
      >(
        `SELECT DISTINCT attempt.trading_account_id
           FROM challenges challenge
           JOIN challenge_phases phase
             ON phase.challenge_id=challenge.id AND phase.status='ACTIVE'
           JOIN challenge_phase_attempts attempt
             ON attempt.challenge_phase_id=phase.id AND attempt.status='ACTIVE'
           JOIN trading_accounts account
             ON account.id=attempt.trading_account_id
            AND account.purpose='CHALLENGE' AND account.status='ACTIVE'
          WHERE challenge.challenge_model_id=$1 AND challenge.status='ACTIVE'
          ORDER BY attempt.trading_account_id`,
        [modelId],
      );
      for (const account of affectedAccounts.rows) {
        const eventId = randomUUID();
        await transaction.query(
          `INSERT INTO outbox_messages
             (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,
              published_at,attempt_count,last_error_code,locked_by,locked_at)
           VALUES ($1,'ChallengeRuleReevaluationRequested','TradingAccount',$2,$3::jsonb,
                   $4,$4,NULL,0,NULL,NULL,NULL)`,
          [
            eventId,
            account.trading_account_id,
            JSON.stringify({
              eventId,
              tradingAccountId: account.trading_account_id,
              challengeModelId: modelId,
              ruleVersionId: nextId,
              ruleVersion: nextVersion,
              dailyLossPercent: nextSnapshot.dailyLossPercent,
              overallLossPercent: nextSnapshot.overallLossPercent,
              effectiveAt: effectiveAt.toISOString(),
            }),
            effectiveAt,
          ],
        );
      }
      return Object.freeze({
        modelId,
        modelCode: current.model_code,
        activeRule: Object.freeze(nextSnapshot),
      });
    });
  }
}
