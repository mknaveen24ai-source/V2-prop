import { randomUUID } from "node:crypto";
import { withTransaction, type DatabaseClient, type QueryResultRow } from "@propfirm/database";
import { decimalFromString } from "@propfirm/shared/decimal";
import { riskFloor } from "../domain/index.js";
import type {
  ChallengeLiquidationSettlementProof,
  FundedStaticBreachPort,
  FundedStaticBreachRecord,
} from "../application/index.js";

interface ExistingRow extends QueryResultRow {
  readonly id: string;
  readonly trading_account_id: string;
  readonly lifecycle_version: string | bigint;
  readonly breach_key: string;
  readonly rule_type: FundedStaticBreachRecord["ruleType"];
  readonly status: FundedStaticBreachRecord["status"];
  readonly evidence: FundedStaticBreachRecord["evidence"];
  readonly detected_at: Date;
  readonly finalized_at: Date | null;
}
const SELECT = `SELECT id,trading_account_id,lifecycle_version,breach_key,rule_type,status,evidence,detected_at,finalized_at FROM risk_breaches`;
function record(row: ExistingRow): FundedStaticBreachRecord {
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

/** Funded daily and static risk share the existing Engine liquidation/recovery workflow. */
export class DrizzleFundedStaticRiskPersistence implements FundedStaticBreachPort {
  constructor(private readonly database: DatabaseClient) {}

  rollover(input: Parameters<NonNullable<FundedStaticBreachPort["rollover"]>>[0]) {
    return withTransaction(this.database.pool, async (transaction) => {
      const authority = await transaction.query<
        {
          status: string;
          rule_snapshot_version: number;
          rule_snapshot: Record<string, unknown>;
        } & QueryResultRow
      >(
        `SELECT status,rule_snapshot_version,rule_snapshot FROM trading_accounts WHERE id=$1 AND purpose='FUNDED' FOR UPDATE`,
        [input.tradingAccountId],
      );
      const account = authority.rows[0];
      if (
        account?.status !== "ACTIVE" ||
        account.rule_snapshot_version !== input.ruleSnapshotVersion ||
        account.rule_snapshot["dailyLossPercent"] !== "2.00000000"
      )
        throw new Error("FUNDED_DAILY_RISK_STATE_CONFLICT");
      if (
        !Number.isFinite(input.capturedAt.getTime()) ||
        input.capturedAt.toISOString() !== `${input.brokerTradingDay}T00:00:00.000Z`
      )
        throw new Error("FUNDED_DAILY_BOUNDARY_INVALID");
      await transaction.query(
        `INSERT INTO daily_risk_states (id,trading_account_id,broker_trading_day,reference_balance,reference_equity,daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
         VALUES ($1,$2,$3,$4,$5,$4,$6,'EOD_MAX',$7,$8) ON CONFLICT(trading_account_id,broker_trading_day) DO NOTHING`,
        [
          randomUUID(),
          input.tradingAccountId,
          input.brokerTradingDay,
          input.referenceBalance,
          input.referenceEquity,
          riskFloor(input.referenceBalance, "2"),
          input.capturedAt,
          input.ruleSnapshotVersion,
        ],
      );
      const result = await transaction.query<
        {
          broker_trading_day: string;
          reference_balance: string;
          reference_equity: string;
          daily_reference: string;
          daily_floor: string;
          reference_source: string;
          captured_at: Date;
          rule_snapshot_version: number;
        } & QueryResultRow
      >(
        `SELECT broker_trading_day::text,reference_balance::text,reference_equity::text,daily_reference::text,daily_floor::text,reference_source,captured_at,rule_snapshot_version FROM daily_risk_states WHERE trading_account_id=$1 AND broker_trading_day=$2`,
        [input.tradingAccountId, input.brokerTradingDay],
      );
      const row = result.rows[0];
      if (row === undefined) throw new Error("FUNDED_DAILY_RISK_UNAVAILABLE");
      if (
        row.rule_snapshot_version !== input.ruleSnapshotVersion ||
        row.reference_source !== "EOD_MAX" ||
        row.captured_at.getTime() !== input.capturedAt.getTime() ||
        !decimalFromString(row.reference_balance).equals(input.referenceBalance) ||
        !decimalFromString(row.reference_equity).equals(input.referenceEquity) ||
        !decimalFromString(row.daily_reference).equals(input.referenceBalance) ||
        !decimalFromString(row.daily_floor).equals(riskFloor(input.referenceBalance, "2"))
      ) {
        throw new Error("FUNDED_DAILY_RISK_STATE_CONFLICT");
      }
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

  claim(input: Parameters<FundedStaticBreachPort["claim"]>[0]): Promise<FundedStaticBreachRecord> {
    return withTransaction(this.database.pool, async (transaction) => {
      const result = await transaction.query<
        { status: string; version: string | bigint; balance: string } & QueryResultRow
      >(
        `SELECT status,version,balance FROM trading_accounts WHERE id=$1 AND purpose='FUNDED' FOR UPDATE`,
        [input.tradingAccountId],
      );
      const account = result.rows[0];
      if (account === undefined) throw new Error("FUNDED_RISK_ACCOUNT_NOT_FOUND");
      // One terminal claim per account instance, even when both floors breach simultaneously.
      const breachKey = `${input.tradingAccountId}:FUNDED_TERMINAL_RISK`;
      const existing = await transaction.query<ExistingRow>(`${SELECT} WHERE breach_key=$1`, [
        breachKey,
      ]);
      if (existing.rows[0] !== undefined) return record(existing.rows[0]);
      if (account.status !== "ACTIVE" || BigInt(account.version) !== input.lifecycleVersion)
        throw new Error("FUNDED_RISK_STATE_CONFLICT");
      const ruleType = input.ruleType ?? "FUNDED_STATIC_MAX_LOSS";
      const threshold = ruleType === "FUNDED_DAILY_LOSS" ? input.dailyFloor : input.staticFloor;
      if (
        threshold === undefined ||
        !decimalFromString(input.observedEquity).lessThanOrEqualTo(threshold)
      )
        throw new Error("FUNDED_BREACH_EVIDENCE_INVALID");
      const evidence = {
        ruleSnapshotVersion: input.ruleSnapshotVersion,
        observedEquity: input.observedEquity,
        staticFloor: input.staticFloor,
        ...(input.dailyFloor === undefined
          ? {}
          : { dailyFloor: input.dailyFloor, dailyReference: input.dailyReference }),
        previousEquity: input.previousEquity,
        evaluationTimestamp: input.evaluationTimestamp.toISOString(),
        quoteTimestamp: input.quoteTimestamp.toISOString(),
      };
      await transaction.query(
        `INSERT INTO risk_breaches (id,trading_account_id,lifecycle_version,breach_key,profile_type,rule_type,threshold,reference_value,observed_balance,observed_equity,previous_equity,evidence,status,detected_at,created_at)
         VALUES ($1,$2,$3,$4,'FUNDED',$5,$6,$7,$8,$9,$10,$11::jsonb,'PROCESSING',$12,$12)`,
        [
          input.riskBreachId,
          input.tradingAccountId,
          (input.lifecycleVersion + 1n).toString(),
          breachKey,
          ruleType,
          threshold,
          input.dailyReference ?? null,
          account.balance,
          input.observedEquity,
          input.previousEquity,
          JSON.stringify(evidence),
          input.evaluationTimestamp,
        ],
      );
      await transaction.query(
        `UPDATE trading_accounts SET status='BREACH_PROCESSING',lock_reason=$2,equity_snapshot=$3,updated_at=$4,version=version+1 WHERE id=$1 AND status='ACTIVE'`,
        [input.tradingAccountId, ruleType, input.observedEquity, input.evaluationTimestamp],
      );
      return Object.freeze({
        riskBreachId: input.riskBreachId,
        tradingAccountId: input.tradingAccountId,
        lifecycleVersion: input.lifecycleVersion + 1n,
        breachKey,
        ruleType,
        status: "PROCESSING" as const,
        evidence,
        detectedAt: input.evaluationTimestamp,
        finalizedAt: null,
      });
    });
  }

  async findRecoverable() {
    const result = await this.database.query<ExistingRow>(
      `${SELECT} WHERE profile_type='FUNDED' AND status='PROCESSING' ORDER BY detected_at,id`,
      [],
    );
    return result.rows.map((row) => ({ breach: record(row) }));
  }

  finalize(proof: ChallengeLiquidationSettlementProof) {
    if (
      proof.kind !== "CHALLENGE_LIQUIDATION_SETTLEMENT_PROOF" ||
      proof.liquidationOperationId !== `breach-liquidation:${proof.riskBreachId}`
    )
      throw new Error("FUNDED_LIQUIDATION_PROOF_INVALID");
    return withTransaction(this.database.pool, async (transaction) => {
      // Canonical authority order: trading -> funded -> instance -> breach.
      await transaction.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [
        proof.tradingAccountId,
      ]);
      const discovered = await transaction.query<
        { funded_account_id: string; id: string } & QueryResultRow
      >("SELECT id,funded_account_id FROM funded_account_instances WHERE trading_account_id=$1", [
        proof.tradingAccountId,
      ]);
      const instance = discovered.rows[0];
      if (instance === undefined) throw new Error("FUNDED_RISK_ACCOUNT_NOT_FOUND");
      await transaction.query("SELECT id FROM funded_accounts WHERE id=$1 FOR UPDATE", [
        instance.funded_account_id,
      ]);
      await transaction.query("SELECT id FROM funded_account_instances WHERE id=$1 FOR UPDATE", [
        instance.id,
      ]);
      const authority = await transaction.query<
        {
          status: string;
          balance: string;
          equity_snapshot: string;
          funded_account_id: string;
        } & QueryResultRow
      >(
        `SELECT trading.status,trading.balance,trading.equity_snapshot,instance.funded_account_id FROM trading_accounts trading JOIN funded_account_instances instance ON instance.trading_account_id=trading.id WHERE trading.id=$1 AND trading.purpose='FUNDED'`,
        [proof.tradingAccountId],
      );
      const account = authority.rows[0];
      if (account === undefined || account.funded_account_id !== instance.funded_account_id)
        throw new Error("FUNDED_RISK_ACCOUNT_NOT_FOUND");
      const breaches = await transaction.query<ExistingRow>(
        `${SELECT} WHERE id=$1 AND trading_account_id=$2 AND profile_type='FUNDED' FOR UPDATE`,
        [proof.riskBreachId, proof.tradingAccountId],
      );
      const breach = breaches.rows[0];
      if (breach === undefined) throw new Error("FUNDED_BREACH_NOT_FOUND");
      if (breach.status === "FINALIZED") return record(breach);
      const active = await transaction.query<{ id: string } & QueryResultRow>(
        "SELECT id FROM funded_account_instances WHERE funded_account_id=$1 AND status='ACTIVE'",
        [instance.funded_account_id],
      );
      if (active.rows[0]?.id !== instance.id) throw new Error("FUNDED_LIQUIDATION_STATE_CONFLICT");
      if (
        account.status !== "BREACH_PROCESSING" ||
        !decimalFromString(account.balance).equals(proof.finalBalance) ||
        !decimalFromString(proof.finalBalance).equals(proof.finalEquity)
      )
        throw new Error("FUNDED_LIQUIDATION_STATE_CONFLICT");
      const exposure = await transaction.query<{ remaining: boolean } & QueryResultRow>(
        `SELECT EXISTS(SELECT 1 FROM positions WHERE trading_account_id=$1 AND status='OPEN') OR EXISTS(SELECT 1 FROM orders WHERE trading_account_id=$1 AND status IN ('ACCEPTED','PENDING','TRIGGERED')) AS remaining`,
        [proof.tradingAccountId],
      );
      if (exposure.rows[0]?.remaining !== false) throw new Error("FUNDED_LIQUIDATION_INCOMPLETE");
      await transaction.query(
        `UPDATE trading_accounts SET status='FAILED',equity_snapshot=balance,floating_pnl_snapshot=0,used_margin_snapshot=0,closed_at=$2,updated_at=$2,version=version+1 WHERE id=$1 AND status='BREACH_PROCESSING'`,
        [proof.tradingAccountId, proof.finalizedAt],
      );
      await transaction.query(
        `UPDATE funded_account_instances SET status='FAILED',ended_at=$2 WHERE trading_account_id=$1 AND status='ACTIVE'`,
        [proof.tradingAccountId, proof.finalizedAt],
      );
      await transaction.query(
        `UPDATE funded_accounts SET status='FAILED',failed_at=$2,updated_at=$2,version=version+1 WHERE id=$1 AND status IN ('ACTIVE','HELD','PAYOUT_LOCKED')`,
        [account.funded_account_id, proof.finalizedAt],
      );
      await transaction.query(
        `UPDATE risk_breaches SET status='FINALIZED',finalized_at=$2 WHERE id=$1 AND status='PROCESSING'`,
        [proof.riskBreachId, proof.finalizedAt],
      );
      await transaction.query(
        `INSERT INTO outbox_messages (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count) VALUES ($1,'UniversalFundedFailed','FundedAccount',$2,$3::jsonb,$4,$4,0)`,
        [
          randomUUID(),
          account.funded_account_id,
          JSON.stringify({
            fundedAccountId: account.funded_account_id,
            tradingAccountId: proof.tradingAccountId,
            riskBreachId: proof.riskBreachId,
            reason: breach.rule_type,
            failedAt: proof.finalizedAt.toISOString(),
          }),
          proof.finalizedAt,
        ],
      );
      return { ...record(breach), status: "FINALIZED" as const, finalizedAt: proof.finalizedAt };
    });
  }
}
