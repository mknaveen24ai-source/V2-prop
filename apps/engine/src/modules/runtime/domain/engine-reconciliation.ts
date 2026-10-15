import { decimalFromString } from "@propfirm/shared/decimal";
import type { EngineHydrationSnapshot, HydratedTradingAccount } from "./engine-hot-state.js";

export type EngineReconciliationIssueCode =
  | "ACCOUNT_SNAPSHOT_INCONSISTENT"
  | "BREACH_RECOVERY_REQUIRED"
  | "DAILY_RISK_STATE_MISSING"
  | "DAILY_RISK_RECOVERY_REQUIRED"
  | "DAILY_RISK_HISTORY_UNPROVEN"
  | "DRAWDOWN_STATE_MISSING"
  | "FUNDED_STATIC_STATE_INVALID"
  | "FUNDED_ORIGINAL_PRINCIPAL_UNPROVEN"
  | "FUNDED_STATIC_BREACH_RECONCILIATION_REQUIRED"
  | "POSITION_STATE_INVALID"
  | "POSITION_REQUIRED_MARGIN_MISSING"
  | "RISK_RULE_VERSION_MISMATCH";

export interface EngineReconciliationIssue {
  readonly code: EngineReconciliationIssueCode;
  readonly tradingAccountId: string;
  readonly entityId?: string;
  readonly requiredTradingDay?: string;
  readonly latestTradingDay?: string | null;
  readonly reason?: string;
  readonly missingTradingDay?: string;
}

/** Both provenance and continuous history are mandatory; freshness alone is insufficient. */
export function reconcileDailyRiskTradingDay(
  account: HydratedTradingAccount,
  requiredTradingDay: string,
): EngineReconciliationIssue | null {
  if (account.status !== "ACTIVE") {
    return null;
  }
  const latestTradingDay = account.dailyRiskState?.brokerTradingDay ?? null;
  // Competition keeps its own risk-calendar/reference rules, but shares the
  // physical balance/exposure fence. It cannot bypass unresolved day authority.
  if (latestTradingDay === requiredTradingDay || account.purpose !== "CHALLENGE") {
    const authority = account.dailyRiskAuthority;
    if (
      authority?.status === "OPEN" &&
      authority.effectiveDay === requiredTradingDay &&
      authority.startingDay !== null &&
      authority.historyIssue === null
    )
      return null;
    return Object.freeze({
      code: "DAILY_RISK_HISTORY_UNPROVEN",
      tradingAccountId: account.id,
      requiredTradingDay,
      latestTradingDay,
      reason:
        typeof authority?.historyIssue?.["reason"] === "string"
          ? authority.historyIssue["reason"]
          : "ACCOUNT_DAY_AUTHORITY_UNPROVEN",
      ...(typeof authority?.historyIssue?.["day"] === "string"
        ? { missingTradingDay: authority.historyIssue["day"] }
        : {}),
    });
  }
  return Object.freeze({
    code: latestTradingDay === null ? "DAILY_RISK_STATE_MISSING" : "DAILY_RISK_RECOVERY_REQUIRED",
    tradingAccountId: account.id,
    requiredTradingDay,
    latestTradingDay,
  });
}

function reconcileAccount(
  account: HydratedTradingAccount,
  requiredTradingDay?: string,
): EngineReconciliationIssue[] {
  const issues: EngineReconciliationIssue[] = [];
  if (
    account.purpose === "FUNDED" &&
    account.fundedOriginalStartingBalance !== undefined &&
    (account.fundedOriginalStartingBalance === null ||
      !decimalFromString(account.fundedOriginalStartingBalance).equals(account.startingBalance))
  ) {
    issues.push({ code: "FUNDED_ORIGINAL_PRINCIPAL_UNPROVEN", tradingAccountId: account.id });
  }
  const expectedEquity = decimalFromString(account.balance).plus(
    decimalFromString(account.floatingPnlSnapshot),
  );
  if (!expectedEquity.equals(decimalFromString(account.equitySnapshot))) {
    issues.push({
      code: "ACCOUNT_SNAPSHOT_INCONSISTENT",
      tradingAccountId: account.id,
    });
  }
  if (account.purpose !== "FUNDED" && account.dailyRiskState === null) {
    issues.push({ code: "DAILY_RISK_STATE_MISSING", tradingAccountId: account.id });
  } else if (
    account.purpose !== "FUNDED" &&
    account.dailyRiskState !== null &&
    account.dailyRiskState.ruleSnapshotVersion !== account.ruleSnapshotVersion
  ) {
    issues.push({ code: "RISK_RULE_VERSION_MISMATCH", tradingAccountId: account.id });
  }
  if (
    requiredTradingDay !== undefined &&
    (account.dailyRiskState !== null || account.purpose === "FUNDED")
  ) {
    const dailyIssue = reconcileDailyRiskTradingDay(account, requiredTradingDay);
    if (dailyIssue !== null) issues.push(dailyIssue);
  }
  if (account.drawdownState === null) {
    issues.push({ code: "DRAWDOWN_STATE_MISSING", tradingAccountId: account.id });
  } else if (
    account.purpose === "FUNDED" &&
    (account.drawdownState.drawdownType !== "STATIC" ||
      account.drawdownState.referenceBalance === null ||
      !decimalFromString(account.drawdownState.referenceBalance).equals(account.startingBalance) ||
      !decimalFromString(account.drawdownState.rulePercent).equals("2") ||
      !decimalFromString(account.drawdownState.currentFloor).equals(
        decimalFromString(account.startingBalance).times("0.98"),
      ))
  ) {
    issues.push({ code: "FUNDED_STATIC_STATE_INVALID", tradingAccountId: account.id });
  }
  if (
    account.purpose === "FUNDED" &&
    account.status === "ACTIVE" &&
    (decimalFromString(account.balance).lessThanOrEqualTo(
      decimalFromString(account.startingBalance).times("0.98"),
    ) ||
      decimalFromString(account.equitySnapshot).lessThanOrEqualTo(
        decimalFromString(account.startingBalance).times("0.98"),
      ))
  ) {
    issues.push({
      code: "FUNDED_STATIC_BREACH_RECONCILIATION_REQUIRED",
      tradingAccountId: account.id,
    });
  }
  if (account.status === "BREACH_PROCESSING") {
    issues.push({ code: "BREACH_RECOVERY_REQUIRED", tradingAccountId: account.id });
  }
  for (const position of account.positions) {
    if (!decimalFromString(position.openVolume).greaterThan(0)) {
      issues.push({
        code: "POSITION_STATE_INVALID",
        tradingAccountId: account.id,
        entityId: position.id,
      });
    }
    if (
      position.requiredMargin === null ||
      !decimalFromString(position.requiredMargin).greaterThan(0)
    ) {
      issues.push({
        code: "POSITION_REQUIRED_MARGIN_MISSING",
        tradingAccountId: account.id,
        entityId: position.id,
      });
    }
  }
  return issues;
}

export function reconcileHydratedState(
  snapshot: EngineHydrationSnapshot,
  requiredTradingDay?: string,
): readonly EngineReconciliationIssue[] {
  return Object.freeze(
    snapshot.accounts.flatMap((account) => reconcileAccount(account, requiredTradingDay)),
  );
}
