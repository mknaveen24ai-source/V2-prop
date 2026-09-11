import { decimalFromString } from "@propfirm/shared/decimal";
import type { EngineHydrationSnapshot, HydratedTradingAccount } from "./engine-hot-state.js";

export type EngineReconciliationIssueCode =
  | "ACCOUNT_SNAPSHOT_INCONSISTENT"
  | "BREACH_RECOVERY_REQUIRED"
  | "DAILY_RISK_STATE_MISSING"
  | "DRAWDOWN_STATE_MISSING"
  | "POSITION_STATE_INVALID"
  | "POSITION_REQUIRED_MARGIN_MISSING"
  | "RISK_RULE_VERSION_MISMATCH";

export interface EngineReconciliationIssue {
  readonly code: EngineReconciliationIssueCode;
  readonly tradingAccountId: string;
  readonly entityId?: string;
}

function reconcileAccount(account: HydratedTradingAccount): EngineReconciliationIssue[] {
  const issues: EngineReconciliationIssue[] = [];
  const expectedEquity = decimalFromString(account.balance).plus(
    decimalFromString(account.floatingPnlSnapshot),
  );
  if (!expectedEquity.equals(decimalFromString(account.equitySnapshot))) {
    issues.push({
      code: "ACCOUNT_SNAPSHOT_INCONSISTENT",
      tradingAccountId: account.id,
    });
  }
  if (account.dailyRiskState === null) {
    issues.push({ code: "DAILY_RISK_STATE_MISSING", tradingAccountId: account.id });
  } else if (account.dailyRiskState.ruleSnapshotVersion !== account.ruleSnapshotVersion) {
    issues.push({ code: "RISK_RULE_VERSION_MISMATCH", tradingAccountId: account.id });
  }
  if (account.drawdownState === null) {
    issues.push({ code: "DRAWDOWN_STATE_MISSING", tradingAccountId: account.id });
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
): readonly EngineReconciliationIssue[] {
  return Object.freeze(snapshot.accounts.flatMap(reconcileAccount));
}
