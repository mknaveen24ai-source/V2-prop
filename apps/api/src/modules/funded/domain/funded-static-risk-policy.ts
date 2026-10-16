import { isDeepStrictEqual } from "node:util";
import type { JsonObject } from "@propfirm/contracts/api";
import { decimalFromString, type DecimalValue } from "@propfirm/shared/decimal";
import { fundedError, type FundedMode } from "./funded-domain.js";
import {
  UNIVERSAL_TRADER_SPLITS,
  universalMinimumGrossPayout,
} from "../../payouts/domain/payout-policy.js";

const DECIMAL_SCALE = 8;
const ROUND_HALF_UP = 4;
const STATIC_DRAWDOWN_PCT = decimalFromString("2");
const ONE_HUNDRED = decimalFromString("100");

function normalized(value: DecimalValue): string {
  return value.toDecimalPlaces(DECIMAL_SCALE, ROUND_HALF_UP).toFixed(DECIMAL_SCALE);
}

function positiveAmount(value: string, field: string): DecimalValue {
  const amount = decimalFromString(value);
  if (!amount.isPositive()) {
    throw fundedError("FUNDED_AMOUNT_INVALID", `${field} must be positive`);
  }
  return amount;
}

export const FUNDED_STATIC_DRAWDOWN_PCT = "2.00000000";

export function normalizeFundedDecimal(value: string): string {
  return normalized(decimalFromString(value));
}

export function fundedStaticFloor(referenceBaseline: string): string {
  return normalized(
    positiveAmount(referenceBaseline, "Reference baseline")
      .times(ONE_HUNDRED.minus(STATIC_DRAWDOWN_PCT))
      .dividedBy(ONE_HUNDRED),
  );
}

export interface FundedStaticRiskEvaluation {
  readonly breached: boolean;
  readonly referenceBaseline: string;
  readonly staticFloor: string;
  readonly liveEquity: string;
}

export function evaluateFundedStaticRisk(
  referenceBaseline: string,
  liveEquity: string,
): FundedStaticRiskEvaluation {
  const baseline = normalizeFundedDecimal(referenceBaseline);
  const equity = normalizeFundedDecimal(liveEquity);
  const floor = fundedStaticFloor(baseline);
  return Object.freeze({
    breached: decimalFromString(equity).lessThanOrEqualTo(decimalFromString(floor)),
    referenceBaseline: baseline,
    staticFloor: floor,
    liveEquity: equity,
  });
}

export interface FundedRuleSnapshotFacts {
  readonly mode: FundedMode;
  readonly referenceBaseline: string;
  readonly currentScaleLevel?: number;
  readonly originalFundedSize?: string;
}

export function buildFundedRuleSnapshot(facts: FundedRuleSnapshotFacts): JsonObject {
  const referenceBaseline = normalizeFundedDecimal(facts.referenceBaseline);
  const common: JsonObject = {
    schemaVersion: 1,
    fundedMode: facts.mode,
    newsOperationalPolicy: {
      policyId: "NEWS-RULES-001",
      provider: "FOREX_FACTORY",
      impact: "HIGH",
      scope: "ALL_FUNDED_INSTRUMENTS",
      windowMinutes: 3,
      interval: "HALF_OPEN",
      pendingEntries: "CANCEL",
      openPositions: "CLOSE_AT_EXECUTABLE_PRICES",
      entryLockedUntilReconciled: true,
      calendarMaximumAgeMinutes: 30,
      strikes: false,
    },
    staticDrawdownPct: FUNDED_STATIC_DRAWDOWN_PCT,
    staticDrawdownReference: "ORIGINAL_FUNDED_STARTING_BALANCE",
    staticDrawdownFloor: fundedStaticFloor(referenceBaseline),
  };

  if (facts.mode === "NON_SCALING" || facts.mode === "UNIVERSAL") {
    return Object.freeze({
      ...common,
      ...(facts.mode === "UNIVERSAL"
        ? {
            payoutSchedule: "ROLLING_7_DAY",
            payoutSplitSequence: Object.freeze([...UNIVERSAL_TRADER_SPLITS]),
            minimumPayoutPercent: "2.00000000",
            minimumPayout: universalMinimumGrossPayout(
              facts.originalFundedSize ?? referenceBaseline,
            ),
            inactivityDays: 30,
            eaBotsAllowed: false,
            overnightAllowed: true,
            weekendAllowed: true,
            dailyLossRule: null,
            trailingLossRule: null,
            profitTarget: null,
            maximumDurationDays: null,
            consistencyRule: null,
            paidResetAllowed: false,
            minimumTradingDays: 0,
          }
        : {
            profitSplitTraderPct: "100.00000000",
            profitSplitFirmPct: "0.00000000",
            minimumPayout: "50.00000000",
          }),
    });
  }

  const currentScaleLevel = facts.currentScaleLevel ?? 0;
  if (!Number.isInteger(currentScaleLevel) || currentScaleLevel < 0 || currentScaleLevel > 5) {
    throw fundedError("SCALING_LEVEL_INVALID", "Scaling rule snapshot level must be 0 through 5");
  }
  const split =
    currentScaleLevel === 5 ? ["90.00000000", "10.00000000"] : ["50.00000000", "50.00000000"];
  return Object.freeze({
    ...common,
    currentScaleLevel,
    targetProfitPct: "2.00000000",
    profitSplitTraderPct: split[0] ?? "50.00000000",
    profitSplitFirmPct: split[1] ?? "50.00000000",
    maxApprovedDoublings: 5,
  });
}

function requiredString(snapshot: JsonObject, field: string): string {
  const value = snapshot[field];
  if (typeof value !== "string") {
    throw fundedError("FUNDED_RULE_SNAPSHOT_INVALID", `Funded rule snapshot ${field} is required`);
  }
  return value;
}

export function assertFundedRuleSnapshot(
  snapshot: JsonObject,
  expectedMode: FundedMode,
  expectedReferenceBaseline: string,
): void {
  if (snapshot["schemaVersion"] !== 1 || snapshot["fundedMode"] !== expectedMode) {
    throw fundedError("FUNDED_RULE_SNAPSHOT_INVALID", "Funded rule snapshot identity is invalid");
  }
  if (requiredString(snapshot, "staticDrawdownPct") !== FUNDED_STATIC_DRAWDOWN_PCT) {
    throw fundedError("FUNDED_RULE_SNAPSHOT_INVALID", "Funded static drawdown percent is invalid");
  }
  if (
    normalizeFundedDecimal(requiredString(snapshot, "staticDrawdownFloor")) !==
    fundedStaticFloor(expectedReferenceBaseline)
  ) {
    throw fundedError("FUNDED_RULE_SNAPSHOT_INVALID", "Funded static drawdown floor is invalid");
  }
  // Historical purchased snapshots remain immutable evidence. Only the legacy
  // scaling reference label is accepted here; live risk uses original principal.
  const reference = snapshot["staticDrawdownReference"];
  if (
    reference !== "ORIGINAL_FUNDED_STARTING_BALANCE" &&
    !(expectedMode === "SCALING" && reference === "CURRENT_APPROVED_SCALING_BASELINE")
  ) {
    throw fundedError("FUNDED_RULE_SNAPSHOT_INVALID", "Funded drawdown reference is invalid");
  }

  const expected = buildFundedRuleSnapshot({
    mode: expectedMode,
    referenceBaseline: expectedReferenceBaseline,
    ...(expectedMode === "SCALING" ? { currentScaleLevel: 0 } : {}),
  });
  for (const field of Object.keys(expected)) {
    if (
      field === "staticDrawdownReference" ||
      (field === "newsOperationalPolicy" && snapshot[field] === undefined)
    )
      continue;
    // JSONB preserves values and array order, but canonicalizes object key order.
    // Compare complete structure so changed, missing or extra policy keys still fail.
    if (!isDeepStrictEqual(snapshot[field], expected[field])) {
      throw fundedError("FUNDED_RULE_SNAPSHOT_INVALID", `Funded rule snapshot ${field} is invalid`);
    }
  }
}
