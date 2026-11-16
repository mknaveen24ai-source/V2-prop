import { randomUUID, createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import {
  assertNoPendingAccountRiskHold,
  gateLifecycleForCommand,
  withTransaction,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import { recordAdminAuditEvent } from "../../platform/audit/index.js";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { audit, type AdminActionContext } from "../admin-governance/admin-governance.service.js";
import {
  lazyProfileNameCodec,
  profileName,
  type NameDecryptor,
} from "../users/application/profile-name.js";
import type {
  AccountListFilters,
  AccountStatusMutationInput,
} from "./account-operations.schemas.js";

interface AccountRow extends QueryResultRow {
  readonly id: string;
  readonly user_id: string;
  readonly public_account_id: string;
  readonly purpose: "CHALLENGE" | "FUNDED" | "COMPETITION";
  readonly currency: string;
  readonly starting_balance: string;
  readonly balance: string;
  readonly equity_snapshot: string;
  readonly floating_pnl_snapshot: string;
  readonly realized_pnl_snapshot: string;
  readonly used_margin_snapshot: string;
  readonly status: string;
  readonly lock_reason: string | null;
  readonly rule_snapshot: unknown;
  readonly rule_snapshot_version: number;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly activated_at: Date | null;
  readonly closed_at: Date | null;
  readonly version: string | bigint;
  readonly email_original: string;
  readonly first_name: string | null;
  readonly last_name: string | null;
  readonly first_name_encrypted: string | null;
  readonly last_name_encrypted: string | null;
  readonly country_code: string | null;
}

interface AccountListRow extends AccountRow {
  readonly open_positions: string;
  readonly pending_orders: string;
  readonly execution_count: string;
}

export interface AccountDependencyCounts extends QueryResultRow {
  readonly orders: string;
  readonly pending_orders: string;
  readonly positions: string;
  readonly open_positions: string;
  readonly executions: string;
  readonly account_events: string;
  readonly challenge_attempts: string;
  readonly funded_instances: string;
  readonly lifecycle_records: string;
  readonly competition_entries: string;
  readonly balance_adjustments: string;
  readonly ledger_entries: string;
  readonly trading_ideas: string;
  readonly daily_risk_states: string;
  readonly drawdown_states: string;
  readonly news_events: string;
  readonly risk_breaches: string;
  readonly risk_warnings: string;
  readonly payouts: string;
  readonly kyc_cases: string;
  readonly governance_requests: string;
  readonly audit_events: string;
  readonly outbox_messages: string;
  readonly idempotency_records: string;
}

interface ChallengeRelationRow extends QueryResultRow {
  readonly attempt_id: string;
  readonly attempt_number: number;
  readonly attempt_status: string;
  readonly phase_id: string;
  readonly phase_number: number;
  readonly challenge_id: string;
  readonly challenge_status: string;
}

interface FundedRelationRow extends QueryResultRow {
  readonly instance_id: string;
  readonly instance_number: number;
  readonly instance_status: string;
  readonly funded_account_id: string;
  readonly public_funded_account_id: string;
  readonly funded_status: string;
  readonly mode: string | null;
}

interface CompetitionRelationRow extends QueryResultRow {
  readonly entry_id: string;
  readonly public_entry_id: string;
  readonly entry_status: string;
  readonly participant_type: string;
  readonly competition_id: string;
  readonly public_competition_id: string;
  readonly title: string;
  readonly competition_status: string;
}

interface DailyRiskRow extends QueryResultRow {
  readonly broker_trading_day: string | Date;
  readonly reference_balance: string;
  readonly reference_equity: string;
  readonly daily_reference: string;
  readonly daily_floor: string;
  readonly reference_source: string;
  readonly captured_at: Date;
  readonly rule_snapshot_version: number;
}

interface DrawdownRow extends QueryResultRow {
  readonly drawdown_type: string;
  readonly highest_balance: string | null;
  readonly reference_balance: string | null;
  readonly current_floor: string;
  readonly rule_percent: string;
  readonly updated_at: Date;
  readonly version: string | bigint;
}

interface OrderRow extends QueryResultRow {
  readonly id: string;
  readonly client_command_id: string;
  readonly order_type: string;
  readonly side: string;
  readonly symbol: string;
  readonly requested_volume: string;
  readonly requested_price: string | null;
  readonly stop_loss: string | null;
  readonly take_profit: string | null;
  readonly status: string;
  readonly created_at: Date;
  readonly filled_at: Date | null;
  readonly cancelled_at: Date | null;
  readonly rejected_at: Date | null;
  readonly rejection_code: string | null;
  readonly version: string | bigint;
}

interface PositionRow extends QueryResultRow {
  readonly id: string;
  readonly symbol: string;
  readonly side: string;
  readonly initial_volume: string;
  readonly open_volume: string;
  readonly entry_price: string;
  readonly stop_loss: string | null;
  readonly take_profit: string | null;
  readonly opened_at: Date;
  readonly closed_at: Date | null;
  readonly status: string;
  readonly version: string | bigint;
}

interface ExecutionRow extends QueryResultRow {
  readonly id: string;
  readonly order_id: string | null;
  readonly position_id: string | null;
  readonly execution_type: string;
  readonly symbol: string;
  readonly side: string;
  readonly volume: string;
  readonly execution_price: string;
  readonly commission: string;
  readonly swap: string;
  readonly gross_realized_pnl: string | null;
  readonly net_realized_pnl: string | null;
  readonly executed_at: Date;
  readonly created_at: Date;
}

interface BreachRow extends QueryResultRow {
  readonly id: string;
  readonly profile_type: string;
  readonly rule_type: string;
  readonly threshold: string | null;
  readonly reference_value: string | null;
  readonly observed_balance: string;
  readonly observed_equity: string;
  readonly status: string;
  readonly detected_at: Date;
  readonly finalized_at: Date | null;
}

interface WarningRow extends QueryResultRow {
  readonly id: string;
  readonly warning_type: string;
  readonly occurred_at: Date;
  readonly cleared_at: Date | null;
}

interface AccountEventRow extends QueryResultRow {
  readonly id: string;
  readonly sequence: string | bigint;
  readonly event_type: string;
  readonly occurred_at: Date;
  readonly created_at: Date;
}

interface AuditRow extends QueryResultRow {
  readonly id: string;
  readonly event_type: string;
  readonly success: boolean | null;
  readonly reason: string | null;
  readonly created_at: Date;
  readonly actor_id: string | null;
  readonly actor_name: string | null;
  readonly actor_email: string | null;
}

export class AccountOperationsError extends Error {
  override readonly name = "AccountOperationsError";

  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

type DependencyKey = keyof AccountDependencyCounts;
type DeletionOutcome = "HARD_DELETE_ALLOWED" | "ARCHIVE_ONLY" | "DEACTIVATE_ONLY" | "DENIED";

const DEPENDENCIES = Object.freeze([
  { key: "orders", label: "Orders", category: "TRADING_HISTORY" },
  { key: "positions", label: "Positions", category: "TRADING_HISTORY" },
  { key: "executions", label: "Trade executions", category: "TRADING_HISTORY" },
  { key: "account_events", label: "Account events", category: "AUDIT_HISTORY" },
  { key: "challenge_attempts", label: "Challenge attempts", category: "LIFECYCLE_HISTORY" },
  { key: "funded_instances", label: "Funded instances", category: "LIFECYCLE_HISTORY" },
  { key: "lifecycle_records", label: "Account lifecycle records", category: "LIFECYCLE_HISTORY" },
  { key: "competition_entries", label: "Competition entries", category: "LIFECYCLE_HISTORY" },
  { key: "balance_adjustments", label: "Balance adjustments", category: "FINANCIAL_HISTORY" },
  { key: "ledger_entries", label: "Ledger entries", category: "FINANCIAL_HISTORY" },
  { key: "payouts", label: "Payout requests", category: "FINANCIAL_HISTORY" },
  { key: "kyc_cases", label: "Related KYC cases", category: "COMPLIANCE_HISTORY" },
  { key: "trading_ideas", label: "Challenge trading ideas", category: "RISK_HISTORY" },
  { key: "daily_risk_states", label: "Daily risk states", category: "RISK_HISTORY" },
  { key: "drawdown_states", label: "Drawdown states", category: "RISK_HISTORY" },
  { key: "news_events", label: "News rule events", category: "RISK_HISTORY" },
  { key: "risk_breaches", label: "Risk breaches", category: "RISK_HISTORY" },
  { key: "risk_warnings", label: "Risk warnings", category: "RISK_HISTORY" },
  { key: "governance_requests", label: "Governance requests", category: "AUDIT_HISTORY" },
  { key: "audit_events", label: "Admin audit events", category: "AUDIT_HISTORY" },
  {
    key: "outbox_messages",
    label: "Durable outbox messages",
    category: "DURABLE_OPERATION_HISTORY",
  },
  {
    key: "idempotency_records",
    label: "Idempotency records",
    category: "DURABLE_OPERATION_HISTORY",
  },
] as const satisfies readonly {
  readonly key: Exclude<DependencyKey, "pending_orders" | "open_positions">;
  readonly label: string;
  readonly category: string;
}[]);

const ACCOUNT_SELECT = `
  SELECT account.id,account.user_id,account.public_account_id,account.purpose,account.currency,
         account.starting_balance,account.balance,account.equity_snapshot,
         account.floating_pnl_snapshot,account.realized_pnl_snapshot,
         account.used_margin_snapshot,account.status,account.lock_reason,
         account.rule_snapshot,account.rule_snapshot_version,account.created_at,account.updated_at,
         account.activated_at,account.closed_at,account.version,
         owner.email_original,profile.first_name,profile.last_name,
         profile.first_name_encrypted,profile.last_name_encrypted,profile.country_code
    FROM trading_accounts account
    JOIN users owner ON owner.id=account.user_id
    LEFT JOIN trader_profiles profile ON profile.user_id=account.user_id`;

const ACCOUNT_COUNTS = `
  SELECT
    (SELECT COUNT(*)::text FROM orders WHERE trading_account_id=$1) AS orders,
    (SELECT COUNT(*)::text FROM orders WHERE trading_account_id=$1
       AND status IN ('PENDING','ACCEPTED','TRIGGERED')) AS pending_orders,
    (SELECT COUNT(*)::text FROM positions WHERE trading_account_id=$1) AS positions,
    (SELECT COUNT(*)::text FROM positions WHERE trading_account_id=$1
       AND status IN ('OPEN','CLOSING')) AS open_positions,
    (SELECT COUNT(*)::text FROM trade_executions WHERE trading_account_id=$1) AS executions,
    (SELECT COUNT(*)::text FROM account_events WHERE trading_account_id=$1) AS account_events,
    (SELECT COUNT(*)::text FROM challenge_phase_attempts WHERE trading_account_id=$1) AS challenge_attempts,
    (SELECT COUNT(*)::text FROM funded_account_instances WHERE trading_account_id=$1) AS funded_instances,
    (SELECT COUNT(*)::text FROM account_lifecycle_accounts WHERE trading_account_id=$1) AS lifecycle_records,
    (SELECT COUNT(*)::text FROM competition_entries WHERE trading_account_id=$1) AS competition_entries,
    (SELECT COUNT(*)::text FROM balance_adjustments WHERE trading_account_id=$1) AS balance_adjustments,
    (SELECT COUNT(*)::text FROM ledger_entries WHERE ledger_scope='TRADING_ACCOUNT'
       AND account_id=$1) AS ledger_entries,
    (SELECT COUNT(*)::text FROM challenge_trading_ideas WHERE trading_account_id=$1) AS trading_ideas,
    (SELECT COUNT(*)::text FROM daily_risk_states WHERE trading_account_id=$1) AS daily_risk_states,
    (SELECT COUNT(*)::text FROM drawdown_states WHERE trading_account_id=$1) AS drawdown_states,
    (SELECT COUNT(*)::text FROM news_rule_events WHERE trading_account_id=$1) AS news_events,
    (SELECT COUNT(*)::text FROM risk_breaches WHERE trading_account_id=$1) AS risk_breaches,
    (SELECT COUNT(*)::text FROM risk_warnings WHERE trading_account_id=$1) AS risk_warnings,
    (SELECT COUNT(*)::text
       FROM payout_requests payout
      WHERE payout.funded_account_id IN
            (SELECT funded_account_id FROM funded_account_instances WHERE trading_account_id=$1)) AS payouts,
    (SELECT COUNT(*)::text
       FROM kyc_cases kyc
      WHERE kyc.source_challenge_id IN (
        SELECT phase.challenge_id
          FROM challenge_phase_attempts attempt
          JOIN challenge_phases phase ON phase.id=attempt.challenge_phase_id
         WHERE attempt.trading_account_id=$1)) AS kyc_cases,
    (SELECT COUNT(*)::text FROM admin_governance_requests
      WHERE target_type='TRADING_ACCOUNT' AND target_id=$1::text) AS governance_requests,
    (SELECT COUNT(*)::text FROM security_events
      WHERE metadata #>> '{target,type}'='TRADING_ACCOUNT'
        AND metadata #>> '{target,id}'=$1::text
        AND event_type <> 'TRADING_ACCOUNT_DELETE_PREVIEWED') AS audit_events,
    (SELECT COUNT(*)::text FROM outbox_messages
      WHERE aggregate_id=$1
         OR payload->>'tradingAccountId'=$1::text
         OR payload->>'accountId'=$1::text) AS outbox_messages,
    (SELECT COUNT(*)::text FROM idempotency_records
      WHERE actor_id=$1
         OR result_reference_id=$1
         OR idempotency_key=$1::text
         OR idempotency_key LIKE $1::text || ':%'
         OR response_snapshot->>'tradingAccountId'=$1::text
         OR response_snapshot->>'accountId'=$1::text) AS idempotency_records`;

function iso(value: Date | null): string | null {
  return value?.toISOString() ?? null;
}

/** DB-02: a name that cannot be decrypted is `null` here (both owner fields are already nullable). */
function accountDto(row: AccountRow, names: () => NameDecryptor) {
  const name = profileName(row, names);
  return Object.freeze({
    id: row.id,
    publicAccountId: row.public_account_id,
    purpose: row.purpose,
    status: row.status,
    currency: row.currency,
    startingBalance: row.starting_balance,
    balance: row.balance,
    equitySnapshot: row.equity_snapshot,
    floatingPnlSnapshot: row.floating_pnl_snapshot,
    realizedPnlSnapshot: row.realized_pnl_snapshot,
    usedMarginSnapshot: row.used_margin_snapshot,
    lockReason: row.lock_reason,
    ruleSnapshotVersion: row.rule_snapshot_version,
    owner: Object.freeze({
      id: row.user_id,
      email: row.email_original,
      firstName: name.firstName,
      lastName: name.lastName,
      countryCode: row.country_code,
    }),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    activatedAt: iso(row.activated_at),
    closedAt: iso(row.closed_at),
    version: row.version.toString(),
  });
}

function countRow(row: AccountDependencyCounts | undefined): Readonly<AccountDependencyCounts> {
  if (row === undefined) {
    throw new AccountOperationsError("ACCOUNT_READ_INVALID", "Account dependency query failed");
  }
  return Object.freeze(row);
}

function count(value: string): bigint {
  try {
    const parsed = BigInt(value);
    if (parsed < 0n) throw new Error();
    return parsed;
  } catch {
    throw new AccountOperationsError("ACCOUNT_READ_INVALID", "Account count is invalid");
  }
}

export function classifyDeletionPreview(
  account: Readonly<{ status: string }>,
  counts: AccountDependencyCounts,
) {
  const blockingDependencies = DEPENDENCIES.flatMap((dependency) => {
    const dependencyCount = count(counts[dependency.key]);
    return dependencyCount === 0n
      ? []
      : [
          Object.freeze({
            key: dependency.key,
            label: dependency.label,
            category: dependency.category,
            count: dependencyCount.toString(),
          }),
        ];
  });
  const totalBlockingDependencies = blockingDependencies.reduce(
    (total, dependency) => total + BigInt(dependency.count),
    0n,
  );
  const hasOpenTradingState =
    count(counts.open_positions) > 0n || count(counts.pending_orders) > 0n;
  const hardDeleteAllowed = account.status === "PENDING" && totalBlockingDependencies === 0n;
  let recommendedAction: DeletionOutcome;
  if (hardDeleteAllowed) recommendedAction = "HARD_DELETE_ALLOWED";
  else if (account.status === "BREACH_PROCESSING" || hasOpenTradingState)
    recommendedAction = "DENIED";
  else if (account.status === "ACTIVE" || account.status === "LOCKED")
    recommendedAction = "DEACTIVATE_ONLY";
  else recommendedAction = "ARCHIVE_ONLY";
  return Object.freeze({
    hardDeleteAllowed,
    blockingDependencies: Object.freeze(blockingDependencies),
    financialHistory:
      count(counts.balance_adjustments) > 0n ||
      count(counts.ledger_entries) > 0n ||
      count(counts.payouts) > 0n,
    tradingHistory:
      count(counts.orders) > 0n || count(counts.positions) > 0n || count(counts.executions) > 0n,
    auditHistory:
      count(counts.account_events) > 0n ||
      count(counts.governance_requests) > 0n ||
      count(counts.audit_events) > 0n ||
      count(counts.outbox_messages) > 0n ||
      count(counts.idempotency_records) > 0n,
    openTradingState: hasOpenTradingState,
    recommendedAction,
  });
}

@Injectable()
export class AccountOperationsService {
  readonly #names = lazyProfileNameCodec();

  constructor(@Inject(RuntimeClients) private readonly clients: RuntimeClients) {}

  async changeStatus(
    accountId: string,
    action: "LOCK" | "UNLOCK",
    input: AccountStatusMutationInput,
    context: AdminActionContext,
    now = new Date(),
  ) {
    const reason = input.reason.trim();
    if (reason.length < 3 || reason.length > 2000)
      throw new AccountOperationsError(
        "VALIDATION_FAILED",
        "Enter a reason between 3 and 2000 characters",
      );
    const key = `${context.actorId}:${accountId}:${input.idempotencyKey}`;
    const fingerprint = createHash("sha256")
      .update(JSON.stringify({ accountId, action, reason }))
      .digest("hex");
    const outcome = await withTransaction(this.clients.database.pool, async (transaction) => {
      const selected = await transaction.query<
        { status: string; lock_reason: string | null; version: string } & QueryResultRow
      >("SELECT status,lock_reason,version::text FROM trading_accounts WHERE id=$1 FOR UPDATE", [
        accountId,
      ]);
      const account = selected.rows[0];
      if (!account)
        throw new AccountOperationsError(
          "TRADING_ACCOUNT_NOT_FOUND",
          "Trading account was not found",
        );
      const previous = await transaction.query<
        { request_fingerprint: string; response_snapshot: unknown } & QueryResultRow
      >(
        "SELECT request_fingerprint,response_snapshot FROM idempotency_records WHERE scope='ADMIN_ACCOUNT_STATUS' AND idempotency_key=$1 FOR UPDATE",
        [key],
      );
      if (previous.rows[0]) {
        if (previous.rows[0].request_fingerprint !== fingerprint)
          throw new AccountOperationsError(
            "IDEMPOTENCY_KEY_CONFLICT",
            "Command key conflicts with its previous use",
          );
        await recordAdminAuditEvent(transaction, {
          after: { idempotentReplay: true, action, reason },
          actor: { id: context.actorId, role: context.actorRole },
        });
        return previous.rows[0].response_snapshot;
      }
      // PV-ROLLING-MODEL-002: apply any due lifecycle deadline first. A refusal is returned as a
      // sentinel (not thrown) so the terminalization this gate commits survives the refusal.
      const gate = await gateLifecycleForCommand(
        transaction,
        accountId,
        action === "LOCK" ? "ADMIN_LOCK" : "ADMIN_UNLOCK",
      );
      if (gate.kind === "BLOCKED")
        return new AccountOperationsError(
          "STATE_CONFLICT",
          gate.reason === "ACTIVE_HOLD"
            ? "An account lifecycle hold prevents unlock"
            : "The account lifecycle does not permit this operation",
        );
      if (
        action === "LOCK"
          ? account.status !== "ACTIVE"
          : account.status !== "LOCKED" || !account.lock_reason?.startsWith("ADMIN_LOCK:")
      )
        throw new AccountOperationsError(
          "STATE_CONFLICT",
          "Account is not eligible for this Admin lock operation",
        );
      if (action === "UNLOCK") {
        // PV-ROLLING-MODEL-002 M2: a quarantined legacy account has no lifecycle, so an unlock
        // would leave an ACTIVE account with no inactivity, expiry or billing authority. The
        // adoption row is immutable and the schema has no reviewed disposition that lifts a
        // quarantine, so the refusal is unconditional and writes nothing.
        const quarantined = await transaction.query(
          "SELECT 1 FROM account_lifecycle_adoptions WHERE trading_account_id=$1 AND disposition='QUARANTINED'",
          [accountId],
        );
        if (quarantined.rowCount !== 0)
          throw new AccountOperationsError(
            "ACCOUNT_LIFECYCLE_QUARANTINED",
            "A quarantined legacy account cannot be unlocked",
          );
        // Reactivation is refused while a shared risk hold is unresolved (C3).
        await assertNoPendingAccountRiskHold(transaction, accountId);
        const blocked = await transaction.query<{ blocked: boolean } & QueryResultRow>(
          `SELECT
          EXISTS (SELECT 1 FROM risk_breaches WHERE trading_account_id=$1 AND status<>'CORRECTED')
          OR EXISTS (SELECT 1 FROM challenge_phase_attempts WHERE trading_account_id=$1 AND status<>'ACTIVE')
          OR EXISTS (SELECT 1 FROM funded_account_instances i JOIN funded_accounts f ON f.id=i.funded_account_id WHERE i.trading_account_id=$1 AND (i.status<>'ACTIVE' OR f.status<>'ACTIVE')) AS blocked`,
          [accountId],
        );
        if (blocked.rows[0]?.blocked !== false)
          throw new AccountOperationsError(
            "STATE_CONFLICT",
            "An account lifecycle or breach lock prevents unlock",
          );
      }
      const status = action === "LOCK" ? "LOCKED" : "ACTIVE";
      const lockReason = action === "LOCK" ? `ADMIN_LOCK:${reason}` : null;
      const updated = await transaction.query<{ version: string } & QueryResultRow>(
        "UPDATE trading_accounts SET status=$2,lock_reason=$3,version=version+1,updated_at=$4 WHERE id=$1 RETURNING version::text",
        [accountId, status, lockReason, now],
      );
      const response = { accountId, status, lockReason, version: updated.rows[0]!.version };
      const eventType = action === "LOCK" ? "AdminAccountLocked" : "AdminAccountUnlocked";
      const payload = {
        tradingAccountId: accountId,
        oldStatus: account.status,
        status,
        reason,
        actorId: context.actorId,
        sessionId: context.sessionId,
        requestId: context.requestId,
        occurredAt: now.toISOString(),
      };
      await transaction.query(
        `INSERT INTO account_events(id,trading_account_id,sequence,event_type,payload,occurred_at,created_at)
        SELECT $1,$2,COALESCE(MAX(sequence),0)+1,$3,$4::jsonb,$5,$5 FROM account_events WHERE trading_account_id=$2`,
        [randomUUID(), accountId, eventType, JSON.stringify(payload), now],
      );
      await transaction.query(
        "INSERT INTO outbox_messages(id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count) VALUES($1,$2,'TradingAccount',$3,$4::jsonb,$5,$5,0)",
        [randomUUID(), eventType, accountId, JSON.stringify(payload), now],
      );
      await audit(transaction, context, {
        eventType,
        targetType: "TRADING_ACCOUNT",
        targetId: accountId,
        reason,
        before: account,
        after: response,
        occurredAt: now,
      });
      await transaction.query(
        "INSERT INTO idempotency_records(scope,idempotency_key,actor_type,actor_id,request_fingerprint,status,response_snapshot,created_at,updated_at) VALUES('ADMIN_ACCOUNT_STATUS',$1,'ADMIN',$2,$3,'COMPLETED',$4::jsonb,$5,$5)",
        [key, context.actorId, fingerprint, JSON.stringify(response), now],
      );
      return Object.freeze(response);
    });
    // Thrown only after the transaction committed, so a due terminalization is never rolled back.
    if (outcome instanceof AccountOperationsError) throw outcome;
    return outcome;
  }

  async list(filters: AccountListFilters) {
    const result = await this.clients.database.query<AccountListRow>(
      `WITH selected AS (
         ${ACCOUNT_SELECT}
          WHERE ($1::text IS NULL OR account.public_account_id ILIKE '%' || $1 || '%'
                 OR owner.email_normalized ILIKE '%' || lower($1) || '%'
                 OR account.id::text=$1)
            AND ($2::uuid IS NULL OR account.user_id=$2)
            AND ($3::text IS NULL OR account.purpose=$3)
            AND ($4::text IS NULL OR account.status=$4)
          ORDER BY account.created_at DESC,account.id DESC
          LIMIT $5 OFFSET $6
       )
       SELECT selected.*,
              (SELECT COUNT(*)::text FROM positions position
                WHERE position.trading_account_id=selected.id
                  AND position.status IN ('OPEN','CLOSING')) AS open_positions,
              (SELECT COUNT(*)::text FROM orders account_order
                WHERE account_order.trading_account_id=selected.id
                  AND account_order.status IN ('PENDING','ACCEPTED','TRIGGERED')) AS pending_orders,
              (SELECT COUNT(*)::text FROM trade_executions execution
                WHERE execution.trading_account_id=selected.id) AS execution_count
         FROM selected
        ORDER BY selected.created_at DESC,selected.id DESC`,
      [
        filters.query ?? null,
        filters.ownerId ?? null,
        filters.purpose ?? null,
        filters.status ?? null,
        filters.limit + 1,
        filters.offset,
      ],
    );
    const hasMore = result.rows.length > filters.limit;
    return Object.freeze({
      items: Object.freeze(
        result.rows.slice(0, filters.limit).map((row) =>
          Object.freeze({
            ...accountDto(row, this.#names),
            activity: Object.freeze({
              openPositions: row.open_positions,
              pendingOrders: row.pending_orders,
              executions: row.execution_count,
            }),
          }),
        ),
      ),
      pagination: Object.freeze({ limit: filters.limit, offset: filters.offset, hasMore }),
    });
  }

  async detail(accountId: string) {
    return withTransaction(this.clients.database.pool, async (transaction) => {
      await transaction.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY", []);
      return this.detailSnapshot(accountId, transaction);
    });
  }

  private async detailSnapshot(accountId: string, transaction: DatabaseTransaction) {
    const selected = await transaction.query<AccountRow>(`${ACCOUNT_SELECT} WHERE account.id=$1`, [
      accountId,
    ]);
    const account = selected.rows[0];
    if (account === undefined) {
      throw new AccountOperationsError(
        "TRADING_ACCOUNT_NOT_FOUND",
        "Trading account was not found",
      );
    }

    const captured = await transaction.query<
      {
        model_code: string;
        product_version: number;
        rule_version: number;
        profit_target_pct: string;
        daily_loss_percent: string;
        overall_loss_percent: string;
        consistency_percent: string | null;
      } & QueryResultRow
    >(
      `
      SELECT m.model_code,c.product_version,v.rule_version,p.profit_target_pct,v.daily_loss_percent,v.overall_loss_percent,v.consistency_percent
      FROM challenge_phase_attempts a JOIN challenge_phases p ON p.id=a.challenge_phase_id JOIN challenges c ON c.id=p.challenge_id
      LEFT JOIN challenge_models m ON m.id=c.challenge_model_id LEFT JOIN challenge_model_rule_versions v ON v.id=c.model_rule_version_id AND v.model_id=c.challenge_model_id
      WHERE a.trading_account_id=$1`,
      [accountId],
    );
    const snapshot =
      typeof account.rule_snapshot === "object" && account.rule_snapshot !== null
        ? (account.rule_snapshot as Record<string, unknown>)
        : {};
    const percent = (value: unknown) =>
      typeof value === "string" && /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) ? value : null;
    const purchased = captured.rows[0];
    const phases = Array.isArray(snapshot["phases"])
      ? (snapshot["phases"] as Record<string, unknown>[])
      : [];
    const purchasedRules = Object.freeze({
      accountSize: account.starting_balance,
      productVersion: purchased?.product_version ?? null,
      ruleVersion: purchased?.rule_version ?? account.rule_snapshot_version,
      product:
        purchased?.model_code ??
        (typeof snapshot["businessModel"] === "string"
          ? snapshot["businessModel"]
          : typeof snapshot["fundedMode"] === "string"
            ? snapshot["fundedMode"]
            : null),
      profitTarget:
        account.purpose === "FUNDED"
          ? null
          : percent(purchased?.profit_target_pct ?? phases[0]?.["profitTargetPercent"]),
      dailyDrawdown: percent(purchased?.daily_loss_percent ?? snapshot["dailyLossPercent"]),
      maxDrawdown: percent(
        purchased?.overall_loss_percent ??
          snapshot["overallLossPercent"] ??
          snapshot["maxDrawdownPercent"] ??
          snapshot["staticDrawdownPct"],
      ),
      consistency:
        account.purpose === "FUNDED"
          ? null
          : percent(purchased?.consistency_percent ?? snapshot["consistencyPercent"]),
    });
    const counts = await transaction.query<AccountDependencyCounts>(ACCOUNT_COUNTS, [accountId]);
    const challenge = await transaction.query<ChallengeRelationRow>(
      `SELECT attempt.id AS attempt_id,attempt.attempt_number,attempt.status AS attempt_status,
              phase.id AS phase_id,phase.phase_number,challenge.id AS challenge_id,
              challenge.status AS challenge_status
         FROM challenge_phase_attempts attempt
         JOIN challenge_phases phase ON phase.id=attempt.challenge_phase_id
         JOIN challenges challenge ON challenge.id=phase.challenge_id
        WHERE attempt.trading_account_id=$1`,
      [accountId],
    );
    const funded = await transaction.query<FundedRelationRow>(
      `SELECT instance.id AS instance_id,instance.instance_number,
              instance.status AS instance_status,funded.id AS funded_account_id,
              funded.public_account_id AS public_funded_account_id,
              funded.status AS funded_status,funded.mode
         FROM funded_account_instances instance
         JOIN funded_accounts funded ON funded.id=instance.funded_account_id
        WHERE instance.trading_account_id=$1`,
      [accountId],
    );
    const competitions = await transaction.query<CompetitionRelationRow>(
      `SELECT entry.id AS entry_id,entry.public_entry_id,entry.status AS entry_status,
              entry.participant_type,competition.id AS competition_id,
              competition.public_competition_id,competition.title,
              competition.status AS competition_status
         FROM competition_entries entry
         JOIN competitions competition ON competition.id=entry.competition_id
        WHERE entry.trading_account_id=$1
        ORDER BY entry.registered_at DESC`,
      [accountId],
    );
    const dailyRisk = await transaction.query<DailyRiskRow>(
      `SELECT broker_trading_day::text AS broker_trading_day,reference_balance,reference_equity,daily_reference,
              daily_floor,reference_source,captured_at,rule_snapshot_version
         FROM daily_risk_states WHERE trading_account_id=$1
        ORDER BY broker_trading_day DESC,captured_at DESC LIMIT 1`,
      [accountId],
    );
    const drawdown = await transaction.query<DrawdownRow>(
      `SELECT drawdown_type,highest_balance,reference_balance,current_floor,rule_percent,
              updated_at,version
         FROM drawdown_states WHERE trading_account_id=$1`,
      [accountId],
    );
    const orders = await transaction.query<OrderRow>(
      `SELECT id,client_command_id,order_type,side,symbol,requested_volume,requested_price,
              stop_loss,take_profit,status,created_at,filled_at,cancelled_at,rejected_at,
              rejection_code,version
         FROM orders WHERE trading_account_id=$1
        ORDER BY created_at DESC,id DESC LIMIT 50`,
      [accountId],
    );
    const positions = await transaction.query<PositionRow>(
      `SELECT id,symbol,side,initial_volume,open_volume,entry_price,stop_loss,take_profit,
              opened_at,closed_at,status,version
         FROM positions WHERE trading_account_id=$1
        ORDER BY opened_at DESC,id DESC LIMIT 50`,
      [accountId],
    );
    const executions = await transaction.query<ExecutionRow>(
      `SELECT id,order_id,position_id,execution_type,symbol,side,volume,execution_price,
              commission,swap,gross_realized_pnl,net_realized_pnl,executed_at,created_at
         FROM trade_executions WHERE trading_account_id=$1
        ORDER BY executed_at DESC,id DESC LIMIT 50`,
      [accountId],
    );
    const breaches = await transaction.query<BreachRow>(
      `SELECT id,profile_type,rule_type,threshold,reference_value,observed_balance,
              observed_equity,status,detected_at,finalized_at
         FROM risk_breaches WHERE trading_account_id=$1
        ORDER BY detected_at DESC,id DESC LIMIT 25`,
      [accountId],
    );
    const warnings = await transaction.query<WarningRow>(
      `SELECT id,warning_type,occurred_at,cleared_at
         FROM risk_warnings WHERE trading_account_id=$1
        ORDER BY occurred_at DESC,id DESC LIMIT 25`,
      [accountId],
    );
    const events = await transaction.query<AccountEventRow>(
      `SELECT id,sequence,event_type,occurred_at,created_at
         FROM account_events WHERE trading_account_id=$1
        ORDER BY sequence DESC LIMIT 50`,
      [accountId],
    );
    const audits = await transaction.query<AuditRow>(
      `SELECT event.id,event.event_type,event.success,event.metadata->>'reason' AS reason,
              event.created_at,event.principal_id AS actor_id,identity.display_name AS actor_name,
              identity.email_original AS actor_email
         FROM security_events event
         LEFT JOIN admin_identities identity ON identity.id=event.principal_id
        WHERE event.metadata #>> '{target,type}'='TRADING_ACCOUNT'
          AND event.metadata #>> '{target,id}'=$1
        ORDER BY event.created_at DESC,event.id DESC LIMIT 50`,
      [accountId],
    );

    const latestDaily = dailyRisk.rows[0];
    const drawdownState = drawdown.rows[0];
    const challengeRelation = challenge.rows[0];
    const fundedRelation = funded.rows[0];
    return Object.freeze({
      account: accountDto(account, this.#names),
      purchasedRules,
      counts: countRow(counts.rows[0]),
      relations: Object.freeze({
        challenge:
          challengeRelation === undefined
            ? null
            : Object.freeze({
                attemptId: challengeRelation.attempt_id,
                attemptNumber: challengeRelation.attempt_number,
                attemptStatus: challengeRelation.attempt_status,
                phaseId: challengeRelation.phase_id,
                phaseNumber: challengeRelation.phase_number,
                challengeId: challengeRelation.challenge_id,
                challengeStatus: challengeRelation.challenge_status,
              }),
        funded:
          fundedRelation === undefined
            ? null
            : Object.freeze({
                instanceId: fundedRelation.instance_id,
                instanceNumber: fundedRelation.instance_number,
                instanceStatus: fundedRelation.instance_status,
                fundedAccountId: fundedRelation.funded_account_id,
                publicFundedAccountId: fundedRelation.public_funded_account_id,
                fundedStatus: fundedRelation.funded_status,
                mode: fundedRelation.mode,
              }),
        competitions: Object.freeze(
          competitions.rows.map((row) =>
            Object.freeze({
              entryId: row.entry_id,
              publicEntryId: row.public_entry_id,
              entryStatus: row.entry_status,
              participantType: row.participant_type,
              competitionId: row.competition_id,
              publicCompetitionId: row.public_competition_id,
              title: row.title,
              competitionStatus: row.competition_status,
            }),
          ),
        ),
      }),
      risk: Object.freeze({
        daily:
          latestDaily === undefined
            ? null
            : Object.freeze({
                brokerTradingDay:
                  latestDaily.broker_trading_day instanceof Date
                    ? latestDaily.broker_trading_day.toISOString().slice(0, 10)
                    : latestDaily.broker_trading_day,
                referenceBalance: latestDaily.reference_balance,
                referenceEquity: latestDaily.reference_equity,
                dailyReference: latestDaily.daily_reference,
                dailyFloor: latestDaily.daily_floor,
                referenceSource: latestDaily.reference_source,
                capturedAt: latestDaily.captured_at.toISOString(),
                ruleSnapshotVersion: latestDaily.rule_snapshot_version,
              }),
        drawdown:
          drawdownState === undefined
            ? null
            : Object.freeze({
                type: drawdownState.drawdown_type,
                highestBalance: drawdownState.highest_balance,
                referenceBalance: drawdownState.reference_balance,
                currentFloor: drawdownState.current_floor,
                rulePercent: drawdownState.rule_percent,
                updatedAt: drawdownState.updated_at.toISOString(),
                version: drawdownState.version.toString(),
              }),
        breaches: Object.freeze(
          breaches.rows.map((row) =>
            Object.freeze({
              id: row.id,
              profileType: row.profile_type,
              ruleType: row.rule_type,
              threshold: row.threshold,
              referenceValue: row.reference_value,
              observedBalance: row.observed_balance,
              observedEquity: row.observed_equity,
              status: row.status,
              detectedAt: row.detected_at.toISOString(),
              finalizedAt: iso(row.finalized_at),
            }),
          ),
        ),
        warnings: Object.freeze(
          warnings.rows.map((row) =>
            Object.freeze({
              id: row.id,
              warningType: row.warning_type,
              occurredAt: row.occurred_at.toISOString(),
              clearedAt: iso(row.cleared_at),
            }),
          ),
        ),
      }),
      orders: Object.freeze(
        orders.rows.map((row) =>
          Object.freeze({
            id: row.id,
            clientCommandId: row.client_command_id,
            type: row.order_type,
            side: row.side,
            symbol: row.symbol,
            requestedVolume: row.requested_volume,
            requestedPrice: row.requested_price,
            stopLoss: row.stop_loss,
            takeProfit: row.take_profit,
            status: row.status,
            createdAt: row.created_at.toISOString(),
            filledAt: iso(row.filled_at),
            cancelledAt: iso(row.cancelled_at),
            rejectedAt: iso(row.rejected_at),
            rejectionCode: row.rejection_code,
            version: row.version.toString(),
          }),
        ),
      ),
      positions: Object.freeze(
        positions.rows.map((row) =>
          Object.freeze({
            id: row.id,
            symbol: row.symbol,
            side: row.side,
            initialVolume: row.initial_volume,
            openVolume: row.open_volume,
            entryPrice: row.entry_price,
            stopLoss: row.stop_loss,
            takeProfit: row.take_profit,
            openedAt: row.opened_at.toISOString(),
            closedAt: iso(row.closed_at),
            status: row.status,
            version: row.version.toString(),
          }),
        ),
      ),
      executions: Object.freeze(
        executions.rows.map((row) =>
          Object.freeze({
            id: row.id,
            orderId: row.order_id,
            positionId: row.position_id,
            type: row.execution_type,
            symbol: row.symbol,
            side: row.side,
            volume: row.volume,
            price: row.execution_price,
            commission: row.commission,
            swap: row.swap,
            grossRealizedPnl: row.gross_realized_pnl,
            netRealizedPnl: row.net_realized_pnl,
            executedAt: row.executed_at.toISOString(),
            createdAt: row.created_at.toISOString(),
          }),
        ),
      ),
      events: Object.freeze(
        events.rows.map((row) =>
          Object.freeze({
            id: row.id,
            sequence: row.sequence.toString(),
            type: row.event_type,
            occurredAt: row.occurred_at.toISOString(),
            createdAt: row.created_at.toISOString(),
          }),
        ),
      ),
      audit: Object.freeze(
        audits.rows.map((row) =>
          Object.freeze({
            id: row.id,
            eventType: row.event_type,
            success: row.success,
            reason: row.reason,
            createdAt: row.created_at.toISOString(),
            actor: Object.freeze({
              id: row.actor_id,
              name: row.actor_name,
              email: row.actor_email,
            }),
          }),
        ),
      ),
      limits: Object.freeze({
        orders: 50,
        positions: 50,
        executions: 50,
        breaches: 25,
        warnings: 25,
        events: 50,
        audit: 50,
      }),
    });
  }

  async deletionPreview(accountId: string, context: AdminActionContext, reason: string) {
    return withTransaction(this.clients.database.pool, async (transaction) => {
      await transaction.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ", []);
      const selected = await transaction.query<AccountRow>(
        `${ACCOUNT_SELECT} WHERE account.id=$1 FOR SHARE OF account`,
        [accountId],
      );
      const account = selected.rows[0];
      if (account === undefined) {
        throw new AccountOperationsError(
          "TRADING_ACCOUNT_NOT_FOUND",
          "Trading account was not found",
        );
      }
      const counts = countRow(
        (await transaction.query<AccountDependencyCounts>(ACCOUNT_COUNTS, [accountId])).rows[0],
      );
      const classification = classifyDeletionPreview(account, counts);
      const preview = Object.freeze({
        entity: Object.freeze({
          type: "TRADING_ACCOUNT" as const,
          id: account.id,
          publicAccountId: account.public_account_id,
          status: account.status,
          version: account.version.toString(),
        }),
        canHardDelete: classification.hardDeleteAllowed,
        hardDeleteAllowed: classification.hardDeleteAllowed,
        blockingDependencies: classification.blockingDependencies,
        financialHistory: classification.financialHistory,
        tradingHistory: classification.tradingHistory,
        auditHistory: classification.auditHistory,
        openTradingState: classification.openTradingState,
        alternativeAction: classification.recommendedAction,
        recommendedAction: classification.recommendedAction,
        executionSupported: false,
        executionRequirements: Object.freeze({
          role: "SUPER_ADMIN" as const,
          reauthentication: true,
          reason: true,
          typedConfirmation: account.public_account_id,
          audit: true,
        }),
        previewOnly: true,
        asOf: new Date().toISOString(),
      });
      await audit(transaction, context, {
        eventType: "TRADING_ACCOUNT_DELETE_PREVIEWED",
        targetType: "TRADING_ACCOUNT",
        targetId: account.id,
        reason,
        before: Object.freeze({ status: account.status, version: account.version.toString() }),
        after: Object.freeze({
          hardDeleteAllowed: preview.hardDeleteAllowed,
          recommendedAction: preview.recommendedAction,
          blockingDependencies: preview.blockingDependencies,
          previewOnly: true,
        }),
        occurredAt: new Date(),
      });
      return preview;
    });
  }
}
