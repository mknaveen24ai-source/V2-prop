import { randomUUID } from "node:crypto";
import type { QueryResultRow } from "pg";
import type { DatabaseClient } from "../client/index.js";
import { withTransaction } from "../transactions/index.js";
import {
  validateInstrumentSchedule,
  instrumentSessionStatus,
  readInstrumentSchedule,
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
      await tx.query<{ at: Date } & QueryResultRow>(
        "SELECT public.prop_venturas_risk_now() AS at",
        [],
      )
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
              instrumentSessionStatus(
                schedule.document,
                new Date(new Date(session.closesAt).getTime() - 900000),
              ).executable &&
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
    let remaining = 50;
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
    for (const deadline of deadlines) {
      if (!remaining) break;
      const pending = await tx.query<{ trading_account_id: string } & QueryResultRow>(
        `SELECT DISTINCT trading_account_id FROM orders WHERE symbol=$1 AND status IN ('PENDING','ACCEPTED','TRIGGERED') AND created_at<$2 ORDER BY trading_account_id LIMIT $3`,
        [deadline.schedule.symbol, deadline.close, remaining],
      );
      for (const row of pending.rows) accounts.add(row.trading_account_id);
      remaining -= pending.rows.length;
    }
    const locked = [...accounts].sort();
    for (const id of locked)
      await tx.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [id]);
    const now = (
      await tx.query<{ at: Date } & QueryResultRow>(
        "SELECT public.prop_venturas_risk_now() AS at",
        [],
      )
    ).rows[0]!.at;
    let count = 0;
    const verifiedSchedules = new Set<string>();
    for (const deadline of deadlines) {
      // Match publication lock order: financial parents, then session authority.
      await tx.query("SELECT pg_advisory_xact_lock_shared(hashtext($1))", [
        "session:" + deadline.schedule.symbol,
      ]);
      const current = await readInstrumentSchedule(tx, deadline.schedule.symbol, true);
      if (
        now < deadline.cutoff ||
        JSON.stringify(current) !== JSON.stringify(deadline.schedule.document)
      )
        continue;
      verifiedSchedules.add(deadline.schedule.id);
      const authorized = await tx.query<{ accounts: string[] } & QueryResultRow>(
        "SELECT public.begin_friday_order_cancellations($1,$2,$3) AS accounts",
        [locked, deadline.schedule.id, deadline.close],
      );
      const cancellable = authorized.rows[0]!.accounts;
      const cancelled = await tx.query<
        { id: string; trading_account_id: string; previous_status: string } & QueryResultRow
      >(
        `WITH candidates AS (
          SELECT id,trading_account_id,status FROM orders WHERE trading_account_id=ANY($1::uuid[])
            AND symbol=$2 AND status IN ('PENDING','ACCEPTED','TRIGGERED') AND created_at<$3
            AND NOT EXISTS(SELECT 1 FROM trade_executions e WHERE e.order_id=orders.id)
            ORDER BY trading_account_id,id FOR UPDATE
        ) UPDATE orders o SET status='CANCELLED',cancelled_at=$4,rejection_code='FRIDAY_CUTOFF_CANCELLED',version=o.version+1
          FROM candidates c WHERE o.id=c.id RETURNING o.id,o.trading_account_id,c.status AS previous_status`,
        [cancellable, deadline.schedule.symbol, deadline.close, now],
      );
      for (const order of cancelled.rows) {
        const payload = JSON.stringify({
          orderId: order.id,
          tradingAccountId: order.trading_account_id,
          symbol: deadline.schedule.symbol,
          previousStatus: order.previous_status,
          reason: "FRIDAY_CUTOFF_CANCELLED",
          scheduleId: deadline.schedule.id,
        });
        await tx.query(
          `INSERT INTO account_events(id,trading_account_id,sequence,event_type,payload,occurred_at,created_at)
          SELECT gen_random_uuid(),$1,COALESCE(MAX(sequence),0)+1,'FridayWorkingOrderCancelled',$2::jsonb,$3,$3 FROM account_events WHERE trading_account_id=$1`,
          [order.trading_account_id, payload, now],
        );
        await tx.query(
          `INSERT INTO outbox_messages(id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
          VALUES(gen_random_uuid(),'FridayWorkingOrderCancelled','TradingAccount',$1,$2::jsonb,$3,$3,0)`,
          [order.trading_account_id, payload, now],
        );
      }
    }
    // Reuse the existing qualification trigger after the final working order is terminalized.
    await tx.query(
      `INSERT INTO outbox_messages(id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
      SELECT gen_random_uuid(),'ChallengeOrderTerminalized','ChallengePhaseAttempt',a.id,
        jsonb_build_object('attemptId',a.id,'tradingAccountId',a.trading_account_id,'terminalStatus','CANCELLED','occurredAt',$2::timestamptz),$2,$2,0
      FROM challenge_phase_attempts a JOIN trading_accounts t ON t.id=a.trading_account_id
      WHERE a.trading_account_id=ANY($1::uuid[]) AND a.status='ACTIVE' AND t.status='ACTIVE'
        AND NOT EXISTS(SELECT 1 FROM orders o WHERE o.trading_account_id=a.trading_account_id AND o.status IN ('PENDING','ACCEPTED','TRIGGERED'))
        AND EXISTS(SELECT 1 FROM orders o WHERE o.trading_account_id=a.trading_account_id AND o.cancelled_at=$2 AND o.rejection_code='FRIDAY_CUTOFF_CANCELLED')
        AND NOT EXISTS(SELECT 1 FROM outbox_messages o WHERE o.event_type='ChallengeOrderTerminalized' AND o.aggregate_id=a.id AND o.created_at=$2)`,
      [locked, now],
    );
    for (const plan of plans) {
      if (!plan.ids.length || !verifiedSchedules.has(plan.scheduleId)) continue;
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
  const candidates = await database.query<{ symbol: string } & QueryResultRow>(
    `SELECT DISTINCT symbol FROM friday_close_intents WHERE state<>'CLOSED' AND mandatory_close_at<=public.prop_venturas_risk_now()`,
    [],
  );
  const executable: string[] = [];
  for (const { symbol } of candidates.rows) {
    const schedule = await readInstrumentSchedule(database, symbol);
    const at = (
      await database.query<{ at: Date } & QueryResultRow>(
        "SELECT public.prop_venturas_risk_now() AS at",
        [],
      )
    ).rows[0]!.at;
    if (instrumentSessionStatus(schedule, at).executable) executable.push(symbol);
  }
  if (!executable.length) return undefined;
  const token = randomUUID();
  const result = await database.query<FridayIntent>(
    `WITH candidate AS (
    SELECT id FROM friday_close_intents WHERE symbol=ANY($2::text[]) AND mandatory_close_at<=public.prop_venturas_risk_now()  AND available_at<=public.prop_venturas_risk_now()
      AND (state IN ('PENDING','UNRESOLVED') OR (state='PROCESSING' AND lease_until<=public.prop_venturas_risk_now())) ORDER BY mandatory_close_at,id LIMIT 1 FOR UPDATE SKIP LOCKED)
    UPDATE friday_close_intents i SET state='PROCESSING',lease_token=$1,lease_until=public.prop_venturas_risk_now()+interval '30 seconds',attempts=attempts+1,updated_at=public.prop_venturas_risk_now()
    FROM candidate WHERE i.id=candidate.id RETURNING i.*`,
    [token, executable],
  );
  return result.rows[0];
}
export async function finishFridayClose(
  database: DatabaseClient,
  intent: FridayIntent,
  error: string | null,
): Promise<void> {
  await database.query(
    `UPDATE friday_close_intents i SET state=CASE WHEN p.status='CLOSED' THEN 'CLOSED' WHEN public.prop_venturas_risk_now()>=i.market_close_at THEN 'UNRESOLVED' ELSE 'PENDING' END,
    last_error=$3,available_at=public.prop_venturas_risk_now()+interval '5 seconds',lease_token=NULL,lease_until=NULL,updated_at=public.prop_venturas_risk_now()
    FROM positions p WHERE i.position_id=p.id AND i.id=$1 AND i.lease_token=$2`,
    [intent.id, intent.lease_token, error],
  );
}
