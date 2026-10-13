import { randomUUID } from "node:crypto";
import type { QueryResultRow } from "pg";
import type { DatabaseClient } from "../client/index.js";
import { withTransaction } from "../transactions/index.js";
import {
  validateInstrumentSchedule,
  type InstrumentSessionSchedule,
} from "./market-session-authority.js";

/** Durable discovery is shared by Worker and Engine. No execution/pricing here. */
export async function planFridayClosures(database: DatabaseClient): Promise<number> {
  return withTransaction(database.pool, async (tx) => {
    const gate = await tx.query<{ acquired: boolean } & QueryResultRow>(
      "SELECT pg_try_advisory_xact_lock(hashtext('friday-close-planner')) AS acquired",
      [],
    );
    if (!gate.rows[0]?.acquired) return 0;
    const schedules = await tx.query<
      { id: string; symbol: string; document: InstrumentSessionSchedule } & QueryResultRow
    >(
      "SELECT DISTINCT ON(symbol) id,symbol,document FROM instrument_session_schedules ORDER BY symbol,verified_at DESC,id DESC",
      [],
    );
    const discoveredAt = (
      await tx.query<{ at: Date } & QueryResultRow>("SELECT public.pipzora_risk_now() AS at", [])
    ).rows[0]!.at;
    const deadlines = schedules.rows
      .flatMap((schedule) => {
        try {
          validateInstrumentSchedule(schedule.document);
        } catch {
          return [];
        }
        return schedule.document.sessions
          .filter(
            (session) =>
              session.fridayClose &&
              new Date(session.closesAt).getTime() - 900000 <= discoveredAt.getTime(),
          )
          .map((session) => ({
            schedule,
            close: new Date(session.closesAt),
            cutoff: new Date(new Date(session.closesAt).getTime() - 900000),
          }));
      })
      .sort((a, b) => {
        const aLive = a.close > discoveredAt,
          bLive = b.close > discoveredAt;
        return aLive !== bLive ? (aLive ? -1 : 1) : a.close.getTime() - b.close.getTime();
      });
    const plans: {
      scheduleId: string;
      symbol: string;
      close: Date;
      cutoff: Date;
      ids: string[];
    }[] = [];
    const accounts = new Set<string>();
    let remaining = 500;
    // Discover non-lockingly, then acquire ALL financial parents in UUID order
    // before INSERT's implicit position/account foreign-key locks. Per-symbol
    // insertion without these parents would invert a concurrent manual close.
    for (const deadline of deadlines) {
      if (!remaining) break;
      const positions = await tx.query<{ id: string; trading_account_id: string } & QueryResultRow>(
        `SELECT p.id,p.trading_account_id FROM positions p WHERE p.symbol=$1 AND p.status IN ('OPEN','CLOSING') AND p.opened_at<$2 AND NOT EXISTS(SELECT 1 FROM friday_close_intents i WHERE i.position_id=p.id AND i.mandatory_close_at=$3) ORDER BY p.trading_account_id,p.id LIMIT $4`,
        [deadline.schedule.symbol, deadline.close, deadline.cutoff, remaining],
      );
      for (const p of positions.rows) accounts.add(p.trading_account_id);
      plans.push({
        scheduleId: deadline.schedule.id,
        symbol: deadline.schedule.symbol,
        close: deadline.close,
        cutoff: deadline.cutoff,
        ids: positions.rows.map((p) => p.id),
      });
      remaining -= positions.rows.length;
    }
    const locked = [...accounts].sort();
    for (const id of locked)
      await tx.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [id]);
    const now = (
      await tx.query<{ at: Date } & QueryResultRow>("SELECT public.pipzora_risk_now() AS at", [])
    ).rows[0]!.at;
    let count = 0;
    for (const plan of plans) {
      if (!plan.ids.length) continue;
      const inserted = await tx.query(
        `INSERT INTO friday_close_intents(id,position_id,trading_account_id,schedule_id,symbol,mandatory_close_at,market_close_at,state,available_at)
    SELECT gen_random_uuid(),p.id,p.trading_account_id,$1::uuid,$2::text,$3::timestamptz,$4::timestamptz,CASE WHEN $4::timestamptz<=$5::timestamptz THEN 'UNRESOLVED' ELSE 'PENDING' END,$5::timestamptz FROM positions p
    WHERE p.id=ANY($6::uuid[]) AND p.trading_account_id=ANY($7::uuid[]) AND p.symbol=$2 AND p.status IN ('OPEN','CLOSING') AND p.opened_at<$4
    ON CONFLICT(position_id,mandatory_close_at) DO NOTHING`,
        [plan.scheduleId, plan.symbol, plan.cutoff, plan.close, now, plan.ids, locked],
      );
      count += inserted.rowCount ?? 0;
    }
    await tx.query(
      `UPDATE friday_close_attempts a SET outcome='SETTLED',evidence=jsonb_build_object('executionId',e.id,'closedVolume',e.volume::text,'recoveredFromLedger',true)
    FROM friday_close_intents i,trade_executions e WHERE a.intent_id=i.id AND e.trading_account_id=i.trading_account_id AND e.position_id=i.position_id AND e.provider_reference=a.command_id AND e.close_reason='FRIDAY_SESSION_CLOSE' AND a.outcome<>'SETTLED'`,
      [],
    );
    await tx.query(
      `UPDATE friday_close_intents i SET state='CLOSED',lease_token=NULL,lease_until=NULL,updated_at=$1 WHERE i.state<>'CLOSED' AND EXISTS(SELECT 1 FROM positions p WHERE p.id=i.position_id AND p.status='CLOSED')`,
      [now],
    );
    await tx.query(
      `UPDATE friday_close_intents SET state='UNRESOLVED',last_error=COALESCE(last_error,'MARKET_CLOSED'),lease_token=NULL,lease_until=NULL,updated_at=$1 WHERE market_close_at<=$1 AND state IN ('PENDING','PROCESSING') AND (lease_until IS NULL OR lease_until<=$1)`,
      [now],
    );
    return count;
  });
}
export interface FridayIntent extends QueryResultRow {
  id: string;
  position_id: string;
  trading_account_id: string;
  symbol: string;
  market_close_at: Date;
  lease_token: string;
  attempts: number;
}
export async function claimFridayClose(
  database: DatabaseClient,
): Promise<FridayIntent | undefined> {
  const token = randomUUID();
  const result = await database.query<FridayIntent>(
    `WITH candidate AS (
    SELECT id FROM friday_close_intents WHERE mandatory_close_at<=public.pipzora_risk_now() AND market_close_at>public.pipzora_risk_now() AND available_at<=public.pipzora_risk_now()
      AND (state='PENDING' OR (state='PROCESSING' AND lease_until<=public.pipzora_risk_now())) ORDER BY mandatory_close_at,id LIMIT 1 FOR UPDATE SKIP LOCKED)
    UPDATE friday_close_intents i SET state='PROCESSING',lease_token=$1,lease_until=public.pipzora_risk_now()+interval '30 seconds',attempts=attempts+1,updated_at=public.pipzora_risk_now()
    FROM candidate WHERE i.id=candidate.id RETURNING i.*`,
    [token],
  );
  return result.rows[0];
}
export async function finishFridayClose(
  database: DatabaseClient,
  intent: FridayIntent,
  error: string | null,
): Promise<void> {
  await database.query(
    `UPDATE friday_close_intents i SET state=CASE WHEN p.status='CLOSED' THEN 'CLOSED' WHEN public.pipzora_risk_now()>=i.market_close_at THEN 'UNRESOLVED' ELSE 'PENDING' END,
    last_error=$3,available_at=public.pipzora_risk_now()+interval '5 seconds',lease_token=NULL,lease_until=NULL,updated_at=public.pipzora_risk_now()
    FROM positions p WHERE i.position_id=p.id AND i.id=$1 AND i.lease_token=$2`,
    [intent.id, intent.lease_token, error],
  );
}
