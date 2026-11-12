import type { DatabaseClient } from "../client/index.js";
import type { DatabaseTransaction } from "../transactions/index.js";
import { withTransaction } from "../transactions/index.js";

export type FundedNewsCode =
  "NEWS_RESTRICTED" | "NEWS_CALENDAR_UNAVAILABLE" | "NEWS_LIQUIDATION_PENDING";
export async function fundedNewsEntryCode(
  tx: Pick<DatabaseTransaction, "query">,
  accountId: string,
): Promise<FundedNewsCode | null> {
  return (
    await tx.query<{ code: FundedNewsCode | null }>(
      "SELECT public.funded_news_entry_code($1) AS code",
      [accountId],
    )
  ).rows[0]!.code;
}

/** Account-first discovery. Each account commits its own restriction and intents
 * before any asynchronous execution; one failed account cannot roll back peers. */
export async function discoverFundedNewsAccounts(
  database: DatabaseClient,
): Promise<readonly string[]> {
  const rows = await database.query<{ id: string }>(
    // Set-based (PF-05): read the clock once and materialize the due revisions once, then probe
    // accounts. The predicates are those of funded_news_account_obligations, evaluated per
    // account against the shared set instead of re-running funded_news_due_revisions per account.
    `WITH observed AS MATERIALIZED (SELECT public.prop_venturas_risk_now() AS at),
    due AS MATERIALIZED (SELECT r.* FROM observed o, public.funded_news_due_revisions(o.at) r)
    SELECT t.id FROM trading_accounts t WHERE t.purpose='FUNDED' AND (
    EXISTS(SELECT 1 FROM funded_news_restrictions n WHERE n.trading_account_id=t.id AND n.state='LOCKED') OR
    EXISTS(SELECT 1 FROM due r WHERE
      EXISTS(SELECT 1 FROM public.positions p WHERE p.trading_account_id=t.id
        AND public.funded_news_revision_position_due(p.id,t.id,r.id))
      OR EXISTS(SELECT 1 FROM public.orders o WHERE o.trading_account_id=t.id
        AND o.status IN ('PENDING','ACCEPTED','TRIGGERED') AND public.funded_news_order_due(o.id,r.id)))
    ) ORDER BY t.id`,
    [],
  );
  return rows.rows.map((r) => r.id);
}
export async function planFundedNewsAccount(
  database: DatabaseClient,
  accountId: string,
): Promise<void> {
  await withTransaction(database.pool, async (tx) => {
    const account = await tx.query<{ purpose: string }>(
      "SELECT purpose FROM trading_accounts WHERE id=$1 FOR UPDATE",
      [accountId],
    );
    if (account.rows[0]?.purpose !== "FUNDED") return;
    await tx.query("SELECT pg_advisory_xact_lock_shared(hashtext('funded-news-calendar'))", []);
    await tx.query(
      `INSERT INTO funded_news_restrictions(id,trading_account_id,revision_id,discovered_at)
      SELECT gen_random_uuid(),$1,r.id,public.prop_venturas_risk_now()
      FROM public.funded_news_account_obligations($1,public.prop_venturas_risk_now()) r
      ON CONFLICT(trading_account_id,revision_id) DO NOTHING`,
      [accountId],
    );
    // Also capture in-flight exposure that committed immediately before the
    // restriction acquired the account lock. No entries can pass its DB guard.
    await tx.query(
      `INSERT INTO funded_news_intents(id,restriction_id,position_id,available_at)
      SELECT gen_random_uuid(),n.id,p.id,public.prop_venturas_risk_now() FROM funded_news_restrictions n JOIN economic_event_revisions r ON r.id=n.revision_id
      JOIN positions p ON p.trading_account_id=n.trading_account_id AND public.funded_news_revision_position_due(p.id,n.trading_account_id,r.id)
      WHERE n.trading_account_id=$1 AND n.state='LOCKED' ON CONFLICT(restriction_id,position_id) DO NOTHING`,
      [accountId],
    );
    await tx.query(
      `INSERT INTO funded_news_intents(id,restriction_id,order_id,available_at)
      SELECT gen_random_uuid(),n.id,o.id,public.prop_venturas_risk_now() FROM funded_news_restrictions n JOIN economic_event_revisions r ON r.id=n.revision_id
      JOIN orders o ON o.trading_account_id=n.trading_account_id AND o.status IN ('PENDING','ACCEPTED','TRIGGERED') AND public.funded_news_order_due(o.id,r.id)
      WHERE n.trading_account_id=$1 AND n.state='LOCKED' ON CONFLICT(restriction_id,order_id) DO NOTHING`,
      [accountId],
    );
    await reconcileFundedNews(tx, accountId);
  });
}
async function reconcileFundedNews(tx: Pick<DatabaseTransaction, "query">, accountId: string) {
  await tx.query(
    `UPDATE funded_news_attempts a SET outcome='SETTLED',evidence=COALESCE(a.evidence,'{}'::jsonb)||jsonb_build_object('executionId',e.id,'executedAt',e.executed_at,'providerTimestamp',e.provider_timestamp,'executionPrice',e.execution_price::text,'recoveredFromLedger',true)
    FROM funded_news_intents i,funded_news_restrictions n,trade_executions e
    WHERE a.intent_id=i.id AND i.restriction_id=n.id AND n.trading_account_id=$1 AND e.trading_account_id=$1 AND e.position_id=i.position_id AND e.provider_reference=a.command_id AND e.close_reason='NEWS_WINDOW' AND a.outcome<>'SETTLED'`,
    [accountId],
  );
  await tx.query(
    `UPDATE funded_news_intents i SET state='COMPLETED',completed_at=public.prop_venturas_risk_now(),last_error=NULL,evidence=COALESCE(i.evidence,'{}'::jsonb)||jsonb_build_object('terminalStateVerified',true)
    FROM funded_news_restrictions n WHERE i.restriction_id=n.id AND n.trading_account_id=$1 AND i.state='PENDING' AND (
    EXISTS(SELECT 1 FROM positions p WHERE p.id=i.position_id AND p.trading_account_id=$1 AND p.status='CLOSED') OR
    EXISTS(SELECT 1 FROM orders o WHERE o.id=i.order_id AND o.trading_account_id=$1 AND o.status IN ('CANCELLED','REJECTED','FILLED')))`,
    [accountId],
  );
}
/** Caller has reconciled the serialized Engine account from durable truth. The
 * account remains entry locked if reconciliation, flatness or cancellation fails. */
export async function completeFundedNewsAccount(
  database: DatabaseClient,
  accountId: string,
): Promise<void> {
  await withTransaction(database.pool, async (tx) => {
    await tx.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [accountId]);
    await tx.query(
      `UPDATE funded_news_restrictions n SET state='COMPLETED',completed_at=public.prop_venturas_risk_now()
    WHERE n.trading_account_id=$1 AND n.state='LOCKED' AND NOT EXISTS(SELECT 1 FROM funded_news_intents i WHERE i.restriction_id=n.id AND i.state<>'COMPLETED')
    AND NOT EXISTS(SELECT 1 FROM positions WHERE trading_account_id=$1 AND status IN ('OPEN','CLOSING'))
    AND NOT EXISTS(SELECT 1 FROM orders WHERE trading_account_id=$1 AND status IN ('PENDING','ACCEPTED','TRIGGERED'))`,
      [accountId],
    );
  });
}

export interface FundedNewsIntent extends Record<string, unknown> {
  id: string;
  order_id: string | null;
  position_id: string | null;
}
export async function pendingFundedNewsIntents(
  database: DatabaseClient,
  accountId: string,
): Promise<readonly FundedNewsIntent[]> {
  return (
    await database.query<FundedNewsIntent>(
      `SELECT i.* FROM funded_news_intents i JOIN funded_news_restrictions n ON n.id=i.restriction_id
 WHERE n.trading_account_id=$1 AND n.state='LOCKED' AND i.state='PENDING' AND i.available_at<=public.prop_venturas_risk_now() ORDER BY i.order_id NULLS LAST,i.id LIMIT 100`,
      [accountId],
    )
  ).rows;
}
export async function retryFundedNewsIntent(
  database: DatabaseClient,
  id: string,
  code: string | null,
) {
  await database.query(
    `UPDATE funded_news_intents SET attempts=attempts+1,last_error=$2,evidence=COALESCE(evidence,'{}'::jsonb)||jsonb_build_object('lastAttemptAt',public.prop_venturas_risk_now(),'lastError',$2::text),available_at=public.prop_venturas_risk_now()+interval '5 seconds' WHERE id=$1 AND state='PENDING'`,
    [id, code],
  );
}
