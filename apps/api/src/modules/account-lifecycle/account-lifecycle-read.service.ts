import { Inject, Injectable } from "@nestjs/common";
import {
  accountLifecycleBatchSchema,
  accountLifecycleResultSchema,
  supportSafeLifecycleListSchema,
  type AccountLifecycleBatch,
  type AccountLifecycleResult,
  type SupportLifecycleAssistance,
  type SupportSafeLifecycle,
  type SupportSafeLifecycleList,
  type SupportSafeLifecycleResult,
} from "@propfirm/contracts/account-lifecycle";
import {
  readDatabaseRiskNow,
  withTransaction,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";

interface ReadRow extends QueryResultRow {
  public_account_id: string;
  purpose: string;
  quarantined: boolean;
  rolling_subscription: boolean;
  mapped: boolean;
  subscription_valid: boolean;
  view: unknown;
}

// One bounded batch and one snapshot. No authority locks, expiry materialization or event writes.
// Scope/owner matches are repeated on the subscription: a legacy shared row is never entitlement.
const READ_SQL = `
SELECT a.public_account_id,a.purpose,
       COALESCE(ad.disposition='QUARANTINED',false) AS quarantined,
       s.scope IS NOT NULL AS rolling_subscription,
       l.id IS NOT NULL AS mapped,
       s.scope=l.scope AND s.user_id=a.user_id AND
         ((l.scope='EVALUATION' AND s.funded_account_id IS NULL) OR
          (l.scope='FUNDED' AND s.evaluation_challenge_id IS NULL)) AS subscription_valid,
       jsonb_build_object(
         'accountId',a.id,'lifecycleId',l.id,'version',l.version::text,'serverNow',to_char($3::timestamptz AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
         'activatedAt',l.activated_at,'state',l.state,
         'subscription',jsonb_build_object(
           'id',s.id,'paidThrough',s.paid_through,
           'unpaidTerminationAt',s.paid_through + interval '240 hours',
           'coverage',CASE WHEN l.state IN ('COMPLETED','PERMANENTLY_CLOSED') THEN 'ENDED'
             WHEN s.paid_through IS NULL THEN 'PENDING'
             WHEN s.paid_through > $3::timestamptz THEN 'ACTIVE' ELSE 'EXPIRED' END,
           'weeklyPrice',price.unit_price::text,'currency','USD',
           'purchasableWeeks','[]'::jsonb,'canRenew',false,
           'blockedReasons',jsonb_build_array('ACCOUNT_LIFECYCLE_UNAVAILABLE')),
         'inactivity',jsonb_build_object(
           'lastQualifyingActivityAt',l.last_qualifying_activity_at,
           'lastQualifyingActivityKind',activity.event_kind,
           'deadlineAt',l.inactivity_deadline_at,'durationSeconds',864000),
         'holds',COALESCE(holds.items,'[]'::jsonb),
         'liquidation',jsonb_build_object('required',intent.state IS NOT NULL,
           'state',intent.state,'reason',intent.cause),
         'permissions',jsonb_build_object('canOpenExposure',false,'canRequestPayout',false),
         'terminal',CASE WHEN l.state='PERMANENTLY_CLOSED' THEN jsonb_build_object(
           'effectiveAt',l.terminal_effective_at,'reason',l.terminal_reasons[1],
           'reasons',l.terminal_reasons) ELSE NULL END
       ) AS view
  FROM trading_accounts a
  LEFT JOIN account_lifecycle_accounts mapping ON mapping.trading_account_id=a.id
  LEFT JOIN account_lifecycles l ON l.id=mapping.lifecycle_id
  LEFT JOIN account_lifecycle_adoptions ad ON ad.trading_account_id=a.id
  LEFT JOIN challenge_phase_attempts attempt ON attempt.trading_account_id=a.id
  LEFT JOIN challenge_phases phase ON phase.id=attempt.challenge_phase_id
  LEFT JOIN funded_account_instances fi ON fi.trading_account_id=a.id
  LEFT JOIN weekly_subscriptions s ON
    (s.evaluation_challenge_id=COALESCE(l.challenge_id,phase.challenge_id) AND s.funded_account_id IS NULL)
    OR (s.funded_account_id=COALESCE(l.funded_account_id,fi.funded_account_id) AND s.evaluation_challenge_id IS NULL)
  LEFT JOIN LATERAL (
    SELECT p.unit_price FROM subscription_price_versions p
     WHERE p.plan=s.plan AND p.account_size=s.account_size AND p.status='PUBLISHED'
       AND p.effective_from <= $3::timestamptz ORDER BY p.version DESC LIMIT 1
  ) price ON true
  LEFT JOIN account_activity_events activity ON activity.id=l.last_qualifying_activity_event_id
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object('reason',h.reason,'since',h.created_at,
                     'sourceId',h.source_operation_key) ORDER BY h.created_at,h.id) AS items
      FROM account_lifecycle_holds h WHERE h.lifecycle_id=l.id AND h.status='ACTIVE'
  ) holds ON true
  LEFT JOIN LATERAL (
    SELECT i.state,i.cause FROM account_liquidation_intents i
     WHERE i.lifecycle_id=l.id AND i.state<>'RECONCILED'
     ORDER BY CASE i.cause WHEN 'ACCOUNT_TERMINATION' THEN 0 ELSE 1 END,i.required_at,i.id LIMIT 1
  ) intent ON true
 WHERE ($1::uuid IS NULL OR a.user_id=$1::uuid)
   AND (($2::text[] IS NOT NULL AND a.public_account_id=ANY($2::text[])) OR a.id=$4::uuid)
 ORDER BY a.public_account_id`;

function notFound(): Error {
  return Object.assign(new Error("TRADING_ACCOUNT_NOT_FOUND"), {
    code: "TRADING_ACCOUNT_NOT_FOUND",
  });
}

/** Read-only composition. Sale and trading permissions stay unavailable until Phase 9 cutover. */
@Injectable()
export class AccountLifecycleReadService {
  constructor(@Inject(RuntimeClients) private readonly clients: RuntimeClients) {}

  async readOwned(userId: string, publicAccountId: string): Promise<AccountLifecycleResult> {
    const batch = await this.readOwnedMany(userId, [publicAccountId]);
    return batch.accounts[0]!.result;
  }

  readOwnedMany(
    userId: string,
    publicAccountIds: readonly string[],
  ): Promise<AccountLifecycleBatch> {
    if (
      !publicAccountIds.length ||
      publicAccountIds.length > 100 ||
      new Set(publicAccountIds).size !== publicAccountIds.length
    )
      throw Object.assign(new Error("ACCOUNT_LIFECYCLE_BATCH_INVALID"), {
        code: "VALIDATION_ERROR",
      });
    return this.read(userId, publicAccountIds, null);
  }

  /** Caller authenticates Admin and enforces ACCOUNT_OPERATIONS_READ. */
  async readAdmin(accountId: string): Promise<AccountLifecycleResult> {
    const batch = await this.read(null, null, accountId);
    return batch.accounts[0]!.result;
  }

  private read(
    userId: string | null,
    publicIds: readonly string[] | null,
    accountId: string | null,
  ) {
    return withTransaction(this.clients.database.pool, async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY", []);
      const now = await readDatabaseRiskNow(tx);
      const rows = (await tx.query<ReadRow>(READ_SQL, [userId, publicIds, now.text, accountId]))
        .rows;
      if (rows.length !== (publicIds?.length ?? 1)) throw notFound();
      const accounts = rows.map((row) => ({
        publicAccountId: row.public_account_id,
        result: classify(row),
      }));
      // Preserve requested order without leaking any account omitted by the ownership predicate.
      if (publicIds)
        accounts.sort(
          (a, b) => publicIds.indexOf(a.publicAccountId) - publicIds.indexOf(b.publicAccountId),
        );
      return accountLifecycleBatchSchema.parse({ asOf: now.text, accounts });
    });
  }

  /**
   * Support-safe page of a ticket customer's accounts: reasons, coverage, deadlines, liquidation
   * state and the next explainable assistance only. The caller has already established the
   * `context.user.read` right and the ticket's visibility; nothing here grants a mutation. One
   * snapshot, forward cursor pagination by public account ID, bounded page size.
   */
  async readSupport(
    ticketUserId: string,
    options: { limit?: number; cursor?: string | null } = {},
  ): Promise<SupportSafeLifecycleList> {
    const limit = Math.min(Math.max(options.limit ?? 25, 1), 100);
    const after = decodeCursor(options.cursor ?? null);
    return withTransaction(this.clients.database.pool, async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY", []);
      const now = await readDatabaseRiskNow(tx);
      const page = (
        await tx.query<{ public_account_id: string }>(
          `SELECT public_account_id FROM trading_accounts WHERE user_id=$1 AND ($2::text IS NULL OR public_account_id>$2)
          ORDER BY public_account_id LIMIT $3`,
          [ticketUserId, after, limit + 1],
        )
      ).rows.map((r) => r.public_account_id);
      const ids = page.slice(0, limit);
      const rows = ids.length === 0 ? [] : await supportRows(tx, ticketUserId, ids, now.text);
      return supportSafeLifecycleListSchema.parse({
        asOf: now.text,
        items: rows.map((row) => ({
          publicAccountId: row.public_account_id,
          accountLabel: `${PURPOSE_LABEL[row.purpose] ?? "Account"} ${row.public_account_id}`.slice(
            0,
            120,
          ),
          result: toSupportSafe(classify(row)),
        })),
        nextCursor: page.length > limit ? encodeCursor(ids[ids.length - 1]!) : null,
      });
    });
  }
}

const PURPOSE_LABEL: Record<string, string> = {
  CHALLENGE: "Evaluation",
  FUNDED: "Funded",
  COMPETITION: "Competition",
};

async function supportRows(
  tx: DatabaseTransaction,
  userId: string,
  ids: readonly string[],
  now: string,
) {
  return (await tx.query<ReadRow>(READ_SQL, [userId, ids, now, null])).rows;
}

function encodeCursor(id: string): string {
  return Buffer.from(id, "utf8").toString("base64url");
}
function decodeCursor(cursor: string | null): string | null {
  if (cursor === null) return null;
  const id = Buffer.from(cursor, "base64url").toString("utf8");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id) || encodeCursor(id) !== cursor)
    throw Object.assign(new Error("SUPPORT_CURSOR_INVALID"), { code: "VALIDATION_ERROR" });
  return id;
}

function classify(row: ReadRow): AccountLifecycleResult {
  if (row.purpose === "COMPETITION") return { model: "NOT_APPLICABLE", lifecycle: null };
  if (
    row.quarantined ||
    (!row.mapped && row.rolling_subscription) ||
    (row.mapped && row.subscription_valid !== true)
  )
    return { model: "UNAVAILABLE", lifecycle: null };
  if (!row.mapped) return { model: "LEGACY", lifecycle: null };
  const parsed = accountLifecycleResultSchema.safeParse({ model: "ROLLING", lifecycle: row.view });
  return parsed.success ? parsed.data : { model: "UNAVAILABLE", lifecycle: null };
}

function assistanceOf(
  view: Extract<AccountLifecycleResult, { model: "ROLLING" }>["lifecycle"],
): SupportLifecycleAssistance {
  if (view.terminal !== null) return "EXPLAIN_TERMINATION";
  if (view.liquidation.required) return "EXPLAIN_LIQUIDATION";
  if (view.holds.some((h) => h.reason !== "SUBSCRIPTION_EXPIRY")) return "ESCALATE_TO_ADMIN";
  if (view.holds.length > 0) return "EXPLAIN_HOLD";
  if (view.subscription.coverage === "EXPIRED" || view.subscription.coverage === "PENDING")
    return "EXPLAIN_RENEWAL";
  return "NONE";
}

/** Drops permissions, hold source IDs, internal identifiers and prices; keeps explanations only. */
function toSupportSafe(result: AccountLifecycleResult): SupportSafeLifecycleResult {
  if (result.model !== "ROLLING") return { model: result.model, lifecycle: null };
  const v = result.lifecycle;
  const lifecycle: SupportSafeLifecycle = {
    state: v.state,
    coverage: v.subscription.coverage,
    paidThrough: v.subscription.paidThrough,
    unpaidTerminationAt: v.subscription.unpaidTerminationAt,
    inactivityDeadlineAt: v.inactivity.deadlineAt,
    lastQualifyingActivityAt: v.inactivity.lastQualifyingActivityAt,
    holdReasons: v.holds.map((h) => h.reason),
    liquidation: {
      required: v.liquidation.required,
      state: v.liquidation.state,
      reason: v.liquidation.reason,
    },
    terminal:
      v.terminal === null
        ? null
        : { effectiveAt: v.terminal.effectiveAt, reasons: v.terminal.reasons },
    nextAssistance: assistanceOf(v),
  };
  return { model: "ROLLING", lifecycle };
}
