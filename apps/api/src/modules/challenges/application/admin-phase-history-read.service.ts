import { Inject, Injectable, Optional } from "@nestjs/common";
import {
  adminEvaluationJourneySchema,
  adminPhaseWorkspaceSchema,
  adminTradeHistoryPageSchema,
  type AdminAccountSummary,
  type AdminAttemptSummary,
  type AdminEvaluationJourney,
  type AdminPhaseWorkspace,
  type AdminQualificationSummary,
  type AdminSectionAccess,
  type AdminTradeHistoryPage,
  type AdminTradeHistoryQuery,
  type AdminTradeItem,
} from "@propfirm/contracts/admin-operations";
import type { AccountLifecycleResult } from "@propfirm/contracts/account-lifecycle";
import type { JsonValue } from "@propfirm/contracts/api";
import {
  readDatabaseRiskNow,
  withTransaction,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import { AccountLifecycleReadService } from "../../account-lifecycle/account-lifecycle-read.service.js";
import { challengeError, phaseCount, type ChallengeType } from "../domain/index.js";
import { flattenAdminEvidence } from "./admin-evidence-flatten.js";

/**
 * Capabilities the caller holds in addition to the route permission (TRADER_360_READ for the
 * journey and workspace). A combined response includes only sections the caller may read:
 * navigation never broadens access (design 4.2).
 */
export interface AdminHistoryAccess {
  /** ACCOUNT_OPERATIONS_READ: balances, floors, lifecycle and trade evidence. */
  readonly accountOperations: boolean;
  /** CHALLENGE_REVIEW_READ: qualification and review evidence. */
  readonly challengeReview: boolean;
  /** AUDIT_READ: the audit tab may call the audit API. */
  readonly audit: boolean;
}

interface ChallengeRow extends QueryResultRow {
  id: string;
  user_id: string;
  challenge_type: ChallengeType;
  account_size: string;
  status: string;
  current_phase_number: number;
  created_at: Date;
  completed_at: Date | null;
}
interface PhaseRow extends QueryResultRow {
  phase_id: string;
  phase_number: number;
  status: string;
  rule_snapshot: JsonValue;
}
interface AttemptRow extends QueryResultRow {
  id: string;
  phase_id: string;
  phase_number: number;
  attempt_number: number;
  status: string;
  version: string;
  started_at: Date | null;
  ended_at: Date | null;
  deadline_at: Date | null;
  trading_account_id: string;
  public_account_id: string;
  rule_snapshot_version: number;
  mapped: boolean;
  quarantined: boolean;
  qualification_id: string | null;
  q_status: string | null;
  q_sequence: number | null;
  q_reason_code: string | null;
  q_pre: string | null;
  q_post: string | null;
  q_recorded_at: Date | null;
  q_lifecycle_version: string | null;
}
interface AccountRow extends QueryResultRow {
  id: string;
  public_account_id: string;
  purpose: string;
  status: string;
  balance: string;
  equity: string;
  realized_pnl: string;
  open_positions: string;
  overall_floor: string | null;
  daily_floor: string | null;
  risk_captured_at: Date | null;
}

const ATTEMPT_SELECT = `
SELECT a.id, p.id AS phase_id, p.phase_number, a.attempt_number, a.status, a.version::text AS version,
       a.started_at, COALESCE(a.completed_at, a.failed_at) AS ended_at, a.deadline_at,
       a.trading_account_id, a.public_account_id, t.rule_snapshot_version,
       (m.lifecycle_id IS NOT NULL) AS mapped,
       COALESCE(ad.disposition = 'QUARANTINED', false) AS quarantined,
       q.id AS qualification_id, rr.status AS q_status, rr.sequence AS q_sequence,
       rr.reason_code AS q_reason_code, rr.pre_liquidation_balance::text AS q_pre,
       rr.post_liquidation_balance::text AS q_post, rr.recorded_at AS q_recorded_at,
       ql.version::text AS q_lifecycle_version
  FROM challenge_phase_attempts a
  JOIN challenge_phases p ON p.id = a.challenge_phase_id
  JOIN trading_accounts t ON t.id = a.trading_account_id
  LEFT JOIN account_lifecycle_accounts m ON m.trading_account_id = a.trading_account_id
  LEFT JOIN account_lifecycle_adoptions ad ON ad.trading_account_id = a.trading_account_id
  LEFT JOIN evaluation_qualifications q ON q.challenge_phase_attempt_id = a.id
  LEFT JOIN LATERAL (
    SELECT r.status, r.sequence, r.reason_code, r.pre_liquidation_balance,
           r.post_liquidation_balance, r.recorded_at
      FROM evaluation_qualification_reconciliations r
     WHERE r.qualification_id = q.id ORDER BY r.sequence DESC LIMIT 1
  ) rr ON true
  LEFT JOIN account_lifecycles ql ON ql.id = q.lifecycle_id`;

const ACCOUNT_SELECT = `
SELECT account.id, account.public_account_id, account.purpose, account.status,
       account.balance::text, account.equity_snapshot::text AS equity,
       account.realized_pnl_snapshot::text AS realized_pnl,
       (SELECT COUNT(*) FROM positions position
         WHERE position.trading_account_id = account.id AND position.status = 'OPEN')::text AS open_positions,
       drawdown.current_floor::text AS overall_floor, daily.daily_floor::text AS daily_floor,
       daily.captured_at AS risk_captured_at
  FROM trading_accounts account
  LEFT JOIN drawdown_states drawdown ON drawdown.trading_account_id = account.id
  LEFT JOIN LATERAL (SELECT daily_floor, captured_at FROM daily_risk_states
     WHERE trading_account_id = account.id ORDER BY captured_at DESC LIMIT 1) daily ON true`;

function iso(value: Date | null): string | null {
  return value === null ? null : value.toISOString();
}

function notFound(code: string, message: string): Error {
  return challengeError(code, message);
}

/** Row to the strict contract shape. Money stays text; nothing is recomputed. */
function accountSummary(row: AccountRow): AdminAccountSummary {
  return {
    tradingAccountId: row.id,
    publicAccountId: row.public_account_id,
    purpose: row.purpose as AdminAccountSummary["purpose"],
    status: row.status,
    balance: row.balance,
    equity: row.equity,
    realizedPnl: row.realized_pnl,
    openPositions: Number(row.open_positions),
    overallFloor: row.overall_floor,
    dailyFloor: row.daily_floor,
    riskCapturedAt: iso(row.risk_captured_at),
  };
}

function qualificationSummary(row: AttemptRow): AdminQualificationSummary | null {
  if (
    row.qualification_id === null ||
    row.q_status === null ||
    row.q_sequence === null ||
    row.q_recorded_at === null ||
    row.q_lifecycle_version === null
  )
    return null;
  return {
    qualificationId: row.qualification_id,
    status: row.q_status as AdminQualificationSummary["status"],
    latestReconciliationSequence: row.q_sequence,
    reasonCode: row.q_reason_code,
    preLiquidationBalance: row.q_pre,
    postLiquidationBalance: row.q_post,
    lifecycleVersion: row.q_lifecycle_version,
    recordedAt: row.q_recorded_at.toISOString(),
  };
}

function adoptionModel(row: AttemptRow | undefined): "ROLLING" | "LEGACY" | "UNAVAILABLE" {
  if (row === undefined) return "LEGACY";
  if (row.quarantined) return "UNAVAILABLE";
  return row.mapped ? "ROLLING" : "LEGACY";
}

function sectionAccess(access: AdminHistoryAccess): AdminSectionAccess {
  const gate = (allowed: boolean) => (allowed ? ("AVAILABLE" as const) : ("FORBIDDEN" as const));
  return {
    SUMMARY: "AVAILABLE",
    TRADES: gate(access.accountOperations),
    ORDERS: gate(access.accountOperations),
    FILLS: gate(access.accountOperations),
    RISK: gate(access.accountOperations),
    QUALIFICATION: gate(access.challengeReview),
    REVIEW: gate(access.challengeReview),
    AUDIT: gate(access.audit),
  };
}

// ------------------------------------------------------------------------------------- trade history

/** Position event time: the close time, or the open time of a still-open position. */
const EVENT_AT = "COALESCE(p.closed_at, p.opened_at)";

const FILLS_LATERAL = `
  CROSS JOIN LATERAL (
    SELECT SUM(e.volume) FILTER (WHERE e.execution_type <> 'OPEN')::text AS closed_volume,
           ROUND(SUM(e.volume * e.execution_price) FILTER (WHERE e.execution_type <> 'OPEN')
             / NULLIF(SUM(e.volume) FILTER (WHERE e.execution_type <> 'OPEN'), 0), 12)::text
             AS average_exit_price,
           CASE WHEN COUNT(*) FILTER (WHERE e.execution_type <> 'OPEN') > 0
                      AND COUNT(*) FILTER (WHERE e.execution_type <> 'OPEN') =
                          COUNT(e.gross_realized_pnl) FILTER (WHERE e.execution_type <> 'OPEN')
             THEN SUM(e.gross_realized_pnl) FILTER (WHERE e.execution_type <> 'OPEN')::text
             ELSE NULL END AS gross_realized_pnl,
           CASE WHEN COUNT(*) FILTER (WHERE e.execution_type <> 'OPEN') > 0
                      AND COUNT(*) FILTER (WHERE e.execution_type <> 'OPEN') =
                          COUNT(e.net_realized_pnl) FILTER (WHERE e.execution_type <> 'OPEN')
             THEN SUM(e.net_realized_pnl) FILTER (WHERE e.execution_type <> 'OPEN')::text
             ELSE NULL END AS net_realized_pnl,
           SUM(e.commission)::text AS commission, SUM(e.swap)::text AS swap,
           (ARRAY_AGG(e.execution_type ORDER BY e.executed_at DESC, e.id DESC)
             FILTER (WHERE e.execution_type IN ('CLOSE', 'PARTIAL_CLOSE', 'SL', 'TP', 'LIQUIDATION')))[1]
             AS final_execution_type,
           (ARRAY_AGG(e.close_reason ORDER BY e.executed_at DESC, e.id DESC)
             FILTER (WHERE e.execution_type IN ('CLOSE', 'PARTIAL_CLOSE', 'SL', 'TP', 'LIQUIDATION')))[1]
             AS final_close_reason,
           COUNT(*)::integer AS execution_count,
           COALESCE(JSON_AGG(JSON_BUILD_OBJECT(
             'id', e.id,
             'orderId', e.order_id,
             'executionType', e.execution_type,
             'side', e.side,
             'volume', e.volume::text,
             'executionPrice', e.execution_price::text,
             'commission', e.commission::text,
             'swap', e.swap::text,
             'grossRealizedPnl', CASE WHEN e.execution_type = 'OPEN' THEN NULL
                                     ELSE e.gross_realized_pnl::text END,
             'netRealizedPnl', CASE WHEN e.execution_type = 'OPEN' THEN NULL
                                   ELSE e.net_realized_pnl::text END,
             'closeReason', e.close_reason,
             'executedAt', TO_CHAR(e.executed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
           ) ORDER BY e.executed_at ASC, e.id ASC), '[]'::json) AS executions
      FROM trade_executions e
     WHERE e.position_id = p.id
       AND e.trading_account_id = p.trading_account_id
       AND e.execution_type IN ('OPEN', 'CLOSE', 'PARTIAL_CLOSE', 'SL', 'TP', 'LIQUIDATION')
  ) fills`;

/** The close reason the existing Trader history derives for a position's final execution. */
const FINAL_CLOSE_REASON = `(SELECT COALESCE(x.close_reason, CASE x.execution_type
            WHEN 'CLOSE' THEN 'MANUAL' WHEN 'SL' THEN 'STOP_LOSS' WHEN 'TP' THEN 'TAKE_PROFIT'
            WHEN 'LIQUIDATION' THEN 'BREACH_LIQUIDATION' ELSE NULL END)
       FROM trade_executions x
      WHERE x.position_id = p.id AND x.trading_account_id = p.trading_account_id
        AND x.execution_type IN ('CLOSE', 'PARTIAL_CLOSE', 'SL', 'TP', 'LIQUIDATION')
      ORDER BY x.executed_at DESC, x.id DESC LIMIT 1)`;

function tradeHistorySql(scopeColumn: "p.trading_account_id" | "t.user_id"): string {
  return `
SELECT p.id, p.trading_account_id, p.symbol, p.side, p.status, p.initial_volume::text,
       p.entry_price::text, p.opened_at, p.closed_at, p.event_at_text,
       t.public_account_id AS account_public_id, c.id AS challenge_id, ph.phase_number,
       a.id AS attempt_id, a.attempt_number,
       fills.closed_volume, fills.average_exit_price, fills.gross_realized_pnl,
       fills.net_realized_pnl, fills.commission, fills.swap,
       COALESCE(fills.final_close_reason, CASE fills.final_execution_type
         WHEN 'CLOSE' THEN 'MANUAL' WHEN 'SL' THEN 'STOP_LOSS' WHEN 'TP' THEN 'TAKE_PROFIT'
         WHEN 'LIQUIDATION' THEN 'BREACH_LIQUIDATION' ELSE NULL END) AS close_reason,
       fills.execution_count, fills.executions
  FROM (
    SELECT p.id, p.trading_account_id, p.symbol, p.side, p.status, p.initial_volume, p.entry_price,
           p.opened_at, p.closed_at, ${EVENT_AT} AS event_at, (${EVENT_AT})::text AS event_at_text
      FROM positions p
      JOIN trading_accounts t ON t.id = p.trading_account_id
      LEFT JOIN challenge_phase_attempts a ON a.trading_account_id = t.id
      LEFT JOIN challenge_phases ph ON ph.id = a.challenge_phase_id
      LEFT JOIN challenges c ON c.id = ph.challenge_id
     WHERE ${scopeColumn} = $1
       AND ($2::uuid IS NULL OR p.trading_account_id = $2::uuid)
       AND ($3::uuid IS NULL OR a.id = $3::uuid)
       AND ($4::text IS NULL OR c.challenge_type = $4)
       AND ($5::int IS NULL OR ph.phase_number = $5)
       AND ($6::text IS NULL OR p.symbol = $6)
       AND ($7::text IS NULL OR p.side = $7)
       AND ($8::text IS NULL OR p.status = $8)
       AND ($9::timestamptz IS NULL OR p.closed_at >= $9::timestamptz)
       AND ($10::timestamptz IS NULL OR p.closed_at <= $10::timestamptz)
       AND ($11::text IS NULL OR EXISTS (
             SELECT 1 FROM trade_executions e
              WHERE e.position_id = p.id AND e.trading_account_id = p.trading_account_id
                AND e.execution_type = $11))
       AND ($12::text IS NULL OR EXISTS (
             SELECT 1 FROM trade_executions e JOIN orders o ON o.id = e.order_id
              WHERE e.position_id = p.id AND e.trading_account_id = p.trading_account_id
                AND o.status = $12))
       AND ($13::text IS NULL OR ${FINAL_CLOSE_REASON} = $13)
       AND ($14::timestamptz IS NULL
            OR (${EVENT_AT}, p.id) < ($14::timestamptz, $15::uuid))
     ORDER BY ${EVENT_AT} DESC, p.id DESC
     LIMIT $16
  ) p
  JOIN trading_accounts t ON t.id = p.trading_account_id
  LEFT JOIN challenge_phase_attempts a ON a.trading_account_id = t.id
  LEFT JOIN challenge_phases ph ON ph.id = a.challenge_phase_id
  LEFT JOIN challenges c ON c.id = ph.challenge_id
  ${FILLS_LATERAL}
 ORDER BY p.event_at DESC, p.id DESC`;
}

const TRADER_HISTORY_SQL = tradeHistorySql("t.user_id");
const ACCOUNT_HISTORY_SQL = tradeHistorySql("p.trading_account_id");

interface CursorPair {
  readonly at: string;
  readonly id: string;
}

export function encodeHistoryCursor(pair: CursorPair): string {
  return Buffer.from(JSON.stringify({ v: 1, at: pair.at, id: pair.id }), "utf8").toString(
    "base64url",
  );
}

export function decodeHistoryCursor(cursor: string): CursorPair {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      (parsed as { v?: unknown }).v === 1 &&
      typeof (parsed as { at?: unknown }).at === "string" &&
      typeof (parsed as { id?: unknown }).id === "string" &&
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:[+-]\d{2}(?::?\d{2})?|Z)$/.test(
        (parsed as { at: string }).at,
      ) &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        (parsed as { id: string }).id,
      )
    )
      return { at: (parsed as CursorPair).at, id: (parsed as CursorPair).id };
  } catch {
    // fall through to the refusal below
  }
  throw Object.assign(new Error("VALIDATION_CURSOR_INVALID"), {
    code: "VALIDATION_CURSOR_INVALID",
  });
}

function mapTrade(row: Readonly<Record<string, unknown>>): AdminTradeItem {
  const executions = (row["executions"] as readonly Record<string, unknown>[]).map((e) => ({
    id: e["id"] as string,
    orderId: (e["orderId"] as string | null) ?? null,
    executionType: e["executionType"] as AdminTradeItem["executions"][number]["executionType"],
    side: e["side"] as "BUY" | "SELL",
    volume: e["volume"] as string,
    executionPrice: e["executionPrice"] as string,
    commission: e["commission"] as string,
    swap: e["swap"] as string,
    grossRealizedPnl: (e["grossRealizedPnl"] as string | null) ?? null,
    netRealizedPnl: (e["netRealizedPnl"] as string | null) ?? null,
    closeReason: (e["closeReason"] as AdminTradeItem["closeReason"]) ?? null,
    executedAt: e["executedAt"] as string,
  }));
  const executionCount = row["execution_count"] as number;
  // An internal evidence inconsistency must never be mapped to a public validation error.
  if (executionCount !== executions.length)
    throw new Error("Invalid trade history execution evidence");
  return {
    tradeId: row["id"] as string,
    scope: {
      tradingAccountId: row["trading_account_id"] as string,
      publicAccountId: row["account_public_id"] as string,
      challengeId: (row["challenge_id"] as string | null) ?? null,
      phaseNumber: (row["phase_number"] as number | null) ?? null,
      attemptId: (row["attempt_id"] as string | null) ?? null,
      attemptNumber: (row["attempt_number"] as number | null) ?? null,
    },
    symbol: row["symbol"] as string,
    side: row["side"] as "BUY" | "SELL",
    positionStatus: row["status"] as AdminTradeItem["positionStatus"],
    initialVolume: row["initial_volume"] as string,
    closedVolume: (row["closed_volume"] as string | null) ?? null,
    entryPrice: row["entry_price"] as string,
    averageExitPrice: (row["average_exit_price"] as string | null) ?? null,
    grossRealizedPnl: (row["gross_realized_pnl"] as string | null) ?? null,
    netRealizedPnl: (row["net_realized_pnl"] as string | null) ?? null,
    commission: (row["commission"] as string | null) ?? null,
    swap: (row["swap"] as string | null) ?? null,
    openedAt: (row["opened_at"] as Date).toISOString(),
    closedAt: iso((row["closed_at"] as Date | null) ?? null),
    closeReason: (row["close_reason"] as AdminTradeItem["closeReason"]) ?? null,
    executionCount,
    executions,
  };
}

/**
 * Admin evaluation journey, phase/attempt workspace and cursor-paged trade history (design 4.2).
 * Every read runs in one short READ ONLY REPEATABLE READ transaction with one database clock
 * instant: a response is a single consistent snapshot and a GET never writes. Authorization is the
 * caller's job; this service only shapes what an already authorized capability set may see.
 */
@Injectable()
export class AdminPhaseHistoryReadService {
  constructor(
    @Inject(RuntimeClients) private readonly clients: RuntimeClients,
    @Optional()
    @Inject(AccountLifecycleReadService)
    private readonly lifecycles: Pick<AccountLifecycleReadService, "readAdmin"> | null = null,
  ) {}

  private read<Result>(work: (tx: DatabaseTransaction, asOf: string) => Promise<Result>) {
    return withTransaction(this.clients.database.pool, async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY", []);
      return work(tx, (await readDatabaseRiskNow(tx)).text);
    });
  }

  private async challenge(
    tx: DatabaseTransaction,
    traderId: string,
    challengeId: string,
  ): Promise<ChallengeRow> {
    const result = await tx.query<ChallengeRow>(
      `SELECT c.id, c.user_id, c.challenge_type, c.original_account_size::text AS account_size,
              c.status, c.current_phase_number, c.created_at, c.completed_at
         FROM challenges c WHERE c.id = $1 AND c.user_id = $2`,
      [challengeId, traderId],
    );
    const row = result.rows[0];
    // Another trader's challenge is indistinguishable from an absent one.
    if (row === undefined) throw notFound("CHALLENGE_NOT_FOUND", "Challenge was not found");
    return row;
  }

  async journey(
    traderId: string,
    challengeId: string,
    access: AdminHistoryAccess,
  ): Promise<AdminEvaluationJourney> {
    return this.read(async (tx, asOf) => {
      const challenge = await this.challenge(tx, traderId, challengeId);
      const phases = (
        await tx.query<PhaseRow>(
          `SELECT id AS phase_id, phase_number, status, rule_snapshot
             FROM challenge_phases WHERE challenge_id = $1 ORDER BY phase_number`,
          [challengeId],
        )
      ).rows;
      const attempts = (
        await tx.query<AttemptRow>(
          `${ATTEMPT_SELECT} WHERE p.challenge_id = $1 ORDER BY p.phase_number, a.attempt_number`,
          [challengeId],
        )
      ).rows;
      const totalPhases = phaseCount(challenge.challenge_type);
      const present = new Set(phases.map((phase) => phase.phase_number));
      const notStartedPhaseNumbers = Array.from({ length: totalPhases }, (_, i) => i + 1).filter(
        (number) => !present.has(number),
      );
      const current = attempts
        .filter((attempt) => attempt.phase_number === challenge.current_phase_number)
        .at(-1);
      const body = {
        traderId,
        challengeId,
        asOf,
        plan: challenge.challenge_type,
        accountSize: challenge.account_size,
        status: challenge.status,
        currentPhaseNumber: challenge.current_phase_number,
        totalPhases,
        adoption: {
          model: adoptionModel(current),
          ruleSnapshotVersion: current === undefined ? null : String(current.rule_snapshot_version),
        },
        phases: phases.map((phase) => {
          const own = attempts.filter((attempt) => attempt.phase_id === phase.phase_id);
          const latest = own.at(-1);
          return {
            phaseId: phase.phase_id,
            phaseNumber: phase.phase_number,
            status: phase.status,
            ruleSnapshotVersion: latest === undefined ? null : String(latest.rule_snapshot_version),
            attempts: own.map((attempt): AdminAttemptSummary => ({
              attemptId: attempt.id,
              attemptNumber: attempt.attempt_number,
              status: attempt.status as AdminAttemptSummary["status"],
              version: attempt.version,
              startedAt: iso(attempt.started_at),
              endedAt: iso(attempt.ended_at),
              deadlineAt: iso(attempt.deadline_at),
              tradingAccountId: attempt.trading_account_id,
              publicAccountId: attempt.public_account_id,
              historical: attempt !== latest,
              qualification: access.challengeReview ? qualificationSummary(attempt) : null,
            })),
          };
        }),
        notStartedPhaseNumbers,
        sectionAccess: sectionAccess(access),
        createdAt: challenge.created_at.toISOString(),
        completedAt: iso(challenge.completed_at),
      };
      return adminEvaluationJourneySchema.parse(body);
    });
  }

  async workspace(
    input: {
      readonly traderId: string;
      readonly challengeId: string;
      readonly phaseNumber: number;
      readonly attemptId: string;
    },
    access: AdminHistoryAccess,
  ): Promise<AdminPhaseWorkspace> {
    return this.read(async (tx, asOf) => {
      const challenge = await this.challenge(tx, input.traderId, input.challengeId);
      const attempts = (
        await tx.query<AttemptRow>(
          `${ATTEMPT_SELECT} WHERE p.challenge_id = $1 AND p.phase_number = $2
            ORDER BY a.attempt_number`,
          [input.challengeId, input.phaseNumber],
        )
      ).rows;
      const attempt = attempts.find((row) => row.id === input.attemptId);
      // One joined trader->challenge->phase->attempt tuple, else the whole tuple is not found.
      if (attempt === undefined)
        throw notFound("CHALLENGE_ATTEMPT_NOT_FOUND", "Phase attempt was not found");
      const phase = (
        await tx.query<PhaseRow>(
          `SELECT id AS phase_id, phase_number, status, rule_snapshot
             FROM challenge_phases WHERE id = $1`,
          [attempt.phase_id],
        )
      ).rows[0]!;
      const summary = access.accountOperations
        ? (
            await tx.query<AccountRow>(`${ACCOUNT_SELECT} WHERE account.id = $1`, [
              attempt.trading_account_id,
            ])
          ).rows[0]
        : undefined;
      let lifecycle: AccountLifecycleResult | null = null;
      if (access.accountOperations && this.lifecycles !== null) {
        lifecycle = await this.lifecycles
          .readAdmin(attempt.trading_account_id)
          .catch((): AccountLifecycleResult => ({ model: "UNAVAILABLE", lifecycle: null }));
      }
      let review: AdminPhaseWorkspace["review"] = null;
      let approvalConsequence: AdminPhaseWorkspace["approvalConsequence"] = null;
      if (access.challengeReview) {
        const request = (
          await tx.query<QueryResultRow & { eligibility_snapshot: JsonValue; requested_at: Date }>(
            `SELECT eligibility_snapshot, requested_at FROM challenge_review_requests
              WHERE challenge_phase_attempt_id = $1`,
            [attempt.id],
          )
        ).rows[0];
        const history = (
          await tx.query<
            QueryResultRow & {
              id: string;
              decision: string;
              admin_id: string;
              reason: string;
              notes: string | null;
              created_at: Date;
            }
          >(
            `SELECT id, decision, admin_id, reason, notes, created_at FROM challenge_reviews
              WHERE challenge_phase_attempt_id = $1 ORDER BY created_at DESC, id DESC LIMIT 200`,
            [attempt.id],
          )
        ).rows;
        review = {
          // The request row is keyed by its attempt: its identity is the attempt id.
          reviewRequestId: request === undefined ? null : attempt.id,
          status: attempt.status as NonNullable<AdminPhaseWorkspace["review"]>["status"],
          attemptVersion: attempt.version,
          requestedAt: request === undefined ? null : request.requested_at.toISOString(),
          eligibilitySnapshot: flattenAdminEvidence(request?.eligibility_snapshot),
          history: history.map((item) => ({
            reviewId: item.id,
            decision: item.decision as "APPROVE" | "HOLD" | "REJECT",
            adminId: item.admin_id,
            reason: item.reason,
            notes: item.notes,
            createdAt: item.created_at.toISOString(),
          })),
        };
        const reviewable = attempt.status === "PENDING_ADMIN_REVIEW" || attempt.status === "HELD";
        approvalConsequence = !reviewable
          ? "NONE"
          : input.phaseNumber < phaseCount(challenge.challenge_type)
            ? "ADVANCE_TO_NEXT_PHASE"
            : "FINAL_APPROVAL_REQUIRES_PAID_FUNDED_ACTIVATION";
      }
      const latest = attempts.at(-1);
      return adminPhaseWorkspaceSchema.parse({
        header: {
          traderId: input.traderId,
          challengeId: input.challengeId,
          phaseId: attempt.phase_id,
          phaseNumber: input.phaseNumber,
          attemptId: attempt.id,
          attemptNumber: attempt.attempt_number,
          tradingAccountId: attempt.trading_account_id,
          publicAccountId: attempt.public_account_id,
          plan: challenge.challenge_type,
          accountSize: challenge.account_size,
        },
        asOf,
        historical: attempt !== latest,
        attemptStatus: attempt.status,
        attemptVersion: attempt.version,
        adoption: {
          model: lifecycle?.model ?? adoptionModel(attempt),
          ruleSnapshotVersion: String(attempt.rule_snapshot_version),
        },
        ruleSnapshot: flattenAdminEvidence(phase.rule_snapshot),
        sectionAccess: sectionAccess(access),
        summary: summary === undefined ? null : accountSummary(summary),
        lifecycle,
        qualification: access.challengeReview ? qualificationSummary(attempt) : null,
        review,
        approvalConsequence,
      });
    });
  }

  /** Trader-scoped history (TRADER_360_READ + ACCOUNT_OPERATIONS_READ at the route). */
  async traderTradeHistory(
    traderId: string,
    query: AdminTradeHistoryQuery,
  ): Promise<AdminTradeHistoryPage> {
    return this.history("TRADER", traderId, query);
  }

  /** Account-scoped history (ACCOUNT_OPERATIONS_READ at the route). */
  async accountTradeHistory(
    accountId: string,
    query: AdminTradeHistoryQuery,
  ): Promise<AdminTradeHistoryPage> {
    return this.history("ACCOUNT", accountId, query);
  }

  private async history(
    kind: "TRADER" | "ACCOUNT",
    scopeId: string,
    query: AdminTradeHistoryQuery,
  ): Promise<AdminTradeHistoryPage> {
    const limit = Number(query.limit ?? 50);
    const cursor = query.cursor === undefined ? null : decodeHistoryCursor(query.cursor);
    return this.read(async (tx, asOf) => {
      let adoptionAccount: string | null;
      if (kind === "ACCOUNT") {
        const exists = await tx.query<QueryResultRow & { id: string }>(
          "SELECT id FROM trading_accounts WHERE id = $1",
          [scopeId],
        );
        if (exists.rows[0] === undefined)
          throw notFound("TRADING_ACCOUNT_NOT_FOUND", "Trading account was not found");
        adoptionAccount = scopeId;
      } else {
        const exists = await tx.query<QueryResultRow & { id: string }>(
          "SELECT id FROM users WHERE id = $1",
          [scopeId],
        );
        if (exists.rows[0] === undefined) throw notFound("USER_NOT_FOUND", "Trader was not found");
        adoptionAccount = query.accountId ?? null;
      }
      const result = await tx.query(kind === "TRADER" ? TRADER_HISTORY_SQL : ACCOUNT_HISTORY_SQL, [
        scopeId,
        kind === "ACCOUNT" ? (query.accountId ?? null) : (query.accountId ?? null),
        query.attemptId ?? null,
        query.plan ?? null,
        query.phaseNumber ?? null,
        query.symbol ?? null,
        query.side ?? null,
        query.positionStatus ?? null,
        query.from ?? null,
        query.to ?? null,
        query.executionType ?? null,
        query.orderStatus ?? null,
        query.closeReason ?? null,
        cursor?.at ?? null,
        cursor?.id ?? null,
        limit + 1,
      ]);
      const page = result.rows.slice(0, limit);
      const hasMore = result.rows.length > limit;
      const last = page.at(-1);
      let adoption: { model: "ROLLING" | "LEGACY" | "UNAVAILABLE"; version: string | null } = {
        model: "LEGACY",
        version: null,
      };
      if (adoptionAccount !== null) {
        const attempt = (
          await tx.query<AttemptRow>(
            `${ATTEMPT_SELECT} WHERE a.trading_account_id = $1 ORDER BY a.attempt_number DESC LIMIT 1`,
            [adoptionAccount],
          )
        ).rows[0];
        adoption = {
          model: adoptionModel(attempt),
          version: attempt === undefined ? null : String(attempt.rule_snapshot_version),
        };
      }
      return adminTradeHistoryPageSchema.parse({
        scope: {
          kind,
          traderId: kind === "TRADER" ? scopeId : null,
          accountId: kind === "ACCOUNT" ? scopeId : null,
        },
        asOf,
        adoption: { model: adoption.model, ruleSnapshotVersion: adoption.version },
        trades: page.map(mapTrade),
        pagination: {
          limit,
          hasMore,
          nextCursor:
            hasMore && last !== undefined
              ? encodeHistoryCursor({
                  at: last["event_at_text"] as string,
                  id: last["id"] as string,
                })
              : null,
        },
      });
    });
  }
}
