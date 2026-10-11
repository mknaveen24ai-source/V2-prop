import {randomUUID} from "node:crypto";
import {withTransaction,type DatabaseClient,type QueryResultRow} from "@propfirm/database";
import {decimalFromString,decimalToString} from "@propfirm/shared/decimal";
interface AccountRow extends QueryResultRow {id:string;purpose:string;status:string;balance:string;equity_snapshot:string;rule_snapshot_version:number;daily_loss_percent:string|null;}
interface DrawdownRow extends QueryResultRow {drawdown_type:string;highest_balance:string|null;rule_percent:string;}
const ACCOUNT_RULE=`COALESCE(account.rule_snapshot->>'dailyLossPercent',
  (SELECT rules.daily_loss_percent::text FROM challenge_phase_attempts attempt
   JOIN challenge_phases phase ON phase.id=attempt.challenge_phase_id
   JOIN challenges challenge ON challenge.id=phase.challenge_id
   JOIN challenge_model_rule_versions rules ON rules.id=challenge.model_rule_version_id AND rules.model_id=challenge.challenge_model_id
   WHERE attempt.trading_account_id=account.id LIMIT 1))`;
function floor(reference:string,percent:string):string {
  const rule=decimalFromString(percent);if(!rule.isPositive()||rule.greaterThan(100))throw new RangeError("Invalid captured daily loss percentage");
  return decimalToString(decimalFromString(reference).times(decimalFromString("100").minus(rule)).dividedBy("100"));
}
/** UTC EOD closed-balance reference. Competition broker-day risk has its own lifecycle. */
export class DailyRiskRolloverWorker {
  #timer:ReturnType<typeof setInterval>|undefined;
  #running=false;
  constructor(private readonly database:DatabaseClient,private readonly intervalMilliseconds=1000){if(!Number.isSafeInteger(intervalMilliseconds)||intervalMilliseconds<250)throw new RangeError("Invalid rollover interval");}
  start():void {if(this.#timer!==undefined)return;const run=()=>void this.runOnce(new Date()).catch(()=>process.emitWarning("Daily risk rollover failed; retry remains pending",{code:"DAILY_RISK_ROLLOVER_FAILED"}));run();this.#timer=setInterval(run,this.intervalMilliseconds);}
  stop():void {if(this.#timer!==undefined)clearInterval(this.#timer);this.#timer=undefined;}
  async runOnce(now:Date,limit=500):Promise<number>{
    if(!Number.isFinite(now.getTime())||!Number.isSafeInteger(limit)||limit<1||limit>2000)throw new RangeError("Invalid rollover scan");if(this.#running)return 0;this.#running=true;
    const day=now.toISOString().slice(0,10);const boundary=new Date(`${day}T00:00:00.000Z`);
    try {
      const candidates=await this.database.query<{id:string}&QueryResultRow>(`SELECT account.id FROM trading_accounts account WHERE account.status='ACTIVE' AND account.purpose IN ('CHALLENGE','FUNDED') AND ${ACCOUNT_RULE} IS NOT NULL AND NOT EXISTS(SELECT 1 FROM daily_risk_states daily WHERE daily.trading_account_id=account.id AND daily.broker_trading_day=$1) ORDER BY account.id LIMIT $2`,[day,limit]);
      let rolledOver=0;
      for(const candidate of candidates.rows) {
        const inserted=await withTransaction(this.database.pool,async tx=>{
          const selected=await tx.query<AccountRow>(`SELECT account.id,account.purpose,account.status,account.balance,account.equity_snapshot,account.rule_snapshot_version,${ACCOUNT_RULE} AS daily_loss_percent FROM trading_accounts account WHERE account.id=$1 FOR UPDATE OF account SKIP LOCKED`,[candidate.id]);
          const account=selected.rows[0];if(!account||account.status!=="ACTIVE"||account.daily_loss_percent===null)return false;
          const existing=await tx.query("SELECT id FROM daily_risk_states WHERE trading_account_id=$1 AND broker_trading_day=$2 FOR UPDATE",[account.id,day]);if(existing.rowCount)return false;
          const dailyFloor=floor(account.balance,account.daily_loss_percent);
          const drawdown=await tx.query<DrawdownRow>("SELECT drawdown_type,highest_balance,rule_percent FROM drawdown_states WHERE trading_account_id=$1 FOR UPDATE",[account.id]);
          const state=await tx.query("INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,reference_equity,daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version) VALUES($1,$2,$3,$4,$5,$4,$6,'EOD_MAX',$7,$8) ON CONFLICT(trading_account_id,broker_trading_day) DO NOTHING",[randomUUID(),account.id,day,account.balance,account.equity_snapshot,dailyFloor,boundary,account.rule_snapshot_version]);if(state.rowCount!==1)return false;
          const trailing=drawdown.rows[0];if(account.purpose==="CHALLENGE"&&trailing?.drawdown_type==="TRAILING_BALANCE"&&trailing.highest_balance!==null&&decimalFromString(account.balance).greaterThan(trailing.highest_balance))await tx.query("UPDATE drawdown_states SET highest_balance=$2,current_floor=$3,version=version+1,updated_at=$4 WHERE trading_account_id=$1",[account.id,account.balance,floor(account.balance,trailing.rule_percent),now]);
          await tx.query("UPDATE trading_accounts SET version=version+1,updated_at=$2 WHERE id=$1",[account.id,now]);
          const payload={tradingAccountId:account.id,utcDay:day,boundaryAt:boundary.toISOString(),processedAt:now.toISOString(),referenceBalance:account.balance,dailyFloor,ruleSnapshotVersion:account.rule_snapshot_version};
          await tx.query("INSERT INTO account_events(id,trading_account_id,sequence,event_type,payload,occurred_at,created_at) SELECT $1,$2,COALESCE(MAX(sequence),0)+1,'DailyRiskRolledOver',$3::jsonb,$4,$4 FROM account_events WHERE trading_account_id=$2",[randomUUID(),account.id,JSON.stringify(payload),now]);
          await tx.query("INSERT INTO outbox_messages(id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count) VALUES($1,'DailyRiskRolledOver','TradingAccount',$2,$3::jsonb,$4,$4,0)",[randomUUID(),account.id,JSON.stringify(payload),now]);
          return true;
        });
        if(inserted)rolledOver++;
      }
      return rolledOver;
    }finally{this.#running=false;}
  }
}
