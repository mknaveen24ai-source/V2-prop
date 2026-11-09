import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
} from "./test-utils/index.js";
import type { IsolatedTestDatabase } from "./test-utils/index.js";

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));

// Money is NUMERIC(24,8). Every other numeric column is a reviewed exception: rates and
// percentages, crypto asset quantities, and ranking scores. A new one must be added here.
const NUMERIC_EXCEPTIONS: Readonly<Record<string, string>> = {
  "affiliate_commission_events.default_rate": "12,8",
  "affiliate_commission_events.effective_rate": "12,8",
  "affiliate_commission_events.override_rate": "12,8",
  "affiliate_commission_overrides.rate_pct": "12,8",
  "affiliate_commissions.applied_rate": "12,8",
  "affiliate_commissions.override_rate_snapshot": "12,8",
  "affiliate_commissions.tier_rate": "12,8",
  "affiliate_profiles.commission_override_pct": "12,8",
  "billing_obligations.override_rate": "12,8",
  "challenge_inventory_windows.low_stock_threshold_percent": "5,2",
  "challenge_model_phase_rules.profit_target_percent": "12,8",
  "challenge_model_phase_rules.qualifying_day_percent": "12,8",
  "challenge_model_phase_rules.qualifying_week_percent": "12,8",
  "challenge_model_rule_versions.axis_max_combined_planned_risk_percent": "12,8",
  "challenge_model_rule_versions.consistency_percent": "12,8",
  "challenge_model_rule_versions.daily_loss_percent": "12,8",
  "challenge_model_rule_versions.overall_loss_percent": "12,8",
  "challenge_model_rule_versions.precision_average_planned_risk_percent": "12,8",
  "challenge_model_rule_versions.precision_max_best_day_percent": "12,8",
  "challenge_model_rule_versions.precision_max_single_day_loss_percent": "12,8",
  "challenge_phases.profit_target_pct": "12,8",
  "challenge_profit_aggregates.consistency_pct": "12,8",
  "challenge_scalping_aggregates.scalping_pct": "12,8",
  "challenge_trading_ideas.planned_risk_percent": "12,8",
  "competition_entries.maximum_drawdown_percent": "12,8",
  "competition_rank_projections.maximum_drawdown_percent": "12,8",
  "competition_rank_projections.profit_percent": "24,12",
  "competition_rank_projections.score": "38,12",
  "drawdown_states.rule_percent": "12,8",
  "evaluation_qualifications.consistency_limit_pct": "12,8",
  "evaluation_qualifications.daily_loss_pct": "12,8",
  "evaluation_qualifications.max_loss_pct": "12,8",
  "evaluation_qualifications.profit_target_pct": "12,8",
  "payment_mismatch_reviews.expected_asset_quantity": "38,18",
  "payment_mismatch_reviews.received_asset_quantity": "38,18",
  "payment_provider_invoices.crypto_amount": "38,18",
  "payment_provider_invoices.outcome_amount": "38,18",
  "payment_provider_invoices.received_amount": "38,18",
  "payment_provider_invoices.required_crypto_amount_first_seen": "38,18",
  "payment_provider_invoices.required_crypto_amount_latest": "38,18",
  "payments.expected_asset_quantity": "38,18",
  "payments.received_asset_quantity": "38,18",
  "payout_requests.split_firm_pct": "12,8",
  "payout_requests.split_trader_pct": "12,8",
  "payout_settlement_evidence.trader_split_pct": "12,8",
  "scaling_cycles.target_profit_pct": "12,8",
  "weekly_affiliate_commissions.rate": "12,8",
};

describe("[Rule 8] schema-wide money and time column types", () => {
  let testDatabase: IsolatedTestDatabase;

  beforeAll(async () => {
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
  }, 30_000);

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  });

  it("uses timestamptz for every timestamp, no floats, and NUMERIC(24,8) outside reviewed exceptions", async () => {
    const { rows } = await testDatabase.client.query<{
      key: string;
      data_type: string;
      precision_scale: string | null;
    }>(
      `SELECT table_name || '.' || column_name AS key, data_type,
              numeric_precision || ',' || numeric_scale AS precision_scale
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND data_type IN ('numeric', 'real', 'double precision', 'money',
                            'timestamp without time zone', 'time without time zone',
                            'time with time zone')
        ORDER BY key`,
      [],
    );
    const forbidden = rows.filter((row) => row.data_type !== "numeric").map((row) => row.key);
    const numeric = Object.fromEntries(
      rows
        .filter((row) => row.data_type === "numeric" && row.precision_scale !== "24,8")
        .map((row) => [row.key, row.precision_scale ?? "unconstrained"]),
    );

    expect(forbidden).toEqual([]);
    expect(numeric).toEqual(NUMERIC_EXCEPTIONS);
    expect(rows.filter((row) => row.precision_scale === "24,8").length).toBeGreaterThan(100);
  });
});
