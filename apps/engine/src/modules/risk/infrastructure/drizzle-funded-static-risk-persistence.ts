import { randomUUID } from "node:crypto";
import { withTransaction, type DatabaseClient, type QueryResultRow } from "@propfirm/database";
import { decimalFromString } from "@propfirm/shared/decimal";
import { riskFloor } from "../domain/index.js";
import { terminateLifecycleForRiskBreach } from "./lifecycle-risk-termination.js";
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

/** Static loss and durable inactivity claims share Engine liquidation/recovery. */
export class DrizzleFundedStaticRiskPersistence implements FundedStaticBreachPort {
  constructor(private readonly database: DatabaseClient) {}

  claim(input: Parameters<FundedStaticBreachPort["claim"]>[0]): Promise<FundedStaticBreachRecord> {
    return withTransaction(this.database.pool, async (transaction) => {
      const result = await transaction.query<
        {
          status: string;
          version: string | bigint;
          balance: string;
          starting_balance: string;
          rule_snapshot_version: number;
        } & QueryResultRow
      >(
        `SELECT status,version,balance,starting_balance,rule_snapshot_version FROM trading_accounts WHERE id=$1 AND purpose='FUNDED' FOR UPDATE`,
        [input.tradingAccountId],
      );
      const account = result.rows[0];
      if (account === undefined) throw new Error("FUNDED_RISK_ACCOUNT_NOT_FOUND");
      // One terminal claim per account instance, shared with inactivity processing.
      const breachKey = `${input.tradingAccountId}:FUNDED_TERMINAL_RISK`;
      const existing = await transaction.query<ExistingRow>(`${SELECT} WHERE breach_key=$1`, [
        breachKey,
      ]);
      if (existing.rows[0] !== undefined) return record(existing.rows[0]);
      if (account.status !== "ACTIVE" || BigInt(account.version) !== input.lifecycleVersion)
        throw new Error("FUNDED_RISK_STATE_CONFLICT");
      const ruleType = "FUNDED_STATIC_MAX_LOSS";
      const threshold = riskFloor(account.starting_balance, "2");
      const persisted = await transaction.query<
        {
          current_floor: string;
          drawdown_type: string;
          reference_balance: string;
          rule_percent: string;
        } & QueryResultRow
      >(
        "SELECT current_floor,drawdown_type,reference_balance,rule_percent FROM drawdown_states WHERE trading_account_id=$1 FOR UPDATE",
        [input.tradingAccountId],
      );
      const floor = persisted.rows[0];
      if (
        (input.ruleType !== undefined && input.ruleType !== ruleType) ||
        account.rule_snapshot_version !== input.ruleSnapshotVersion ||
        !decimalFromString(threshold).equals(input.staticFloor) ||
        floor === undefined ||
        floor.drawdown_type !== "STATIC" ||
        !decimalFromString(floor.rule_percent).equals("2") ||
        !decimalFromString(floor.reference_balance).equals(account.starting_balance) ||
        !decimalFromString(floor.current_floor).equals(threshold) ||
        !decimalFromString(input.observedEquity).lessThanOrEqualTo(threshold)
      )
        throw new Error("FUNDED_BREACH_EVIDENCE_INVALID");
      const evidence = {
        ruleSnapshotVersion: input.ruleSnapshotVersion,
        observedEquity: input.observedEquity,
        staticFloor: input.staticFloor,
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
          account.starting_balance,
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
      // Lifecycle terminal claim (Hook A): inert without a mapping; never fails the breach claim.
      await terminateLifecycleForRiskBreach(transaction, input.tradingAccountId);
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
          floating_pnl_snapshot: string;
          used_margin_snapshot: string;
          funded_account_id: string;
        } & QueryResultRow
      >(
        `SELECT trading.status,trading.balance,trading.equity_snapshot,trading.floating_pnl_snapshot,trading.used_margin_snapshot,instance.funded_account_id FROM trading_accounts trading JOIN funded_account_instances instance ON instance.trading_account_id=trading.id WHERE trading.id=$1 AND trading.purpose='FUNDED'`,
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
      if (
        breach.status !== "PROCESSING" ||
        !Number.isFinite(proof.finalizedAt.getTime()) ||
        proof.finalizedAt.getTime() < breach.detected_at.getTime()
      )
        throw new Error("FUNDED_LIQUIDATION_STATE_CONFLICT");
      const active = await transaction.query<{ id: string } & QueryResultRow>(
        "SELECT id FROM funded_account_instances WHERE funded_account_id=$1 AND status='ACTIVE'",
        [instance.funded_account_id],
      );
      if (active.rows[0]?.id !== instance.id) throw new Error("FUNDED_LIQUIDATION_STATE_CONFLICT");
      if (
        account.status !== "BREACH_PROCESSING" ||
        !decimalFromString(account.balance).equals(proof.finalBalance) ||
        !decimalFromString(proof.finalBalance).equals(proof.finalEquity) ||
        !decimalFromString(account.equity_snapshot).equals(account.balance) ||
        !decimalFromString(account.used_margin_snapshot).isZero() ||
        !decimalFromString(account.floating_pnl_snapshot).isZero()
      )
        throw new Error("FUNDED_LIQUIDATION_STATE_CONFLICT");
      const exposure = await transaction.query<{ remaining: boolean } & QueryResultRow>(
        `SELECT EXISTS(SELECT 1 FROM positions WHERE trading_account_id=$1 AND (status IN ('OPEN','CLOSING') OR open_volume<>0)) OR EXISTS(SELECT 1 FROM orders WHERE trading_account_id=$1 AND status IN ('ACCEPTED','PENDING','TRIGGERED')) AS remaining`,
        [proof.tradingAccountId],
      );
      if (exposure.rows[0]?.remaining !== false) throw new Error("FUNDED_LIQUIDATION_INCOMPLETE");
      const accounting = await transaction.query<{ settled: boolean } & QueryResultRow>(
        `SELECT EXISTS(SELECT 1 FROM balance_mutations b JOIN trading_accounts t
          ON t.id=b.trading_account_id AND t.balance_version=b.balance_version
          WHERE t.id=$1 AND b.after_balance=t.balance AND b.history_status='ANCHORED') AS settled`,
        [proof.tradingAccountId],
      );
      if (accounting.rows[0]?.settled !== true)
        throw new Error("FUNDED_LIQUIDATION_ACCOUNTING_UNPROVEN");
      // A position closed during terminal processing must have a real executable
      // liquidation, settlement event and (for nonzero P&L) immutable balance evidence.
      const missingEvidence = await transaction.query<{ missing: boolean } & QueryResultRow>(
        `SELECT EXISTS(SELECT 1 FROM positions p
          WHERE p.trading_account_id=$1 AND p.closed_at >= $2
            AND NOT EXISTS(SELECT 1 FROM trade_executions x
              WHERE x.trading_account_id=$1 AND x.position_id=p.id
                AND x.execution_type='LIQUIDATION' AND x.close_reason='BREACH_LIQUIDATION'
                AND x.executed_at=p.closed_at AND x.provider IS NOT NULL
                AND x.provider_timestamp IS NOT NULL AND x.provider_timestamp<=x.executed_at
                AND x.raw_provider_bid>0 AND x.raw_provider_ask>=x.raw_provider_bid
                AND x.execution_price>0
                AND EXISTS(SELECT 1 FROM account_events e WHERE e.trading_account_id=$1
                  AND e.event_type='PositionSettlementRecorded'
                  AND e.payload->>'executionId'=x.id::text)
                AND (x.net_realized_pnl=0 OR EXISTS(SELECT 1 FROM balance_mutations b
                  WHERE b.trading_account_id=$1 AND b.source_type='TRADE_SETTLEMENT'
                    AND b.source_event_id=x.id AND b.delta=x.net_realized_pnl)))) AS missing`,
        [proof.tradingAccountId, breach.detected_at],
      );
      if (missingEvidence.rows[0]?.missing !== false)
        throw new Error("FUNDED_LIQUIDATION_EVIDENCE_INCOMPLETE");
      await transaction.query(
        `UPDATE trading_accounts SET status='FAILED',equity_snapshot=balance,floating_pnl_snapshot=0,used_margin_snapshot=0,closed_at=$2,updated_at=$2,version=version+1 WHERE id=$1 AND status='BREACH_PROCESSING'`,
        [proof.tradingAccountId, proof.finalizedAt],
      );
      // Hook B: terminates the lifecycle only when Hook A deferred; otherwise ALREADY_TERMINAL.
      await terminateLifecycleForRiskBreach(transaction, proof.tradingAccountId);
      const instanceUpdate = await transaction.query(
        `UPDATE funded_account_instances SET status='FAILED',ended_at=$2 WHERE trading_account_id=$1 AND status='ACTIVE'`,
        [proof.tradingAccountId, proof.finalizedAt],
      );
      const fundedUpdate = await transaction.query(
        `UPDATE funded_accounts SET status='FAILED',failed_at=$2,updated_at=$2,version=version+1 WHERE id=$1 AND status IN ('ACTIVE','HELD','PAYOUT_LOCKED')`,
        [account.funded_account_id, proof.finalizedAt],
      );
      if (instanceUpdate.rowCount !== 1 || fundedUpdate.rowCount !== 1)
        throw new Error("FUNDED_LIQUIDATION_STATE_CONFLICT");
      await transaction.query(
        `UPDATE risk_breaches SET status='FINALIZED',finalized_at=$2 WHERE id=$1 AND status='PROCESSING'`,
        [proof.riskBreachId, proof.finalizedAt],
      );
      await transaction.query(
        `INSERT INTO account_events(id,trading_account_id,sequence,event_type,payload,occurred_at,created_at)
         SELECT $1,$2,COALESCE(MAX(sequence),0)+1,'FundedTerminalFinalized',$3::jsonb,$4,$4
           FROM account_events WHERE trading_account_id=$2`,
        [
          randomUUID(),
          proof.tradingAccountId,
          JSON.stringify({
            riskBreachId: proof.riskBreachId,
            reason: breach.rule_type,
            finalBalance: proof.finalBalance,
            finalEquity: proof.finalEquity,
            remainingPositions: 0,
            activeOrders: 0,
            usedMargin: "0.00000000",
            finalizedAt: proof.finalizedAt.toISOString(),
          }),
          proof.finalizedAt,
        ],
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
