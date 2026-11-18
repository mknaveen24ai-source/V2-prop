import { randomUUID } from "node:crypto";
import { loadApiConfig, type ApiConfig } from "@propfirm/config/server";
import {
  recordRiskFlag,
  withTransaction,
  type DatabaseClient,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import { recordAdminAuditEvent } from "../../../platform/audit/index.js";
import { FieldCipher } from "../../../platform/security/field-encryption.js";
import {
  assertPayoutTxReference,
  normalizePayoutTxReference,
  resolvePayoutRail,
  type PayoutChain,
  type PayoutRail,
} from "../domain/index.js";
import {
  ChainSourceError,
  ChainVerificationConfigurationError,
  createChainAdapters,
  evaluateChainTransfer,
  type ChainAdapters,
  type ChainVerdict,
  type MismatchReason,
} from "./chain/index.js";
import {
  assertTxReferenceUnused,
  expectedUsdtQuantity,
  payoutRailOrRefuse,
  rethrowDuplicateTxReference,
  transferRequestFingerprint,
} from "./payout-transfer-evidence.js";

/** A claimed transfer is not picked up again for this long, however slow the data source is. */
const CLAIM_LEASE_SECONDS = 300;
const LISTING_LIMIT = 500;

interface TransferRow extends QueryResultRow {
  readonly id: string;
  readonly payout_id: string;
  readonly provider: string;
  readonly provider_reference: string | null;
  readonly asset_quantity: string;
  readonly btc_usd_rate: string | null;
  /** The payout's net: the source of the expected USDT quantity (D-53). */
  readonly trader_net_amount: string | null;
  readonly created_at: Date;
  /** When the grace period started: marked paid, or the last admin resolution if later. */
  readonly grace_anchor: Date;
  readonly reconciliation_status: string;
  readonly reconciliation_attempts: number;
  /** The row version (bigint, compared as text) when the verdict's inputs were read. */
  readonly version: string;
  readonly user_id: string;
  readonly asset: string;
  readonly network: string;
  readonly wallet_address_encrypted: string;
  readonly funded_account_id: string | null;
  /** When the payout was approved: the earliest moment its transfer can have been produced. */
  readonly approved_at: Date;
}

export interface PayoutReconciliationBatchResult {
  readonly claimed: number;
  readonly matched: number;
  readonly mismatched: number;
  readonly pending: number;
  readonly sourceUnavailable: number;
  readonly skipped: number;
  readonly failed: number;
}

type Decision =
  | Readonly<{ kind: "MATCHED"; evidence: Record<string, unknown> }>
  | Readonly<{
      kind: "MISMATCH";
      reason: MismatchReason;
      evidence: Record<string, unknown>;
      payoutChain: PayoutChain | null;
    }>
  | Readonly<{ kind: "PENDING"; evidence: Record<string, unknown> }>
  | Readonly<{ kind: "SOURCE_UNAVAILABLE"; evidence: Record<string, unknown> }>;

export type PayoutReconciliationResolutionInput = Readonly<
  {
    payoutId: string;
    adminId: string;
    reason: string;
    at: Date;
  } & ({ action: "REQUEUE" } | { action: "CORRECT_REFERENCE"; providerReference: string })
>;

function backoffSeconds(config: ApiConfig["payoutReconciliation"], attempts: number): number {
  const exponent = Math.min(Math.max(attempts - 1, 0), 20);
  return Math.min(config.baseBackoffSeconds * 2 ** exponent, config.maxBackoffSeconds);
}

/**
 * P-02 (D-44, D-45): checks every PAID payout transfer against public chain data and records the
 * verdict on the transfer (never on the payout, which stays PAID for tier and cycle counting). A
 * mismatch also records a payout-holding risk flag, so the user's next payout cannot be approved
 * until an admin reviews the flag, and raises the alert metric. The API runs it because it holds
 * the payout-destination cipher; the Worker only triggers it.
 */
export class PayoutChainReconciliationService {
  readonly #cipher: FieldCipher;
  readonly #config: ApiConfig["payoutReconciliation"];
  readonly #adapters: ChainAdapters;

  constructor(
    private readonly database: DatabaseClient,
    config: ApiConfig = loadApiConfig(),
    adapters?: ChainAdapters,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.#cipher = new FieldCipher(config.dataProtection.payoutDestination.keyring, "base64url");
    this.#config = config.payoutReconciliation;
    this.#adapters = adapters ?? createChainAdapters(config.payoutReconciliation);
  }

  /** One scheduled run: claim due transfers, check each against its chain, persist the verdicts. */
  async runBatch(): Promise<PayoutReconciliationBatchResult> {
    const ids = await this.claimDue(this.now());
    const result = {
      claimed: ids.length,
      matched: 0,
      mismatched: 0,
      pending: 0,
      sourceUnavailable: 0,
      skipped: 0,
      failed: 0,
    };
    for (const id of ids) {
      try {
        const outcome = await this.reconcile(id);
        if (outcome === "MATCHED") result.matched += 1;
        else if (outcome === "MISMATCH") result.mismatched += 1;
        else if (outcome === "PENDING") result.pending += 1;
        else if (outcome === "SOURCE_UNAVAILABLE") result.sourceUnavailable += 1;
        else result.skipped += 1;
      } catch (error: unknown) {
        result.failed += 1;
        console.error(
          JSON.stringify({
            event: "payout_reconciliation_transfer_failed",
            transferId: id,
            error: error instanceof Error ? error.name : "UnknownError",
          }),
        );
      }
    }
    return Object.freeze(result);
  }

  /** Leases up to a batch of due transfers; another API instance skips what is leased. */
  private async claimDue(now: Date): Promise<readonly string[]> {
    return withTransaction(this.database.pool, async (transaction) => {
      const claimed = await transaction.query<{ id: string } & QueryResultRow>(
        `WITH due AS (
           SELECT transfer.id
             FROM payout_provider_transfers transfer
             JOIN payout_requests payout ON payout.id = transfer.payout_id AND payout.status = 'PAID'
            WHERE transfer.reconciliation_status IN ('PENDING','SOURCE_UNAVAILABLE')
              AND (transfer.reconciliation_next_attempt_at IS NULL
                   OR transfer.reconciliation_next_attempt_at <= $1)
            ORDER BY COALESCE(transfer.reconciliation_next_attempt_at, transfer.created_at), transfer.id
            LIMIT $2
            FOR UPDATE OF transfer SKIP LOCKED)
         UPDATE payout_provider_transfers transfer
            SET reconciliation_next_attempt_at = $1::timestamptz + make_interval(secs => $3)
           FROM due WHERE transfer.id = due.id
         RETURNING transfer.id`,
        [now, this.#config.batchSize, CLAIM_LEASE_SECONDS],
      );
      return claimed.rows.map((row) => row.id);
    });
  }

  private async reconcile(
    transferId: string,
  ): Promise<"MATCHED" | "MISMATCH" | "PENDING" | "SOURCE_UNAVAILABLE" | "SKIPPED"> {
    const loaded = await this.database.query<TransferRow>(
      `SELECT transfer.id,transfer.payout_id,transfer.provider,transfer.provider_reference,
              transfer.asset_quantity::text,transfer.btc_usd_rate::text,
              payout.trader_net_amount::text,transfer.created_at,
              GREATEST(transfer.created_at, COALESCE((SELECT max(resolution.created_at)
                 FROM payout_reconciliation_resolutions resolution
                WHERE resolution.transfer_id = transfer.id), transfer.created_at)) AS grace_anchor,
              transfer.reconciliation_status,transfer.reconciliation_attempts,
              transfer.version::text AS version,
              payout.user_id,payout.asset,payout.network,payout.wallet_address_encrypted,
              payout.funded_account_id,
              COALESCE(payout.approved_at,payout.processing_at,payout.requested_at) AS approved_at
         FROM payout_provider_transfers transfer
         JOIN payout_requests payout ON payout.id = transfer.payout_id
        WHERE transfer.id = $1`,
      [transferId],
    );
    const transfer = loaded.rows[0];
    if (transfer === undefined) return "SKIPPED";
    const checkedAt = this.now();
    const decision = await this.decide(transfer, checkedAt);
    return this.persist(transfer, decision, checkedAt);
  }

  private async decide(transfer: TransferRow, checkedAt: Date): Promise<Decision> {
    const evidenceBase = { checkedAt: checkedAt.toISOString() };
    const rail: PayoutRail | null = resolvePayoutRail(transfer.asset, transfer.network);
    if (rail === null) {
      return {
        kind: "MISMATCH",
        reason: "NETWORK_UNSUPPORTED",
        evidence: { ...evidenceBase, reason: "NETWORK_UNSUPPORTED" },
        payoutChain: null,
      };
    }
    const reference = normalizePayoutTxReference(rail, transfer.provider_reference ?? "");
    if (reference === null) {
      return {
        kind: "MISMATCH",
        reason: "TX_REFERENCE_FORMAT_INVALID",
        evidence: { ...evidenceBase, chain: rail.chain, reason: "TX_REFERENCE_FORMAT_INVALID" },
        payoutChain: rail.chain,
      };
    }
    const chainConfig = this.#config.chains[rail.chain];
    const adapter = this.#adapters[rail.chain];
    let verdict: ChainVerdict;
    try {
      const destination = this.#cipher.decrypt(transfer.wallet_address_encrypted);
      const lookup = await adapter.lookup(reference);
      verdict = evaluateChainTransfer(
        {
          rail,
          destination,
          // USDT: derived from the payout's net, not from the operator's typed value (D-53);
          // BTC: the quantity the admin recorded (D-48).
          quantity:
            expectedUsdtQuantity(rail, transfer.trader_net_amount) ?? transfer.asset_quantity,
          requiredConfirmations: chainConfig.confirmations,
          firmWallet: chainConfig.firmWallet,
          notBefore: transfer.approved_at,
        },
        lookup,
      );
    } catch (error: unknown) {
      // A failing data source, a missing decryption key or a bad firm-wallet setting says nothing
      // about the transfer: retry later and let the source-unavailable alert show it.
      const kind =
        error instanceof ChainSourceError
          ? error.kind
          : error instanceof ChainVerificationConfigurationError
            ? "FIRM_WALLET_CONFIGURATION"
            : "INTERNAL_ERROR";
      return {
        kind: "SOURCE_UNAVAILABLE",
        evidence: { ...evidenceBase, chain: rail.chain, reason: "SOURCE_UNAVAILABLE", kind },
      };
    }
    const evidence = {
      ...verdict.evidence,
      ...evidenceBase,
      source: adapter.source,
      outcome: verdict.outcome,
      reason: verdict.reason,
    };
    if (verdict.outcome === "MATCHED") return { kind: "MATCHED", evidence };
    if (
      verdict.outcome === "MISMATCH" &&
      verdict.reason !== null &&
      verdict.reason !== "UNCONFIRMED"
    ) {
      return { kind: "MISMATCH", reason: verdict.reason, evidence, payoutChain: rail.chain };
    }
    // Not found, or found but not confirmed enough: wait out the grace period, then it is a mismatch.
    const elapsedSeconds = (checkedAt.getTime() - transfer.grace_anchor.getTime()) / 1000;
    if (elapsedSeconds >= this.#config.graceSeconds) {
      const reason: MismatchReason =
        verdict.evidence["found"] === true ? "UNCONFIRMED_AFTER_GRACE" : "TX_NOT_FOUND";
      return {
        kind: "MISMATCH",
        reason,
        evidence: {
          ...evidence,
          outcome: "MISMATCH",
          reason,
          graceSeconds: this.#config.graceSeconds,
        },
        payoutChain: rail.chain,
      };
    }
    return { kind: "PENDING", evidence };
  }

  private persist(
    transfer: TransferRow,
    decision: Decision,
    checkedAt: Date,
  ): Promise<"MATCHED" | "MISMATCH" | "PENDING" | "SOURCE_UNAVAILABLE" | "SKIPPED"> {
    return withTransaction(this.database.pool, async (transaction) => {
      const locked = await transaction.query<
        {
          reconciliation_status: string;
          reconciliation_attempts: number;
          version: string;
          provider_reference: string | null;
        } & QueryResultRow
      >(
        `SELECT reconciliation_status,reconciliation_attempts,version::text AS version,
                provider_reference
           FROM payout_provider_transfers WHERE id=$1 FOR UPDATE`,
        [transfer.id],
      );
      const row = locked.rows[0];
      // Resolved or finalised by someone else while the chain was being asked.
      if (
        row === undefined ||
        (row.reconciliation_status !== "PENDING" &&
          row.reconciliation_status !== "SOURCE_UNAVAILABLE")
      )
        return "SKIPPED";
      // P-07: an admin resolution (a corrected reference, or a REQUEUE that restarts the grace
      // period) or another worker changed the row after this verdict's inputs were read. The
      // verdict is stale: write nothing and raise no flag; the next run decides on the new state.
      if (
        row.version !== transfer.version ||
        row.provider_reference !== transfer.provider_reference
      )
        return "SKIPPED";
      const attempts = row.reconciliation_attempts + 1;
      const final = decision.kind === "MATCHED" || decision.kind === "MISMATCH";
      const status =
        decision.kind === "MISMATCH"
          ? "RECONCILIATION_MISMATCH"
          : decision.kind === "MATCHED"
            ? "MATCHED"
            : decision.kind;
      const nextAttempt = final
        ? null
        : new Date(checkedAt.getTime() + backoffSeconds(this.#config, attempts) * 1000);
      await transaction.query(
        `UPDATE payout_provider_transfers
            SET reconciliation_status=$2,reconciliation_evidence=$3::jsonb,
                reconciliation_attempts=$4,reconciliation_next_attempt_at=$5,reconciled_at=$6,
                last_reconciled_at=$7,updated_at=$7,version=version+1
          WHERE id=$1`,
        [
          transfer.id,
          status,
          JSON.stringify(decision.evidence),
          attempts,
          nextAttempt,
          final ? checkedAt : null,
          checkedAt,
        ],
      );
      if (decision.kind === "MISMATCH") {
        await this.flagMismatch(transaction, transfer, decision, checkedAt);
      }
      return decision.kind;
    });
  }

  /** The hold on the user's next payout (D-44): a risk flag naming the payout, idempotent per resolution generation. */
  private async flagMismatch(
    transaction: DatabaseTransaction,
    transfer: TransferRow,
    decision: Extract<Decision, { kind: "MISMATCH" }>,
    checkedAt: Date,
  ): Promise<void> {
    const generation =
      (
        await transaction.query<{ count: number } & QueryResultRow>(
          "SELECT count(*)::int AS count FROM payout_reconciliation_resolutions WHERE transfer_id=$1",
          [transfer.id],
        )
      ).rows[0]?.count ?? 0;
    const accounts =
      transfer.funded_account_id === null
        ? []
        : (
            await transaction.query<{ trading_account_id: string } & QueryResultRow>(
              "SELECT trading_account_id FROM funded_account_instances WHERE funded_account_id=$1",
              [transfer.funded_account_id],
            )
          ).rows.map((row) => row.trading_account_id);
    const reference = transfer.provider_reference ?? "";
    const flag = await recordRiskFlag(transaction, {
      flagType: "PAYOUT_RECONCILIATION_MISMATCH",
      detector: "PAYOUT_RECONCILIATION",
      dedupeKey: `PAYOUT_RECONCILIATION_MISMATCH:${transfer.payout_id}:${generation}`,
      subjectUserId: transfer.user_id,
      tradingAccountIds: accounts,
      payoutId: transfer.payout_id,
      score: 100,
      holdsPayouts: true,
      // Ids, codes, amounts and a truncated reference only: never a wallet, name or address.
      evidence: {
        transferId: transfer.id,
        payoutId: transfer.payout_id,
        reason: decision.reason,
        chain: decision.payoutChain,
        asset: transfer.asset,
        expectedQuantity: decision.evidence["expectedQuantity"] ?? transfer.asset_quantity,
        observedQuantities: decision.evidence["observedQuantities"] ?? null,
        confirmations: decision.evidence["confirmations"] ?? null,
        transactionReference: `${reference.slice(0, 10)}…`,
        resolutionGeneration: generation,
      },
      detectedAt: checkedAt,
    });
    console.error(
      JSON.stringify({
        event: "payout_reconciliation_mismatch",
        transferId: transfer.id,
        payoutId: transfer.payout_id,
        reason: decision.reason,
        riskFlagId: flag.id,
      }),
    );
  }

  /** Admin read model: the reconciliation state of every paid transfer, newest first. */
  async listTransfers() {
    const rows = await this.database.query<
      {
        payout_id: string;
        transfer_id: string;
        reconciliation_status: string;
        reconciliation_evidence: Record<string, unknown>;
        reconciliation_attempts: number;
        reconciliation_next_attempt_at: Date | null;
        reconciled_at: Date | null;
        marked_paid_by_admin_id: string | null;
        provider_reference: string | null;
        asset: string;
        network: string;
        asset_quantity: string;
        btc_usd_rate: string | null;
        created_at: Date;
      } & QueryResultRow
    >(
      `SELECT payout_id,id AS transfer_id,reconciliation_status,reconciliation_evidence,
              reconciliation_attempts,reconciliation_next_attempt_at,reconciled_at,
              marked_paid_by_admin_id,provider_reference,asset,network,asset_quantity::text,
              btc_usd_rate::text,created_at
         FROM payout_provider_transfers
        ORDER BY created_at DESC, id LIMIT ${LISTING_LIMIT}`,
      [],
    );
    return Object.freeze(
      rows.rows.map((row) =>
        Object.freeze({
          payoutId: row.payout_id,
          transferId: row.transfer_id,
          reconciliationStatus: row.reconciliation_status,
          evidence: row.reconciliation_evidence,
          attempts: row.reconciliation_attempts,
          nextAttemptAt: row.reconciliation_next_attempt_at?.toISOString() ?? null,
          reconciledAt: row.reconciled_at?.toISOString() ?? null,
          markedPaidByAdminId: row.marked_paid_by_admin_id,
          providerReference: row.provider_reference,
          asset: row.asset,
          network: row.network,
          assetQuantity: row.asset_quantity,
          btcUsdRate: row.btc_usd_rate,
          markedPaidAt: row.created_at.toISOString(),
        }),
      ),
    );
  }

  /**
   * The audited way out of a final result. Never records an outcome: it sends the transfer back
   * to PENDING (optionally with a corrected transaction reference) so the chain decides again.
   * The risk flag a mismatch raised stays open until an admin reviews it (RISK_FLAGS_REVIEW).
   */
  resolve(input: PayoutReconciliationResolutionInput) {
    return withTransaction(this.database.pool, async (transaction) => {
      const locked = await transaction.query<
        {
          id: string;
          provider: string;
          provider_reference: string | null;
          asset_quantity: string;
          btc_usd_rate: string | null;
          reconciliation_status: string;
          reconciliation_evidence: Record<string, unknown>;
          asset: string;
          network: string;
        } & QueryResultRow
      >(
        `SELECT transfer.id,transfer.provider,transfer.provider_reference,
                transfer.asset_quantity::text,transfer.btc_usd_rate::text,
                transfer.reconciliation_status,transfer.reconciliation_evidence,
                payout.asset,payout.network
           FROM payout_provider_transfers transfer
           JOIN payout_requests payout ON payout.id = transfer.payout_id
          WHERE transfer.payout_id=$1 FOR UPDATE OF transfer`,
        [input.payoutId],
      );
      const transfer = locked.rows[0];
      if (transfer === undefined) throw new Error("PAYOUT_RECONCILIATION_NOT_FOUND");
      if (transfer.reconciliation_status === "PENDING")
        throw new Error("PAYOUT_RECONCILIATION_NOT_RESOLVABLE");
      let newReference: string | null = null;
      if (input.action === "CORRECT_REFERENCE") {
        newReference = assertPayoutTxReference(
          payoutRailOrRefuse(transfer),
          input.providerReference,
        );
        if (newReference === transfer.provider_reference)
          throw new Error("PAYOUT_RECONCILIATION_REFERENCE_UNCHANGED");
        await assertTxReferenceUnused(
          transaction,
          { id: input.payoutId, asset: transfer.asset, network: transfer.network },
          newReference,
        );
      }
      const resolutionId = randomUUID();
      await transaction.query(
        `INSERT INTO payout_reconciliation_resolutions
           (id,transfer_id,payout_id,admin_id,action,previous_status,previous_evidence,
            previous_provider_reference,new_provider_reference,reason,created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11)`,
        [
          resolutionId,
          transfer.id,
          input.payoutId,
          input.adminId,
          input.action,
          transfer.reconciliation_status,
          JSON.stringify(transfer.reconciliation_evidence),
          transfer.provider_reference,
          newReference,
          input.reason,
          input.at,
        ],
      );
      // The guard on payout_provider_transfers (migration 0055) accepts the reopening only inside
      // the transaction that holds this resolution.
      await transaction.query(
        "SELECT set_config('prop_venturas.payout_reconciliation_resolution_id',$1,true)",
        [resolutionId],
      );
      const reference = newReference ?? transfer.provider_reference;
      await transaction
        .query(
          `UPDATE payout_provider_transfers
            SET reconciliation_status='PENDING',reconciliation_evidence='{}'::jsonb,
                reconciliation_attempts=0,reconciliation_next_attempt_at=$2,reconciled_at=NULL,
                provider_reference=$3,request_fingerprint=$4,updated_at=$2,version=version+1
          WHERE id=$1`,
          [
            transfer.id,
            input.at,
            reference,
            transferRequestFingerprint({
              payoutId: input.payoutId,
              provider: transfer.provider,
              providerReference: reference ?? "",
              assetQuantity: transfer.asset_quantity,
              btcUsdRate: transfer.btc_usd_rate,
            }),
          ],
        )
        .catch(rethrowDuplicateTxReference);
      await recordAdminAuditEvent(transaction, {
        before: { reconciliationStatus: transfer.reconciliation_status },
        after: {
          reconciliationStatus: "PENDING",
          action: input.action,
          reason: input.reason,
          resolutionId,
        },
      });
      return Object.freeze({ resolutionId, reconciliationStatus: "PENDING" as const });
    });
  }
}
