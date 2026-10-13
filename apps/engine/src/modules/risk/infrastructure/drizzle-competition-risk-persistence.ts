import { randomUUID } from "node:crypto";
import { withTransaction, type DatabaseClient, type QueryResultRow } from "@propfirm/database";
import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";
import type { CompetitionBreachRecord, CompetitionRiskPort } from "../application/ports.js";

interface ExistingBreachRow extends QueryResultRow {
  readonly id: string;
  readonly trading_account_id: string;
  readonly lifecycle_version: string | bigint;
  readonly breach_key: string;
  readonly rule_type: CompetitionBreachRecord["ruleType"];
  readonly status: "PROCESSING" | "FINALIZED";
  readonly evidence: CompetitionBreachRecord["evidence"];
  readonly detected_at: Date;
  readonly finalized_at: Date | null;
}

function breachRecord(row: ExistingBreachRow): CompetitionBreachRecord {
  return Object.freeze({
    riskBreachId: row.id,
    tradingAccountId: row.trading_account_id,
    lifecycleVersion: BigInt(row.lifecycle_version),
    breachKey: row.breach_key,
    ruleType: row.rule_type,
    status: row.status,
    evidence: row.evidence,
    detectedAt: row.detected_at,
    finalizedAt: row.finalized_at,
  });
}

function floor(reference: string, percent: string): string {
  return decimalToString(
    decimalFromString(reference).times(
      decimalFromString("1").minus(decimalFromString(percent).dividedBy(100)),
    ),
  );
}

export class DrizzleCompetitionRiskPersistence implements CompetitionRiskPort {
  constructor(private readonly database: DatabaseClient) {}

  rollover(input: Parameters<CompetitionRiskPort["rollover"]>[0]) {
    return withTransaction(this.database.pool, async (transaction) => {
      const account = await transaction.query<
        { purpose: string; status: string; rule_snapshot_version: number } & QueryResultRow
      >(
        `SELECT purpose,status,rule_snapshot_version FROM trading_accounts
          WHERE id=$1 FOR UPDATE`,
        [input.tradingAccountId],
      );
      const authority = account.rows[0];
      if (
        authority === undefined ||
        authority.purpose !== "COMPETITION" ||
        authority.status !== "ACTIVE" ||
        authority.rule_snapshot_version !== input.ruleSnapshotVersion
      ) {
        throw new Error("COMPETITION_RISK_STATE_CONFLICT");
      }
      const dailyFloor = floor(input.referenceBalance, input.dailyLossPercent);
      await transaction.query(
        `INSERT INTO daily_risk_states
           (id,trading_account_id,broker_trading_day,reference_balance,reference_equity,
            daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
         VALUES ($1,$2,$3,$4,$5,$4,$6,'BROKER_DAY_START_BALANCE',$7,$8)
         ON CONFLICT(trading_account_id,broker_trading_day) DO NOTHING`,
        [
          randomUUID(),
          input.tradingAccountId,
          input.brokerTradingDay,
          input.referenceBalance,
          input.referenceEquity,
          dailyFloor,
          input.capturedAt,
          input.ruleSnapshotVersion,
        ],
      );
      const selected = await transaction.query<
        {
          broker_trading_day: string;
          reference_balance: string;
          reference_equity: string;
          daily_reference: string;
          daily_floor: string;
          rule_snapshot_version: number;
        } & QueryResultRow
      >(
        `SELECT broker_trading_day::text,reference_balance,reference_equity,daily_reference,
                daily_floor,rule_snapshot_version
           FROM daily_risk_states
          WHERE trading_account_id=$1 AND broker_trading_day=$2`,
        [input.tradingAccountId, input.brokerTradingDay],
      );
      const row = selected.rows[0];
      if (row === undefined) throw new Error("COMPETITION_DAILY_RISK_UNAVAILABLE");
      return Object.freeze({
        brokerTradingDay: row.broker_trading_day,
        referenceBalance: row.reference_balance,
        referenceEquity: row.reference_equity,
        dailyReference: row.daily_reference,
        dailyFloor: row.daily_floor,
        ruleSnapshotVersion: row.rule_snapshot_version,
      });
    });
  }

  claim(input: Parameters<CompetitionRiskPort["claim"]>[0]) {
    return withTransaction(this.database.pool, async (transaction) => {
      const authorityResult = await transaction.query<
        {
          account_status: string;
          account_version: string | bigint;
          entry_id: string;
          competition_id: string;
          entry_status: string;
          user_id: string;
        } & QueryResultRow
      >(
        `SELECT account.status AS account_status,account.version AS account_version,
                entry.id AS entry_id,entry.competition_id,entry.status AS entry_status,entry.user_id
           FROM trading_accounts account
           JOIN competition_entries entry ON entry.trading_account_id=account.id
           JOIN competitions competition ON competition.id=entry.competition_id
          WHERE account.id=$1 AND account.purpose='COMPETITION' AND competition.status='ACTIVE'
          `,
        [input.tradingAccountId],
      );
      const authority = authorityResult.rows[0];
      if (authority === undefined) throw new Error("COMPETITION_RISK_ACCOUNT_NOT_FOUND");
      await transaction.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [
        input.tradingAccountId,
      ]);
      await transaction.query("SELECT id FROM competitions WHERE id=$1 FOR UPDATE", [
        authority.competition_id,
      ]);
      await transaction.query("SELECT id FROM competition_entries WHERE id=$1 FOR UPDATE", [
        authority.entry_id,
      ]);
      const current = await transaction.query<
        {
          account_status: string;
          account_version: string;
          entry_status: string;
          competition_status: string;
        } & QueryResultRow
      >(
        `SELECT t.status AS account_status,t.version::text AS account_version,e.status AS entry_status,c.status AS competition_status
          FROM trading_accounts t JOIN competition_entries e ON e.trading_account_id=t.id JOIN competitions c ON c.id=e.competition_id
          WHERE t.id=$1 AND t.purpose='COMPETITION' AND e.id=$2 AND c.id=$3`,
        [input.tradingAccountId, authority.entry_id, authority.competition_id],
      );
      const locked = current.rows[0];
      if (locked === undefined) throw new Error("COMPETITION_RISK_RELATIONSHIP_CONFLICT");
      const breachKey = `${input.tradingAccountId}:${input.ruleType}:${input.brokerTradingDay}`;
      const existing = await transaction.query<ExistingBreachRow>(
        `SELECT id,trading_account_id,lifecycle_version,breach_key,rule_type,status,evidence,
                detected_at,finalized_at
           FROM risk_breaches WHERE breach_key=$1`,
        [breachKey],
      );
      const replay = existing.rows[0];
      if (replay !== undefined) return breachRecord(replay);
      if (
        locked.account_status !== "ACTIVE" ||
        locked.competition_status !== "ACTIVE" ||
        locked.entry_status !== "ACTIVE" ||
        BigInt(locked.account_version) !== input.lifecycleVersion
      ) {
        throw new Error("COMPETITION_RISK_STATE_CONFLICT");
      }
      const evidence = Object.freeze({
        ruleSnapshotVersion: input.ruleSnapshotVersion,
        brokerTradingDay: input.brokerTradingDay,
        observedBalance: input.observedBalance,
        observedEquity: input.observedEquity,
        previousEquity: input.previousEquity,
        dailyReference: input.dailyReference,
        dailyFloor: input.dailyFloor,
        maximumDrawdownReference: input.maximumDrawdownReference,
        maximumDrawdownFloor: input.maximumDrawdownFloor,
        evaluationTimestamp: input.evaluationTimestamp.toISOString(),
        quoteTimestamp: input.quoteTimestamp.toISOString(),
      });
      const threshold =
        input.ruleType === "COMPETITION_DAILY_LOSS" ? input.dailyFloor : input.maximumDrawdownFloor;
      const reference =
        input.ruleType === "COMPETITION_DAILY_LOSS"
          ? input.dailyReference
          : input.maximumDrawdownReference;
      await transaction.query(
        `INSERT INTO risk_breaches
           (id,trading_account_id,lifecycle_version,breach_key,profile_type,rule_type,threshold,
            reference_value,observed_balance,observed_equity,previous_equity,evidence,status,
            detected_at,finalized_at,created_at)
         VALUES ($1,$2,$3,$4,'COMPETITION',$5,$6,$7,$8,$9,$10,$11::jsonb,'PROCESSING',$12,NULL,$12)`,
        [
          input.riskBreachId,
          input.tradingAccountId,
          input.lifecycleVersion.toString(),
          breachKey,
          input.ruleType,
          threshold,
          reference,
          input.observedBalance,
          input.observedEquity,
          input.previousEquity,
          JSON.stringify(evidence),
          input.evaluationTimestamp,
        ],
      );
      await transaction.query(
        `UPDATE trading_accounts SET status='BREACH_PROCESSING',lock_reason=$2,
                equity_snapshot=$3,updated_at=$4,version=version+1
          WHERE id=$1 AND status='ACTIVE'`,
        [input.tradingAccountId, input.ruleType, input.observedEquity, input.evaluationTimestamp],
      );
      await transaction.query(
        `UPDATE competition_entries SET status='DISQUALIFIED',disqualified_at=$2,
                updated_at=$2,version=version+1
          WHERE id=$1 AND status='ACTIVE'`,
        [authority.entry_id, input.evaluationTimestamp],
      );
      await transaction.query(
        `INSERT INTO competition_disqualifications
           (id,competition_id,entry_id,source,rule_code,reason,evidence,actor_type,actor_id,created_at)
         VALUES ($1,$2,$3,'ENGINE',$4,$5,$6::jsonb,'SYSTEM',NULL,$7)`,
        [
          randomUUID(),
          authority.competition_id,
          authority.entry_id,
          input.ruleType,
          `Automatic disqualification: ${input.ruleType}`,
          JSON.stringify(evidence),
          input.evaluationTimestamp,
        ],
      );
      await transaction.query(
        `INSERT INTO competition_operations
           (id,competition_id,operation_type,deduplication_key,status,attempt_count,available_at,created_at)
         VALUES ($1,$2,'REBUILD_RANKING',$3,'PENDING',0,$4,$4)
         ON CONFLICT(deduplication_key) DO NOTHING`,
        [
          randomUUID(),
          authority.competition_id,
          `REBUILD:RISK:${input.riskBreachId}`,
          input.evaluationTimestamp,
        ],
      );
      await transaction.query(
        `INSERT INTO outbox_messages
           (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
         VALUES ($1,'CompetitionEntryDisqualified','Competition',$2,$3::jsonb,$4,$4,0)`,
        [
          randomUUID(),
          authority.competition_id,
          JSON.stringify({
            competitionId: authority.competition_id,
            entryId: authority.entry_id,
            userId: authority.user_id,
            riskBreachId: input.riskBreachId,
            ruleCode: input.ruleType,
          }),
          input.evaluationTimestamp,
        ],
      );
      return Object.freeze({
        riskBreachId: input.riskBreachId,
        tradingAccountId: input.tradingAccountId,
        lifecycleVersion: input.lifecycleVersion,
        breachKey,
        ruleType: input.ruleType,
        status: "PROCESSING" as const,
        evidence,
        detectedAt: input.evaluationTimestamp,
        finalizedAt: null,
      });
    });
  }
}
