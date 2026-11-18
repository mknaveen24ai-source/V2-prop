import { createHash, randomUUID } from "node:crypto";
import {
  allocateDisplayNumber,
  lockAccountsAndAssertRiskSettled,
  withTransaction,
  type DatabaseClient,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import { recordAdminAuditEvent } from "../../../platform/audit/index.js";
import { assertPayoutSeparationOfDuties } from "./payout-separation-of-duties.js";
import { payoutReleaseGateFromConfig, type PayoutReleaseGate } from "./payout-release-gate.js";
import {
  createPayoutComplianceCheck,
  type PayoutRequestComplianceCheck,
} from "../../compliance/infrastructure/payout-compliance-check.js";
import {
  canonicalPayoutDestination,
  configuredPayoutFirmWallets,
  type PayoutFirmWallets,
  payoutRailOrRefuse,
  transferRequestFingerprint,
  assertTxReferenceUnused,
  rethrowDuplicateTxReference,
  validatePaidAmount,
  validatePaidEvidence,
} from "./payout-transfer-evidence.js";
import { loadApiConfig, type ApiConfig } from "@propfirm/config/server";
import { FieldCipher } from "../../../platform/security/field-encryption.js";
import { decimalFromString } from "@propfirm/shared/decimal";
import { confirmPayoutDestination, type PayoutDestinationInput } from "../domain/index.js";

interface AwardAuthorityRow extends QueryResultRow {
  readonly id: string;
  readonly competition_id: string;
  readonly entry_id: string;
  readonly user_id: string;
  readonly participant_type: string;
  readonly placement: number;
  readonly reward_type: string;
  readonly configured_value: unknown;
  readonly award_status: string;
  readonly competition_status: string;
  readonly final_rank_validated: boolean;
  readonly entry_status: string;
  readonly rank_is_final: boolean;
  readonly prize_eligible: boolean;
  readonly prize_rank: number | null;
}

interface PrizePayoutRow extends QueryResultRow {
  readonly id: string;
  readonly public_payout_id: string;
  readonly idempotency_key: string;
  readonly user_id: string;
  readonly competition_prize_award_id: string;
  readonly requested_gross_amount: string;
  readonly eligible_gross_amount_snapshot: string;
  readonly eligibility_snapshot: Record<string, unknown>;
  readonly approved_gross_amount: string | null;
  readonly trader_net_amount: string | null;
  readonly firm_share: string | null;
  readonly asset: string;
  readonly network: string;
  readonly status: string;
  readonly requested_at: Date;
  readonly review_started_at: Date | null;
  readonly approved_at: Date | null;
  readonly processing_at: Date | null;
  readonly paid_at: Date | null;
  readonly rejected_at: Date | null;
  readonly cancelled_at: Date | null;
  readonly version: string | bigint;
  readonly competition_id?: string;
  readonly placement?: number;
}

const PAYOUT_SELECT = `
SELECT payout.id,payout.public_payout_id,payout.idempotency_key,payout.user_id,
       payout.competition_prize_award_id,payout.requested_gross_amount::text,
       payout.eligible_gross_amount_snapshot::text,payout.eligibility_snapshot,
       payout.approved_gross_amount::text,payout.trader_net_amount::text,
       payout.firm_share::text,payout.asset,payout.network,payout.status,payout.requested_at,
       payout.review_started_at,payout.approved_at,payout.processing_at,payout.paid_at,
       payout.rejected_at,payout.cancelled_at,payout.version,
       award.competition_id,award.placement
  FROM payout_requests payout
  JOIN competition_prize_awards award ON award.id=payout.competition_prize_award_id`;

function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}

function configuredAmount(value: unknown): string {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("COMPETITION_CASH_REWARD_CONFIGURATION_INVALID");
  }
  const config = value as Record<string, unknown>;
  if (config["currency"] !== "USD" || typeof config["amount"] !== "string") {
    throw new Error("COMPETITION_CASH_REWARD_CONFIGURATION_INVALID");
  }
  const amount = decimalFromString(config["amount"]);
  if (!amount.isPositive()) throw new Error("COMPETITION_CASH_REWARD_CONFIGURATION_INVALID");
  return amount.toFixed(8);
}

function result(row: PrizePayoutRow) {
  return Object.freeze({
    id: row.id,
    publicPayoutId: row.public_payout_id,
    payoutType: "COMPETITION_PRIZE" as const,
    competitionPrizeAwardId: row.competition_prize_award_id,
    competitionId: row.competition_id ?? null,
    placement: row.placement ?? null,
    userId: row.user_id,
    requestedGrossAmount: row.requested_gross_amount,
    eligibleGrossAmount: row.eligible_gross_amount_snapshot,
    approvedGrossAmount: row.approved_gross_amount,
    traderNetAmount: row.trader_net_amount,
    firmShare: row.firm_share,
    asset: row.asset,
    network: row.network,
    status: row.status,
    requestedAt: row.requested_at.toISOString(),
    reviewStartedAt: row.review_started_at?.toISOString() ?? null,
    approvedAt: row.approved_at?.toISOString() ?? null,
    processingAt: row.processing_at?.toISOString() ?? null,
    paidAt: row.paid_at?.toISOString() ?? null,
    rejectedAt: row.rejected_at?.toISOString() ?? null,
    cancelledAt: row.cancelled_at?.toISOString() ?? null,
    eligibility: row.eligibility_snapshot,
    version: row.version.toString(),
  });
}

async function awardAuthority(
  executor: Pick<DatabaseTransaction, "query">,
  awardId: string,
  lock: boolean,
): Promise<AwardAuthorityRow> {
  const selected = await executor.query<AwardAuthorityRow>(
    `SELECT award.id,award.competition_id,award.entry_id,award.user_id,award.participant_type,
            award.placement,award.reward_type,award.configured_value,award.status AS award_status,
            competition.status AS competition_status,competition.final_rank_validated,
            entry.status AS entry_status,rank.is_final AS rank_is_final,
            rank.prize_eligible,rank.prize_rank
       FROM competition_prize_awards award
       JOIN competitions competition ON competition.id=award.competition_id
       JOIN competition_entries entry ON entry.id=award.entry_id
       JOIN competition_rank_projections rank ON rank.entry_id=award.entry_id
      WHERE award.id=$1${lock ? " FOR UPDATE OF award,competition,entry,rank" : ""}`,
    [awardId],
  );
  const award = selected.rows[0];
  if (award === undefined) throw new Error("COMPETITION_PRIZE_AWARD_NOT_FOUND");
  return award;
}

function assertAwardEligible(award: AwardAuthorityRow): void {
  if (
    award.reward_type !== "CASH" ||
    award.participant_type !== "REAL" ||
    award.competition_status !== "COMPLETED" ||
    !award.final_rank_validated ||
    !award.rank_is_final ||
    !award.prize_eligible ||
    award.prize_rank !== award.placement ||
    ["DISQUALIFIED", "WITHDRAWN"].includes(award.entry_status)
  ) {
    throw new Error("COMPETITION_PRIZE_NOT_ELIGIBLE");
  }
}

/** Account first (C3): the award's competition account is locked and its risk outcome proven
 * settled before any award or payout row is locked. */
async function settleAwardAccount(transaction: DatabaseTransaction, awardId: string) {
  const entry = await transaction.query<{ trading_account_id: string } & QueryResultRow>(
    `SELECT entry.trading_account_id FROM competition_prize_awards award
       JOIN competition_entries entry ON entry.id=award.entry_id WHERE award.id=$1`,
    [awardId],
  );
  if (entry.rows[0] === undefined) throw new Error("COMPETITION_PRIZE_AWARD_NOT_FOUND");
  await lockAccountsAndAssertRiskSettled(transaction, [entry.rows[0].trading_account_id]);
}

async function payoutById(
  executor: Pick<DatabaseTransaction, "query">,
  payoutId: string,
  lock = false,
): Promise<PrizePayoutRow> {
  const selected = await executor.query<PrizePayoutRow>(
    `${PAYOUT_SELECT} WHERE payout.id=$1 AND payout.payout_type='COMPETITION_PRIZE'${
      lock ? " FOR UPDATE OF payout" : ""
    }`,
    [payoutId],
  );
  const payout = selected.rows[0];
  if (payout === undefined) throw new Error("PAYOUT_NOT_FOUND");
  return payout;
}

async function appendStatusEvent(
  transaction: DatabaseTransaction,
  input: Readonly<{
    payoutId: string;
    fromStatus: string | null;
    toStatus: string;
    actorType: string;
    actorId: string;
    reason?: string;
    at: Date;
  }>,
): Promise<void> {
  await transaction.query(
    `INSERT INTO payout_status_events
       (id,payout_id,from_status,to_status,actor_type,actor_id,reason,created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      randomUUID(),
      input.payoutId,
      input.fromStatus,
      input.toStatus,
      input.actorType,
      input.actorId,
      input.reason ?? null,
      input.at,
    ],
  );
}

async function appendOutbox(
  transaction: DatabaseTransaction,
  eventType: string,
  payoutId: string,
  payload: Readonly<Record<string, unknown>>,
  at: Date,
): Promise<void> {
  await transaction.query(
    `INSERT INTO outbox_messages
       (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
     VALUES ($1,$2,'Payout',$3,$4::jsonb,$5,$5,0)`,
    [randomUUID(), eventType, payoutId, JSON.stringify(payload), at],
  );
}

export class DrizzleCompetitionPrizePayoutService {
  readonly #cipher: FieldCipher;

  constructor(
    private readonly database: DatabaseClient,
    protection: ApiConfig["dataProtection"]["payoutDestination"] = loadApiConfig().dataProtection
      .payoutDestination,
    private readonly releaseGate: PayoutReleaseGate = payoutReleaseGateFromConfig(),
    private readonly requestCompliance: PayoutRequestComplianceCheck = createPayoutComplianceCheck(
      loadApiConfig(),
    ),
    /** P-09F: the firm's own payout wallets, refused as a destination (read on first request). */
    private readonly firmWallets: () => PayoutFirmWallets = configuredPayoutFirmWallets(),
  ) {
    this.#cipher = new FieldCipher(protection.keyring, "base64url");
  }

  request(input: {
    readonly userId: string;
    readonly awardId: string;
    readonly destination: PayoutDestinationInput;
    readonly idempotencyKey: string;
    readonly passwordReentryVerified: boolean;
    readonly requestedAt: Date;
    /** Trusted client address, for the F-03 IP-country gate (unused until a resolver is wired). */
    readonly clientIp?: string | undefined;
  }) {
    if (!input.passwordReentryVerified) throw new Error("PAYOUT_PASSWORD_REENTRY_REQUIRED");
    const destination = canonicalPayoutDestination(
      confirmPayoutDestination(input.destination),
      this.firmWallets,
    );
    const requestFingerprint = fingerprint({ awardId: input.awardId, destination });
    return withTransaction(this.database.pool, async (transaction) => {
      await settleAwardAccount(transaction, input.awardId);
      const award = await awardAuthority(transaction, input.awardId, true);
      assertAwardEligible(award);
      if (award.user_id !== input.userId) throw new Error("COMPETITION_PRIZE_AWARD_NOT_FOUND");
      const existing = await transaction.query<PrizePayoutRow>(
        `${PAYOUT_SELECT}
          WHERE payout.payout_type='COMPETITION_PRIZE'
            AND (payout.idempotency_key=$1 OR payout.competition_prize_award_id=$2)
          FOR UPDATE OF payout`,
        [input.idempotencyKey, input.awardId],
      );
      const replay = existing.rows[0];
      if (replay !== undefined) {
        if (
          replay.user_id !== input.userId ||
          replay.competition_prize_award_id !== input.awardId ||
          replay.eligibility_snapshot["requestFingerprint"] !== requestFingerprint
        ) {
          throw new Error("IDEMPOTENCY_KEY_REUSED");
        }
        return result(replay);
      }
      if (award.award_status !== "READY") throw new Error("COMPETITION_PRIZE_NOT_READY");
      const kyc = await transaction.query(
        `SELECT 1 FROM kyc_cases
          WHERE user_id=$1 AND trigger_type='COMPETITION' AND status='APPROVED' LIMIT 1`,
        [input.userId],
      );
      if (kyc.rowCount !== 1) throw new Error("PAYOUT_KYC_REQUIRED");
      // F-03: restricted country (KYC, profile, IP) and age of the COMPETITION KYC case.
      await this.requestCompliance.assertRequestCompliant(transaction, {
        userId: input.userId,
        fundedAccountId: null,
        clientIp: input.clientIp,
      });
      const amount = configuredAmount(award.configured_value);
      const payoutId = randomUUID();
      const publicNumber = await allocateDisplayNumber(transaction, "COMPETITION_PAYOUT");
      const eligibilitySnapshot = Object.freeze({
        version: 1,
        policy: "COMPETITION_PRIZE_EXACT_AWARD",
        requestFingerprint,
        competitionId: award.competition_id,
        entryId: award.entry_id,
        placement: award.placement,
        awardId: award.id,
        kycStatus: "APPROVED",
      });
      await transaction.query(
        `INSERT INTO payout_requests
           (id,public_payout_id,idempotency_key,user_id,payout_type,funded_account_id,
            scaling_cycle_id,competition_prize_award_id,requested_gross_amount,
            eligible_gross_amount_snapshot,eligibility_snapshot,reserved_gross_amount,
            approved_gross_amount,trader_net_amount,firm_share,forfeited_amount,amount_currency,
            split_trader_pct,split_firm_pct,asset,network,wallet_address_encrypted,
            wallet_normalized_hash,status,requested_at,version)
         VALUES ($1,$2,$3,$4,'COMPETITION_PRIZE',NULL,NULL,$5,$6,$6,$7::jsonb,$6,NULL,$6,
                 '0.00000000','0.00000000','USD','100.00000000','0.00000000',$8,$9,$10,$11,
                 'REQUESTED',$12,0)`,
        [
          payoutId,
          `PZ-CP-${publicNumber.toString().padStart(8, "0")}`,
          input.idempotencyKey,
          input.userId,
          award.id,
          amount,
          JSON.stringify(eligibilitySnapshot),
          destination.asset,
          destination.network,
          this.#cipher.encrypt(destination.walletNormalized),
          fingerprint(destination.walletNormalized),
          input.requestedAt,
        ],
      );
      const claimed = await transaction.query(
        `UPDATE competition_prize_awards
            SET status='FULFILLING',failure_code=NULL,fulfillment_claim_id=$2,
                fulfillment_started_at=$3,version=version+1
          WHERE id=$1 AND status='READY'`,
        [award.id, payoutId, input.requestedAt],
      );
      if (claimed.rowCount !== 1) throw new Error("COMPETITION_PRIZE_NOT_READY");
      await appendStatusEvent(transaction, {
        payoutId,
        fromStatus: null,
        toStatus: "REQUESTED",
        actorType: "TRADER",
        actorId: input.userId,
        at: input.requestedAt,
      });
      await transaction.query(
        `INSERT INTO competition_audit_events
           (id,competition_id,entry_id,event_type,actor_type,actor_id,after_snapshot,created_at)
         VALUES ($1,$2,$3,'CASH_PRIZE_PAYOUT_REQUESTED','TRADER',$4,$5::jsonb,$6)`,
        [
          randomUUID(),
          award.competition_id,
          award.entry_id,
          input.userId,
          JSON.stringify({
            awardId: award.id,
            payoutId,
            amount,
            asset: destination.asset,
            network: destination.network,
          }),
          input.requestedAt,
        ],
      );
      await appendOutbox(
        transaction,
        "CompetitionPrizePayoutRequested",
        payoutId,
        {
          payoutId,
          awardId: award.id,
          competitionId: award.competition_id,
          userId: input.userId,
          amount,
        },
        input.requestedAt,
      );
      return result(await payoutById(transaction, payoutId));
    });
  }

  async listForTrader(userId: string) {
    const selected = await this.database.query<PrizePayoutRow>(
      `${PAYOUT_SELECT}
        WHERE payout.user_id=$1 AND payout.payout_type='COMPETITION_PRIZE'
        ORDER BY payout.requested_at DESC`,
      [userId],
    );
    return Object.freeze(selected.rows.map(result));
  }

  async adminQueue() {
    const selected = await this.database.query<PrizePayoutRow>(
      `${PAYOUT_SELECT} WHERE payout.payout_type='COMPETITION_PRIZE'
        ORDER BY payout.requested_at DESC`,
      [],
    );
    return Object.freeze(selected.rows.map(result));
  }

  transition(input: {
    readonly payoutId: string;
    readonly expectedVersion: bigint;
    readonly adminId: string;
    readonly action: "START_REVIEW" | "APPROVE" | "REJECT" | "CANCEL" | "MARK_PROCESSING";
    readonly reason: string;
    readonly at: Date;
  }) {
    return withTransaction(this.database.pool, async (transaction) => {
      // Progress toward money leaving needs a settled risk outcome; reject/cancel never do.
      if (input.action !== "REJECT" && input.action !== "CANCEL")
        await settleAwardAccount(
          transaction,
          (await payoutById(transaction, input.payoutId)).competition_prize_award_id,
        );
      const payout = await payoutById(transaction, input.payoutId, true);
      if (BigInt(payout.version) !== input.expectedVersion) throw new Error("PAYOUT_STALE_REVIEW");
      const transitions: Record<typeof input.action, readonly [readonly string[], string]> = {
        START_REVIEW: [["REQUESTED"], "UNDER_REVIEW"],
        APPROVE: [["UNDER_REVIEW"], "APPROVED"],
        REJECT: [["UNDER_REVIEW"], "REJECTED"],
        CANCEL: [["REQUESTED", "UNDER_REVIEW", "APPROVED"], "CANCELLED"],
        MARK_PROCESSING: [["APPROVED"], "PROCESSING"],
      };
      const [allowed, resultingStatus] = transitions[input.action];
      if (!allowed.includes(payout.status)) throw new Error("PAYOUT_INVALID_STATE");
      await assertPayoutSeparationOfDuties(transaction, payout.id, input.adminId, resultingStatus);
      const award = await awardAuthority(transaction, payout.competition_prize_award_id, true);
      assertAwardEligible(award);
      if (resultingStatus === "APPROVED" || resultingStatus === "PROCESSING")
        await this.releaseGate.assertReleasable(transaction, {
          payoutId: payout.id,
          userId: payout.user_id,
        });
      if (resultingStatus === "APPROVED" || resultingStatus === "PROCESSING") {
        const kyc = await transaction.query(
          `SELECT 1 FROM kyc_cases
            WHERE user_id=$1 AND trigger_type='COMPETITION' AND status='APPROVED' LIMIT 1`,
          [payout.user_id],
        );
        if (kyc.rowCount !== 1) throw new Error("PAYOUT_KYC_REQUIRED");
      }
      const timestampColumn: Readonly<Record<string, string>> = {
        UNDER_REVIEW: "review_started_at",
        APPROVED: "approved_at",
        PROCESSING: "processing_at",
        REJECTED: "rejected_at",
        CANCELLED: "cancelled_at",
      };
      const approvedSql =
        resultingStatus === "APPROVED" ? ",approved_gross_amount=requested_gross_amount" : "";
      const column = timestampColumn[resultingStatus];
      if (column === undefined) throw new Error("PAYOUT_INVALID_STATE");
      const updated = await transaction.query(
        `UPDATE payout_requests SET status=$2,${column}=$3,version=version+1${approvedSql}
          WHERE id=$1 AND status=$4 AND version=$5`,
        [
          input.payoutId,
          resultingStatus,
          input.at,
          payout.status,
          input.expectedVersion.toString(),
        ],
      );
      if (updated.rowCount !== 1) throw new Error("PAYOUT_STALE_REVIEW");
      if (["APPROVED", "REJECTED", "CANCELLED"].includes(resultingStatus)) {
        await transaction.query(
          `INSERT INTO payout_reviews
             (id,payout_id,admin_id,decision,original_requested_amount,eligible_amount_snapshot,
              approved_amount,forfeited_amount,profit_treatment,internal_reason,
              customer_safe_reason,created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'0.00000000',$8,$9,$10,$11)`,
          [
            randomUUID(),
            payout.id,
            input.adminId,
            resultingStatus === "APPROVED"
              ? "APPROVE_EXACT"
              : resultingStatus === "REJECTED"
                ? "REJECT_KEEP"
                : "CANCEL",
            payout.requested_gross_amount,
            payout.eligible_gross_amount_snapshot,
            resultingStatus === "APPROVED" ? payout.requested_gross_amount : null,
            resultingStatus === "REJECTED" ? "KEEP" : null,
            input.reason,
            resultingStatus === "APPROVED" ? null : input.reason,
            input.at,
          ],
        );
      }
      if (resultingStatus === "REJECTED" || resultingStatus === "CANCELLED") {
        await transaction.query(
          `UPDATE competition_prize_awards
              SET status='FAILED',failure_code=$2,version=version+1
            WHERE id=$1 AND status='FULFILLING'`,
          [award.id, `PAYOUT_${resultingStatus}`],
        );
      }
      await appendStatusEvent(transaction, {
        payoutId: payout.id,
        fromStatus: payout.status,
        toStatus: resultingStatus,
        actorType: "ADMIN",
        actorId: input.adminId,
        reason: input.reason,
        at: input.at,
      });
      await appendOutbox(
        transaction,
        `CompetitionPrizePayout${resultingStatus}`,
        payout.id,
        {
          payoutId: payout.id,
          awardId: award.id,
          competitionId: award.competition_id,
          status: resultingStatus,
        },
        input.at,
      );
      await recordAdminAuditEvent(transaction, {
        before: { status: payout.status, version: payout.version.toString() },
        after: { status: resultingStatus, action: input.action, reason: input.reason },
      });
      return result(await payoutById(transaction, payout.id));
    });
  }

  markPaid(rawInput: {
    readonly payoutId: string;
    readonly expectedVersion: bigint;
    readonly adminId: string;
    readonly provider: string;
    readonly providerReference: string;
    readonly providerIdempotencyKey: string;
    readonly assetQuantity: string;
    /** D-48: required for BTC (audit evidence), refused for USDT. */
    readonly btcUsdRate?: string | undefined;
    readonly at: Date;
  }) {
    return withTransaction(this.database.pool, async (transaction) => {
      const discovered = await payoutById(transaction, rawInput.payoutId);
      // A recorded payment replays unchanged; a new completion needs a settled risk outcome.
      if (discovered.status !== "PAID")
        await settleAwardAccount(transaction, discovered.competition_prize_award_id);
      const payout = await payoutById(transaction, rawInput.payoutId, true);
      // P-02 (D-05): a known rail and a transaction reference of the payout network's shape.
      const input = { ...rawInput, ...validatePaidEvidence(payout, rawInput) };
      if (payout.status === "PAID") {
        const replay = await transaction.query<
          {
            provider_idempotency_key: string;
            request_fingerprint: string;
            outcome_state: string;
          } & QueryResultRow
        >(
          `SELECT provider_idempotency_key,request_fingerprint,outcome_state
             FROM payout_provider_transfers WHERE payout_id=$1`,
          [payout.id],
        );
        const transfer = replay.rows[0];
        if (
          transfer?.provider_idempotency_key === input.providerIdempotencyKey &&
          transfer.request_fingerprint ===
            transferRequestFingerprint({
              payoutId: payout.id,
              provider: input.provider,
              providerReference: input.providerReference,
              assetQuantity: input.assetQuantity,
              btcUsdRate: input.btcUsdRate,
            }) &&
          transfer.outcome_state === "CONFIRMED"
        ) {
          await recordAdminAuditEvent(transaction, {
            after: { status: "PAID", idempotentReplay: true },
          });
          return result(payout);
        }
        throw new Error("PAYOUT_PROVIDER_EVIDENCE_CONFLICT");
      }
      if (BigInt(payout.version) !== input.expectedVersion || payout.status !== "PROCESSING")
        throw new Error("PAYOUT_STALE_REVIEW");
      await assertPayoutSeparationOfDuties(transaction, payout.id, input.adminId, "PAID");
      // D-48: the quantity on chain is the trader net exactly (USDT) or the recorded BTC quantity.
      const paidAmount = validatePaidAmount(payoutRailOrRefuse(payout), payout, input);
      await assertTxReferenceUnused(transaction, payout, input.providerReference);
      const award = await awardAuthority(transaction, payout.competition_prize_award_id, true);
      assertAwardEligible(award);
      await this.releaseGate.assertReleasable(transaction, {
        payoutId: payout.id,
        userId: payout.user_id,
      });
      const kyc = await transaction.query(
        `SELECT 1 FROM kyc_cases WHERE user_id=$1 AND trigger_type='COMPETITION' AND status='APPROVED' LIMIT 1`,
        [payout.user_id],
      );
      if (kyc.rowCount !== 1) throw new Error("PAYOUT_KYC_REQUIRED");
      if (payout.approved_gross_amount === null || payout.trader_net_amount === null)
        throw new Error("PAYOUT_INVALID_STATE");
      const transferFingerprint = transferRequestFingerprint({
        payoutId: payout.id,
        provider: input.provider,
        providerReference: input.providerReference,
        assetQuantity: input.assetQuantity,
        btcUsdRate: paidAmount.btcUsdRate,
      });
      // P-02: the transfer starts PENDING on-chain reconciliation (migration 0055) and records
      // who marked it paid; the payout itself stays PAID whatever the chain later says (D-44).
      await transaction
        .query(
          `INSERT INTO payout_provider_transfers
           (id,payout_id,provider,provider_idempotency_key,provider_reference,status,outcome_state,
            request_fingerprint,asset_quantity,asset,network,network_fee_quantity,
            network_fee_asset,created_at,updated_at,last_reconciled_at,version,
            marked_paid_by_admin_id,btc_usd_rate,reconciliation_next_attempt_at)
         VALUES ($1,$2,$3,$4,$5,'CONFIRMED','CONFIRMED',$6,$7,$8,$9,NULL,NULL,$10,$10,$10,0,
                 $11,$12,$10)
         ON CONFLICT (payout_id) DO NOTHING`,
          [
            randomUUID(),
            payout.id,
            input.provider,
            input.providerIdempotencyKey,
            input.providerReference,
            transferFingerprint,
            input.assetQuantity,
            payout.asset,
            payout.network,
            input.at,
            input.adminId,
            paidAmount.btcUsdRate,
          ],
        )
        .catch(rethrowDuplicateTxReference);
      const transfer = await transaction.query<
        {
          provider_idempotency_key: string;
          request_fingerprint: string;
          outcome_state: string;
        } & QueryResultRow
      >(
        `SELECT provider_idempotency_key,request_fingerprint,outcome_state
           FROM payout_provider_transfers WHERE payout_id=$1 FOR UPDATE`,
        [payout.id],
      );
      if (
        transfer.rows[0]?.provider_idempotency_key !== input.providerIdempotencyKey ||
        transfer.rows[0].request_fingerprint !== transferFingerprint ||
        transfer.rows[0].outcome_state !== "CONFIRMED"
      ) {
        throw new Error("PAYOUT_PROVIDER_EVIDENCE_CONFLICT");
      }
      const ledgerTransactionId = randomUUID();
      await transaction.query(
        `INSERT INTO ledger_transactions
           (id,transaction_type,source_type,source_id,idempotency_key,status,description,
            occurred_at,posted_at,metadata,created_at)
         VALUES ($1,'COMPETITION_PRIZE_PAYOUT','PAYOUT',$2,$3,'POSTED','Competition prize payout',$4,$4,$5::jsonb,$4)`,
        [
          ledgerTransactionId,
          payout.id,
          `competition-prize-paid:${payout.id}`,
          input.at,
          JSON.stringify({
            competitionId: award.competition_id,
            awardId: award.id,
            providerReference: input.providerReference,
          }),
        ],
      );
      await transaction.query(
        `INSERT INTO ledger_entries
           (id,ledger_transaction_id,ledger_scope,account_id,user_id,entry_type,direction,
            amount,currency,metadata,created_at)
         VALUES ($1,$2,'PLATFORM',NULL,NULL,'COMPETITION_PRIZE_EXPENSE','DEBIT',$3,'USD',$4::jsonb,$5),
                ($6,$2,'TRADER_PAYOUT',NULL,$7,'COMPETITION_PRIZE_PAYABLE','CREDIT',$3,'USD',$4::jsonb,$5)`,
        [
          randomUUID(),
          ledgerTransactionId,
          payout.approved_gross_amount,
          JSON.stringify({ competitionId: award.competition_id, awardId: award.id }),
          input.at,
          randomUUID(),
          payout.user_id,
        ],
      );
      const updated = await transaction.query(
        `UPDATE payout_requests SET status='PAID',paid_at=$2,reserved_gross_amount='0.00000000',version=version+1
          WHERE id=$1 AND status='PROCESSING' AND version=$3`,
        [payout.id, input.at, input.expectedVersion.toString()],
      );
      if (updated.rowCount !== 1) throw new Error("PAYOUT_STALE_REVIEW");
      const fulfilled = await transaction.query(
        `UPDATE competition_prize_awards SET status='FULFILLED',failure_code=NULL,fulfilled_at=$2,version=version+1
          WHERE id=$1 AND status='FULFILLING'`,
        [award.id, input.at],
      );
      if (fulfilled.rowCount !== 1) throw new Error("COMPETITION_PRIZE_AWARD_STATE_INVALID");
      await appendStatusEvent(transaction, {
        payoutId: payout.id,
        fromStatus: "PROCESSING",
        toStatus: "PAID",
        actorType: "ADMIN",
        actorId: input.adminId,
        reason: `Provider confirmation ${input.providerReference}`,
        at: input.at,
      });
      await transaction.query(
        `INSERT INTO competition_audit_events
           (id,competition_id,entry_id,event_type,actor_type,actor_id,after_snapshot,created_at)
         VALUES ($1,$2,$3,'CASH_PRIZE_PAID','SUPER_ADMIN',$4,$5::jsonb,$6)`,
        [
          randomUUID(),
          award.competition_id,
          award.entry_id,
          input.adminId,
          JSON.stringify({
            awardId: award.id,
            payoutId: payout.id,
            providerReference: input.providerReference,
          }),
          input.at,
        ],
      );
      await appendOutbox(
        transaction,
        "CompetitionPrizePayoutPaid",
        payout.id,
        { payoutId: payout.id, awardId: award.id, competitionId: award.competition_id },
        input.at,
      );
      await recordAdminAuditEvent(transaction, {
        before: { status: "PROCESSING", version: input.expectedVersion.toString() },
        after: {
          status: "PAID",
          provider: input.provider,
          providerReference: input.providerReference,
          assetQuantity: input.assetQuantity,
          btcUsdRate: paidAmount.btcUsdRate,
          awardId: award.id,
        },
      });
      return result(await payoutById(transaction, payout.id));
    });
  }
}
