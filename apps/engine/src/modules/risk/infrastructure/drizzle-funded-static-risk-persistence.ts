import { withTransaction, type DatabaseClient, type QueryResultRow } from "@propfirm/database";
import type { FundedStaticBreachPort, FundedStaticBreachRecord } from "../application/index.js";

interface ExistingRow extends QueryResultRow {
  readonly id: string;
  readonly trading_account_id: string;
  readonly lifecycle_version: string | bigint;
  readonly breach_key: string;
  readonly rule_type: "FUNDED_STATIC_MAX_LOSS";
  readonly evidence: FundedStaticBreachRecord["evidence"];
  readonly detected_at: Date;
  readonly finalized_at: Date;
}

function record(row: ExistingRow): FundedStaticBreachRecord {
  return Object.freeze({
    riskBreachId: row.id,
    tradingAccountId: row.trading_account_id,
    lifecycleVersion: BigInt(row.lifecycle_version),
    breachKey: row.breach_key,
    ruleType: row.rule_type,
    status: "FINALIZED",
    evidence: row.evidence,
    detectedAt: row.detected_at,
    finalizedAt: row.finalized_at,
  });
}

export class DrizzleFundedStaticRiskPersistence implements FundedStaticBreachPort {
  constructor(private readonly database: DatabaseClient) {}

  claim(input: Parameters<FundedStaticBreachPort["claim"]>[0]): Promise<FundedStaticBreachRecord> {
    return withTransaction(this.database.pool, async (transaction) => {
      const account = await transaction.query<
        { status: string; version: string | bigint; funded_account_id: string } & QueryResultRow
      >(
        `SELECT trading.status,trading.version,instance.funded_account_id
           FROM trading_accounts trading
           JOIN funded_account_instances instance ON instance.trading_account_id=trading.id
          WHERE trading.id=$1 AND trading.purpose='FUNDED' FOR UPDATE OF trading,instance`,
        [input.tradingAccountId],
      );
      const authority = account.rows[0];
      if (authority === undefined) throw new Error("FUNDED_RISK_ACCOUNT_NOT_FOUND");
      const breachKey = `${input.tradingAccountId}:FUNDED_STATIC_MAX_LOSS`;
      const existing = await transaction.query<ExistingRow>(
        `SELECT id,trading_account_id,lifecycle_version,breach_key,rule_type,evidence,
                detected_at,finalized_at
           FROM risk_breaches WHERE breach_key=$1`,
        [breachKey],
      );
      const replay = existing.rows[0];
      if (replay !== undefined) return record(replay);
      if (authority.status !== "ACTIVE" || BigInt(authority.version) !== input.lifecycleVersion) {
        throw new Error("FUNDED_RISK_STATE_CONFLICT");
      }
      const evidence = Object.freeze({
        ruleSnapshotVersion: input.ruleSnapshotVersion,
        observedEquity: input.observedEquity,
        staticFloor: input.staticFloor,
        previousEquity: input.previousEquity,
        evaluationTimestamp: input.evaluationTimestamp.toISOString(),
        quoteTimestamp: input.quoteTimestamp.toISOString(),
      });
      await transaction.query(
        `INSERT INTO risk_breaches
           (id,trading_account_id,lifecycle_version,breach_key,rule_type,status,evidence,
            detected_at,claimed_at,processing_started_at,finalized_at,correction_reason,
            corrected_at,created_at,updated_at,version)
         VALUES ($1,$2,$3,$4,'FUNDED_STATIC_MAX_LOSS','FINALIZED',$5::jsonb,$6,$6,$6,$6,
                 NULL,NULL,$6,$6,0)`,
        [
          input.riskBreachId,
          input.tradingAccountId,
          input.lifecycleVersion.toString(),
          breachKey,
          JSON.stringify(evidence),
          input.evaluationTimestamp,
        ],
      );
      await transaction.query(
        `UPDATE trading_accounts SET status='FAILED',lock_reason='FUNDED_STATIC_MAX_LOSS',
                equity_snapshot=$2,closed_at=$3,updated_at=$3,version=version+1
          WHERE id=$1 AND status='ACTIVE'`,
        [input.tradingAccountId, input.observedEquity, input.evaluationTimestamp],
      );
      await transaction.query(
        `UPDATE funded_account_instances SET status='FAILED',ended_at=$2
          WHERE trading_account_id=$1 AND status='ACTIVE'`,
        [input.tradingAccountId, input.evaluationTimestamp],
      );
      await transaction.query(
        `UPDATE funded_accounts SET status='FAILED',failed_at=$2,updated_at=$2,version=version+1
          WHERE id=$1 AND status IN ('ACTIVE','HELD','PAYOUT_LOCKED')`,
        [authority.funded_account_id, input.evaluationTimestamp],
      );
      await transaction.query(
        `INSERT INTO outbox_messages
           (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,
            published_at,attempt_count)
         VALUES (gen_random_uuid(),'UniversalFundedFailed','FundedAccount',$1,$2::jsonb,
                 $3,$3,NULL,0)`,
        [
          authority.funded_account_id,
          JSON.stringify({
            fundedAccountId: authority.funded_account_id,
            tradingAccountId: input.tradingAccountId,
            riskBreachId: input.riskBreachId,
            reason: "FUNDED_STATIC_MAX_LOSS",
            observedEquity: input.observedEquity,
            staticFloor: input.staticFloor,
            failedAt: input.evaluationTimestamp.toISOString(),
          }),
          input.evaluationTimestamp,
        ],
      );
      return Object.freeze({
        riskBreachId: input.riskBreachId,
        tradingAccountId: input.tradingAccountId,
        lifecycleVersion: input.lifecycleVersion,
        breachKey,
        ruleType: "FUNDED_STATIC_MAX_LOSS" as const,
        status: "FINALIZED" as const,
        evidence,
        detectedAt: input.evaluationTimestamp,
        finalizedAt: input.evaluationTimestamp,
      });
    });
  }
}
