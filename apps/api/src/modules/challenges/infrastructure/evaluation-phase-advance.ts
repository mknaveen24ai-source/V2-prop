import { randomUUID } from "node:crypto";
import type { JsonObject, JsonValue } from "@propfirm/contracts/api";
import {
  readDatabaseRiskNow,
  recordEvaluationPhaseAdvanced,
  releaseEvaluationQualificationHold,
  type DatabaseTransaction,
  type LockedAccountLifecycle,
} from "@propfirm/database";
import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";
import { challengeError, formatPublicAccountId } from "../domain/index.js";
import type {
  LifecycleRow,
  activatePendingAttempt,
  appendOutbox,
  insertPendingAttemptState,
} from "./drizzle-challenge-lifecycle.persistence.js";

/**
 * PV-ROLLING-MODEL-002 Phase 6 (T10): Two-Step phase handoff. Called by `applyApproval` only for a
 * lifecycle-mapped challenge whose approved phase is below the type's phase count. The caller holds
 * the lifecycle authority, the account, challenge, phase and attempt rows, and has already marked
 * the approved attempt and phase PASSED. The lifecycle row, its subscription, `paid_through` and
 * the inactivity deadline are not touched: the new account is mapped at the next ordinal.
 */

export interface PhaseAdvanceHelpers {
  readonly insertPendingAttemptState: typeof insertPendingAttemptState;
  readonly activatePendingAttempt: typeof activatePendingAttempt;
  readonly appendOutbox: typeof appendOutbox;
}

export interface PhaseAdvanceInput {
  readonly reviewedAt: Date;
  readonly adminId: string;
  readonly helpers: PhaseAdvanceHelpers;
}

export interface PhaseAdvanceResult {
  readonly nextPhaseNumber: number;
  readonly phaseId: string;
  readonly attemptId: string;
  readonly tradingAccountId: string;
  readonly publicAccountId: string;
}

const ONE_HUNDRED = decimalFromString("100");

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function phaseTarget(snapshot: JsonObject, phaseNumber: number): string {
  const phases: JsonValue | undefined = snapshot["phases"];
  const entries: readonly JsonValue[] = Array.isArray(phases) ? (phases as JsonValue[]) : [];
  const rule = entries.find((phase) => isObject(phase) && phase["phaseNumber"] === phaseNumber);
  const target = isObject(rule) ? rule["profitTargetPercent"] : undefined;
  if (typeof target !== "string")
    throw challengeError("STATE_CONFLICT", "Canonical phase rule is incomplete");
  return target;
}

function snapshotPercent(snapshot: JsonObject, field: string): string {
  const value = snapshot[field];
  if (typeof value !== "string")
    throw challengeError("STATE_CONFLICT", `Challenge rule snapshot ${field} is required`);
  const percent = decimalFromString(value);
  if (!percent.isPositive() || percent.greaterThan(ONE_HUNDRED))
    throw challengeError("STATE_CONFLICT", `Challenge rule snapshot ${field} is invalid`);
  return value;
}

function floorFrom(principal: string, percent: string): string {
  return decimalToString(
    decimalFromString(principal)
      .times(ONE_HUNDRED.minus(decimalFromString(percent)))
      .dividedBy(ONE_HUNDRED),
  );
}

export async function advanceEvaluationPhase(
  transaction: DatabaseTransaction,
  row: LifecycleRow,
  lifecycle: LockedAccountLifecycle,
  input: PhaseAdvanceInput,
): Promise<PhaseAdvanceResult> {
  // 1. Preconditions: lifecycle OPEN, qualification RECONCILED (asserted by the caller) and its
  //    hold still ACTIVE. Phase 1 approval can never create Funded or approve phase 2.
  if (lifecycle.state !== "OPEN")
    throw challengeError("STATE_CONFLICT", "The evaluation lifecycle is not open");
  const qualification = (
    await transaction.query<{ id: string } & Record<string, unknown>>(
      `SELECT q.id FROM evaluation_qualifications q
         JOIN account_lifecycle_holds h
           ON h.lifecycle_id = q.lifecycle_id AND h.reason = 'EVALUATION_QUALIFICATION'
          AND h.source_operation_key = q.id::text AND h.status = 'ACTIVE'
        WHERE q.challenge_phase_attempt_id = $1 AND q.lifecycle_id = $2`,
      [row.attempt_id, lifecycle.id],
    )
  ).rows[0];
  if (qualification === undefined)
    throw challengeError("STATE_CONFLICT", "The qualification hold is not active");
  const nextPhaseNumber = row.phase_number + 1;
  const target = phaseTarget(row.rule_snapshot, nextPhaseNumber);
  const percentDaily = snapshotPercent(row.rule_snapshot, "dailyLossPercent");
  const percentMax = snapshotPercent(row.rule_snapshot, "overallLossPercent");

  // 2. The challenge returns to ACTIVE on the next phase (attempt and phase are already PASSED).
  const challenge = await transaction.query<{ user_id: string } & Record<string, unknown>>(
    `UPDATE challenges
        SET status = 'ACTIVE', current_phase_number = $2, version = version + 1
      WHERE id = $1 AND status IN ('PENDING_ADMIN_REVIEW', 'HELD') AND version = $3
      RETURNING user_id`,
    [row.challenge_id, nextPhaseNumber, row.challenge_version.toString()],
  );
  const owner = challenge.rows[0];
  if (owner === undefined)
    throw challengeError("RESOURCE_VERSION_CONFLICT", "Challenge phase advance state changed");

  // 3. Phase 2: a new account at the original principal with genuine provisioning evidence.
  //    Nothing from phase 1 profit or peak transfers.
  const now = await readDatabaseRiskNow(transaction);
  const base = BigInt(row.base_public_number);
  const phaseId = randomUUID();
  const attemptId = randomUUID();
  const tradingAccountId = randomUUID();
  const publicAccountId = formatPublicAccountId(row.challenge_type, nextPhaseNumber, base, 1);
  await input.helpers.insertPendingAttemptState(transaction, {
    userId: owner.user_id,
    challengeId: row.challenge_id,
    phaseId,
    attemptId,
    tradingAccountId,
    phaseNumber: nextPhaseNumber,
    attemptNumber: 1,
    accountSize: row.original_account_size,
    profitTargetPct: target,
    ruleSnapshot: row.rule_snapshot,
    ruleSnapshotVersion: row.rule_snapshot_version,
    basePublicNumber: base,
    publicAccountId,
    createdAt: now.date,
    startedAt: null,
    deadlineAt: null,
  });
  const brokerTradingDay = now.text.slice(0, 10);
  await transaction.query(
    `INSERT INTO daily_risk_states
       (id, trading_account_id, broker_trading_day, reference_balance, reference_equity,
        daily_reference, daily_floor, reference_source, captured_at, rule_snapshot_version)
     VALUES ($1, $2, $3, $4, $4, $4, $5, 'STARTING_BALANCE', $6, $7)`,
    [
      randomUUID(),
      tradingAccountId,
      brokerTradingDay,
      row.original_account_size,
      floorFrom(row.original_account_size, percentDaily),
      now.date,
      row.rule_snapshot_version,
    ],
  );
  await transaction.query(
    `INSERT INTO drawdown_states
       (trading_account_id, drawdown_type, highest_balance, reference_balance,
        current_floor, rule_percent, updated_at, version)
     VALUES ($1, 'TRAILING_BALANCE', $2, NULL, $3, $4, $5, 0)`,
    [
      tradingAccountId,
      row.original_account_size,
      floorFrom(row.original_account_size, percentMax),
      percentMax,
      now.date,
    ],
  );
  await input.helpers.activatePendingAttempt(transaction, {
    phaseId,
    attemptId,
    tradingAccountId,
    activatedAt: now.date,
  });

  // 4. Map the account at the next ordinal. The previous account becomes SUPERSEDED through the
  //    lifecycle gate; the lifecycle row itself is not written.
  await transaction.query(
    `INSERT INTO account_lifecycle_accounts (trading_account_id, lifecycle_id, ordinal)
     VALUES ($1, $2, $3)`,
    [tradingAccountId, lifecycle.id, lifecycle.currentOrdinal + 1],
  );

  // 5. Release the qualification hold (OI-6): a lapsed subscription is a separate expiry hold.
  const released = await releaseEvaluationQualificationHold(transaction, lifecycle, {
    qualificationId: qualification.id,
  });
  if (!released.released)
    throw challengeError("STATE_CONFLICT", "The qualification hold could not be released");

  // 6. EvaluationPhaseAdvanced.
  await recordEvaluationPhaseAdvanced(transaction, lifecycle, {
    previousAttemptId: row.attempt_id,
    previousTradingAccountId: row.trading_account_id,
    attemptId,
    tradingAccountId,
    phaseNumber: nextPhaseNumber,
    qualificationId: qualification.id,
  });
  await input.helpers.appendOutbox(
    transaction,
    "ChallengePhaseActivated",
    row.challenge_id,
    {
      challengeId: row.challenge_id,
      phaseId,
      attemptId,
      tradingAccountId,
      phaseNumber: nextPhaseNumber,
      attemptNumber: 1,
      activatedAt: now.date.toISOString(),
    },
    now.date,
  );
  return { nextPhaseNumber, phaseId, attemptId, tradingAccountId, publicAccountId };
}
