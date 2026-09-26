import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";

import {
  qualificationReasons,
  type ChallengeQualificationInput,
} from "./challenge-qualification.js";

export interface ChallengeCompletionPolicyInput {
  readonly challengeStatus: string;
  readonly phaseStatus: string;
  readonly attemptStatus: string;
  readonly tradingAccountStatus: string;
  readonly startingBalance: string;
  readonly profitTargetPct: string;
  readonly totalNetProfit: string;
  readonly consistencyPct: string | null;
  readonly qualification?: Omit<
    ChallengeQualificationInput,
    "reachedProfitTarget" | "consistencyPct"
  >;
  readonly terminalBreachExists: boolean;
  readonly deadlineAt: Date | null;
  readonly qualifyingExecutionAt: Date | null;
  readonly simultaneousNewTerminalBreachAt?: Date;
}

export interface ChallengeProfitRealization {
  readonly netRealizedPnl: string;
  readonly executedAt: Date;
}

export type ChallengeCompletionPolicyResult =
  | { readonly type: "ELIGIBLE"; readonly requiredProfit: string }
  | {
      readonly type: "NOT_ELIGIBLE";
      readonly requiredProfit: string;
      readonly reasons: readonly string[];
    }
  | {
      readonly type: "UNRESOLVED_DEADLINE_TIE" | "UNRESOLVED_TERMINAL_BREACH_TIE";
      readonly requiredProfit: string;
    };

export function completionRequiredProfit(startingBalance: string, profitTargetPct: string): string {
  return decimalToString(
    decimalFromString(startingBalance).times(decimalFromString(profitTargetPct)).dividedBy(100),
  );
}

export function qualifyingExecutionAt(
  realizations: readonly ChallengeProfitRealization[],
  requiredProfit: string,
): Date | null {
  const required = decimalFromString(requiredProfit);
  let running = decimalFromString("0");
  let qualifyingAt: Date | null = null;
  for (const realization of realizations) {
    const before = running;
    running = running.plus(decimalFromString(realization.netRealizedPnl));
    if (before.lessThan(required) && running.greaterThanOrEqualTo(required)) {
      qualifyingAt = realization.executedAt;
    } else if (running.lessThan(required)) {
      qualifyingAt = null;
    }
  }
  return qualifyingAt;
}

export function evaluateChallengeCompletion(
  input: ChallengeCompletionPolicyInput,
): ChallengeCompletionPolicyResult {
  const requiredProfit = completionRequiredProfit(input.startingBalance, input.profitTargetPct);
  const reached = decimalFromString(input.totalNetProfit).greaterThanOrEqualTo(
    decimalFromString(requiredProfit),
  );

  if (reached && input.qualifyingExecutionAt !== null) {
    const qualifyingTime = input.qualifyingExecutionAt.getTime();
    const deadlineTime = input.deadlineAt?.getTime();
    if (deadlineTime !== undefined && qualifyingTime === deadlineTime) {
      return { type: "UNRESOLVED_DEADLINE_TIE", requiredProfit };
    }
    if (
      input.simultaneousNewTerminalBreachAt !== undefined &&
      input.simultaneousNewTerminalBreachAt.getTime() === qualifyingTime
    ) {
      return { type: "UNRESOLVED_TERMINAL_BREACH_TIE", requiredProfit };
    }
  }

  const reasons: string[] = [];
  if (input.challengeStatus !== "ACTIVE") reasons.push("CHALLENGE_NOT_ACTIVE");
  if (input.phaseStatus !== "ACTIVE") reasons.push("PHASE_NOT_ACTIVE");
  if (input.attemptStatus !== "ACTIVE") reasons.push("ATTEMPT_NOT_ACTIVE");
  if (input.tradingAccountStatus !== "ACTIVE") reasons.push("ACCOUNT_NOT_ACTIVE");
  if (!reached) reasons.push("PROFIT_TARGET_NOT_REACHED");
  if (reached && input.qualifyingExecutionAt === null) {
    reasons.push("QUALIFYING_EXECUTION_MISSING");
  }
  if (input.qualification !== undefined) {
    reasons.push(
      ...qualificationReasons({
        ...input.qualification,
        reachedProfitTarget: reached,
        consistencyPct: input.consistencyPct,
      }),
    );
  }
  if (input.terminalBreachExists) reasons.push("TERMINAL_BREACH_EXISTS");
  if (
    reached &&
    input.qualifyingExecutionAt !== null &&
    input.deadlineAt !== null &&
    input.qualifyingExecutionAt.getTime() > input.deadlineAt.getTime()
  ) {
    reasons.push("QUALIFIED_AFTER_DEADLINE");
  }

  return reasons.length === 0
    ? { type: "ELIGIBLE", requiredProfit }
    : { type: "NOT_ELIGIBLE", requiredProfit, reasons };
}
