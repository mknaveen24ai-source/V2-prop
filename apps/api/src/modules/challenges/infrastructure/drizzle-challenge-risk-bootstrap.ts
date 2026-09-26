import { randomUUID } from "node:crypto";
import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";
import { challengeError } from "../domain/index.js";
import type {
  ChallengeActivationTransaction,
  ChallengeRiskBootstrapInput,
  ChallengeRiskBootstrapPort,
} from "../application/index.js";
import { databaseTransactionForChallengeActivation } from "./drizzle-challenge-lifecycle.persistence.js";

const ONE_HUNDRED = decimalFromString("100");

function snapshotPercent(
  input: ChallengeRiskBootstrapInput,
  field: string,
  legacyField?: string,
): string {
  const value =
    input.ruleSnapshot[field] ??
    (legacyField === undefined ? undefined : input.ruleSnapshot[legacyField]);
  if (typeof value !== "string") {
    throw challengeError("STATE_CONFLICT", `Challenge rule snapshot ${field} is required`);
  }
  const percent = decimalFromString(value);
  if (!percent.isPositive() || percent.greaterThan(ONE_HUNDRED)) {
    throw challengeError("STATE_CONFLICT", `Challenge rule snapshot ${field} is invalid`);
  }
  return value;
}

function floorFrom(reference: string, percent: string): string {
  return decimalToString(
    decimalFromString(reference)
      .times(ONE_HUNDRED.minus(decimalFromString(percent)))
      .dividedBy(ONE_HUNDRED),
  );
}

/** Persists the complete initial risk state through Day 14's transaction capability. */
export class DrizzleChallengeRiskBootstrap implements ChallengeRiskBootstrapPort {
  async bootstrap(
    context: ChallengeActivationTransaction,
    input: ChallengeRiskBootstrapInput,
  ): Promise<void> {
    const transaction = databaseTransactionForChallengeActivation(context);
    const dailyLossPercent = snapshotPercent(input, "dailyLossPercent");
    const maxDrawdownPercent = snapshotPercent(input, "overallLossPercent", "maxDrawdownPercent");
    const dailyFloor = floorFrom(input.accountSize, dailyLossPercent);
    const trailingFloor = floorFrom(input.accountSize, maxDrawdownPercent);

    await transaction.query(
      `INSERT INTO daily_risk_states
         (id, trading_account_id, broker_trading_day, reference_balance, reference_equity,
          daily_reference, daily_floor, reference_source, captured_at, rule_snapshot_version)
       VALUES ($1, $2, $3, $4, $4, $4, $5, 'STARTING_BALANCE', $6, $7)`,
      [
        randomUUID(),
        input.tradingAccountId,
        input.brokerTradingDay,
        input.accountSize,
        dailyFloor,
        input.activatedAt,
        input.ruleSnapshotVersion,
      ],
    );
    await transaction.query(
      `INSERT INTO drawdown_states
         (trading_account_id, drawdown_type, highest_balance, reference_balance,
          current_floor, rule_percent, updated_at, version)
       VALUES ($1, 'TRAILING_BALANCE', $2, NULL, $3, $4, $5, 0)`,
      [
        input.tradingAccountId,
        input.accountSize,
        trailingFloor,
        maxDrawdownPercent,
        input.activatedAt,
      ],
    );
  }
}
