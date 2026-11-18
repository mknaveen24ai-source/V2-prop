/**
 * Affiliate withdrawals: request, reserve, decide and record evidence (PV-ROLLING-MODEL-002 spec 18.6,
 * D7; design 4.3, 5).
 *
 * Recognized commission is available upfront (D7): `available = commission_recognized -
 * withdrawal_reserved - withdrawal_paid`. A request of at least 100.00000000 USD (inclusive, any
 * weekday) reserves its amount through the `apply_withdrawal_counters` trigger. No trading-account,
 * KYC-of-trading, subscription, open-position, split or Proceed predicate applies, so a customer's
 * terminal account never blocks a withdrawal.
 *
 * NOTHING HERE SENDS FUNDS. This service only records a request, reserves the amount, records an
 * Admin decision and records transfer evidence that someone else produced. `CONFIRMED` evidence moves
 * the request to PAID and posts the journal; a retry after an unknown outcome records evidence only
 * and can never create a second `SENT_UNCONFIRMED` attempt or a second transfer.
 *
 * Lock order (design 5): the `affiliate_renewal_progress` row first, then the request row. Commission
 * recognition locks only the progress row, so no cycle exists. No external call runs in a lock
 * transaction.
 */
import { createHash, randomUUID } from "node:crypto";
import { loadApiConfig, type ApiConfig } from "@propfirm/config/server";
import { withTransaction } from "@propfirm/database";
import type { DatabaseClient, DatabaseTransaction, QueryResultRow } from "@propfirm/database";
import { moneyFromString, moneyToString } from "@propfirm/shared/pricing";
import { FieldCipher } from "../../platform/security/field-encryption.js";
import {
  canonicalPayoutDestination,
  configuredPayoutFirmWallets,
  type PayoutFirmWallets,
  payoutRailOrRefuse,
} from "../payouts/infrastructure/payout-transfer-evidence.js";
import {
  assertPayoutTxReference,
  confirmPayoutDestination,
  type PayoutDestinationInput,
} from "../payouts/domain/index.js";

export const WITHDRAWAL_MINIMUM = "100.00000000";

export type AffiliateWithdrawalErrorCode =
  | "AFFILIATE_PROFILE_NOT_FOUND"
  | "WITHDRAWAL_AMOUNT_INVALID"
  | "WITHDRAWAL_BELOW_MINIMUM"
  | "WITHDRAWAL_INSUFFICIENT_AVAILABLE"
  | "WITHDRAWAL_KEY_INVALID"
  | "IDEMPOTENCY_CONFLICT"
  | "WITHDRAWAL_NOT_FOUND"
  | "WITHDRAWAL_STATE_INVALID"
  | "WITHDRAWAL_VERSION_CONFLICT"
  | "WITHDRAWAL_REASON_INVALID"
  | "WITHDRAWAL_EVIDENCE_INVALID"
  | "WITHDRAWAL_REFERENCE_ALREADY_USED";

export class AffiliateWithdrawalError extends Error {
  readonly code: AffiliateWithdrawalErrorCode;
  constructor(code: AffiliateWithdrawalErrorCode, detail?: string) {
    super(detail === undefined ? code : `${code}: ${detail}`);
    this.name = "AffiliateWithdrawalError";
    this.code = code;
  }
}

export type WithdrawalStatus = "REQUESTED" | "APPROVED" | "REJECTED" | "PAYMENT_UNKNOWN" | "PAID";
export type AttemptOutcome = "SENT_UNCONFIRMED" | "CONFIRMED" | "NOT_SENT_PROVEN";

/** A withdrawal as it is shown: never the wallet address (network, asset and the hash tail only). */
export interface WithdrawalView {
  readonly id: string;
  readonly affiliateId: string;
  readonly amount: string;
  readonly status: WithdrawalStatus;
  readonly destinationNetwork: string;
  readonly destinationAsset: string;
  readonly walletHashTail: string;
  readonly requestedAt: Date;
  readonly decidedAt: Date | null;
  readonly decidedByAdminId: string | null;
  readonly decisionReason: string | null;
  readonly settledAt: Date | null;
  readonly settlementReference: string | null;
  readonly ledgerTransactionId: string | null;
  readonly version: number;
}

export interface AffiliateBalance {
  readonly affiliateId: string;
  readonly lifetimeRenewals: string;
  readonly achievedTier: number;
  readonly commissionRecognized: string;
  readonly withdrawalReserved: string;
  readonly withdrawalPaid: string;
  /** recognized - reserved - paid. */
  readonly available: string;
}

export interface WithdrawalAttemptView {
  readonly id: string;
  readonly withdrawalId: string;
  readonly attemptNumber: number;
  readonly outcome: AttemptOutcome;
  readonly providerReference: string | null;
  readonly evidenceFingerprint: string;
  readonly recordedByAdminId: string;
  readonly recordedAt: Date;
}

interface RequestRow extends QueryResultRow {
  readonly id: string;
  readonly affiliate_id: string;
  readonly amount: string;
  readonly status: WithdrawalStatus;
  readonly request_fingerprint: string;
  readonly destination_network: string;
  readonly destination_asset: string;
  readonly wallet_normalized_hash: string;
  readonly requested_at: Date;
  readonly decided_at: Date | null;
  readonly decided_by_admin_id: string | null;
  readonly decision_reason: string | null;
  readonly settled_at: Date | null;
  readonly settlement_reference: string | null;
  readonly ledger_transaction_id: string | null;
  readonly version: string;
}

interface AttemptRow extends QueryResultRow {
  readonly id: string;
  readonly withdrawal_id: string;
  readonly attempt_number: number;
  readonly outcome: AttemptOutcome;
  readonly provider_reference: string | null;
  readonly evidence_fingerprint: string;
  readonly recorded_by_admin_id: string;
  readonly recorded_at: Date;
}

const REQUEST_COLUMNS = `id, affiliate_id, amount::text AS amount, status, request_fingerprint, destination_network,
  destination_asset, wallet_normalized_hash, requested_at, decided_at, decided_by_admin_id, decision_reason,
  settled_at, settlement_reference, ledger_transaction_id, version::text AS version`;
const ATTEMPT_COLUMNS = `id, withdrawal_id, attempt_number, outcome, provider_reference, evidence_fingerprint,
  recorded_by_admin_id, recorded_at`;

function toView(row: RequestRow): WithdrawalView {
  return Object.freeze({
    id: row.id,
    affiliateId: row.affiliate_id,
    amount: moneyToString(moneyFromString(row.amount)),
    status: row.status,
    destinationNetwork: row.destination_network,
    destinationAsset: row.destination_asset,
    walletHashTail: row.wallet_normalized_hash.slice(-4),
    requestedAt: row.requested_at,
    decidedAt: row.decided_at,
    decidedByAdminId: row.decided_by_admin_id,
    decisionReason: row.decision_reason,
    settledAt: row.settled_at,
    settlementReference: row.settlement_reference,
    ledgerTransactionId: row.ledger_transaction_id,
    version: Number(row.version),
  });
}

function toAttempt(row: AttemptRow): WithdrawalAttemptView {
  return Object.freeze({
    id: row.id,
    withdrawalId: row.withdrawal_id,
    attemptNumber: row.attempt_number,
    outcome: row.outcome,
    providerReference: row.provider_reference,
    evidenceFingerprint: row.evidence_fingerprint,
    recordedByAdminId: row.recorded_by_admin_id,
    recordedAt: row.recorded_at,
  });
}

/** The payout service's wallet hash: sha256 of the JSON-encoded normalized wallet. */
function walletHash(walletNormalized: string): string {
  return createHash("sha256").update(JSON.stringify(walletNormalized), "utf8").digest("hex");
}

function requestFingerprint(input: {
  affiliateId: string;
  amount: string;
  walletHash: string;
  network: string;
  asset: string;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        affiliateId: input.affiliateId,
        amount: input.amount,
        walletHash: input.walletHash,
        network: input.network,
        asset: input.asset,
      }),
      "utf8",
    )
    .digest("hex");
}

function validReason(reason: string): string {
  const trimmed = reason.trim();
  if (trimmed.length < 3 || trimmed.length > 1000)
    throw new AffiliateWithdrawalError("WITHDRAWAL_REASON_INVALID");
  return trimmed;
}

function isMoneyCheckViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "23514" &&
    typeof (error as { constraint?: unknown }).constraint === "string" &&
    (error as { constraint: string }).constraint.includes("affiliate_renewal_progress_money")
  );
}

export class AffiliateWithdrawalService {
  readonly #cipher: FieldCipher;

  constructor(
    private readonly database: DatabaseClient,
    protection: ApiConfig["dataProtection"]["payoutDestination"] = loadApiConfig().dataProtection
      .payoutDestination,
    /** P-09F: the firm's own payout wallets, refused as a destination (read on first request). */
    private readonly firmWallets: () => PayoutFirmWallets = configuredPayoutFirmWallets(),
  ) {
    this.#cipher = new FieldCipher(protection.keyring, "base64url");
  }

  private transaction<T>(operation: (tx: DatabaseTransaction) => Promise<T>): Promise<T> {
    return withTransaction(this.database.pool, operation, { maximumAttempts: 3 });
  }

  // ---------------------------------------------------------------- reads

  /** The affiliate's recognized, reserved, paid and available commission. `null` without a profile. */
  async balanceForUser(userId: string): Promise<AffiliateBalance | null> {
    const profile = (
      await this.database.query<{ id: string } & QueryResultRow>(
        "SELECT id FROM affiliate_profiles WHERE user_id = $1",
        [userId],
      )
    ).rows[0];
    if (profile === undefined) return null;
    const row = (
      await this.database.query<
        {
          lifetime_renewals: string;
          achieved_tier: number;
          commission_recognized: string;
          withdrawal_reserved: string;
          withdrawal_paid: string;
        } & QueryResultRow
      >(
        `SELECT lifetime_renewals::text AS lifetime_renewals, achieved_tier, commission_recognized::text AS commission_recognized,
                withdrawal_reserved::text AS withdrawal_reserved, withdrawal_paid::text AS withdrawal_paid
           FROM affiliate_renewal_progress WHERE affiliate_id = $1`,
        [profile.id],
      )
    ).rows[0];
    const zero = "0.00000000";
    const recognized = moneyFromString(row?.commission_recognized ?? zero);
    const reserved = moneyFromString(row?.withdrawal_reserved ?? zero);
    const paid = moneyFromString(row?.withdrawal_paid ?? zero);
    return Object.freeze({
      affiliateId: profile.id,
      lifetimeRenewals: row?.lifetime_renewals ?? "0",
      achievedTier: row?.achieved_tier ?? 0,
      commissionRecognized: moneyToString(recognized),
      withdrawalReserved: moneyToString(reserved),
      withdrawalPaid: moneyToString(paid),
      available: moneyToString(recognized.minus(reserved).minus(paid)),
    });
  }

  async listForUser(userId: string): Promise<readonly WithdrawalView[]> {
    const rows = await this.database.query<RequestRow>(
      `SELECT ${REQUEST_COLUMNS} FROM affiliate_withdrawal_requests
        WHERE affiliate_id = (SELECT id FROM affiliate_profiles WHERE user_id = $1)
        ORDER BY requested_at DESC, id DESC`,
      [userId],
    );
    return rows.rows.map(toView);
  }

  async listByStatus(status: WithdrawalStatus | null): Promise<readonly WithdrawalView[]> {
    const rows = await this.database.query<RequestRow>(
      `SELECT ${REQUEST_COLUMNS} FROM affiliate_withdrawal_requests
        WHERE ($1::text IS NULL OR status = $1) ORDER BY requested_at DESC, id DESC LIMIT 200`,
      [status],
    );
    return rows.rows.map(toView);
  }

  async attempts(withdrawalId: string): Promise<readonly WithdrawalAttemptView[]> {
    const rows = await this.database.query<AttemptRow>(
      `SELECT ${ATTEMPT_COLUMNS} FROM affiliate_withdrawal_attempts WHERE withdrawal_id = $1 ORDER BY attempt_number`,
      [withdrawalId],
    );
    return rows.rows.map(toAttempt);
  }

  // ---------------------------------------------------------------- request

  /**
   * Requests a withdrawal and reserves the amount. Replay by `(affiliate, idempotencyKey)` returns the
   * original row; the same key with a different request is `IDEMPOTENCY_CONFLICT`.
   */
  async request(
    userId: string,
    input: {
      readonly amount: string;
      readonly destination: PayoutDestinationInput;
      readonly idempotencyKey: string;
    },
  ): Promise<{ withdrawal: WithdrawalView; replayed: boolean }> {
    const key = input.idempotencyKey.trim();
    if (key.length < 1 || key.length > 200)
      throw new AffiliateWithdrawalError("WITHDRAWAL_KEY_INVALID");
    let amount: string;
    try {
      const parsed = moneyFromString(input.amount);
      if (!parsed.equals(parsed.toDecimalPlaces(8))) throw new Error("scale");
      amount = moneyToString(parsed);
    } catch {
      throw new AffiliateWithdrawalError("WITHDRAWAL_AMOUNT_INVALID");
    }
    if (moneyFromString(amount).lt(moneyFromString(WITHDRAWAL_MINIMUM)))
      throw new AffiliateWithdrawalError("WITHDRAWAL_BELOW_MINIMUM");
    const destination = canonicalPayoutDestination(
      confirmPayoutDestination(input.destination),
      this.firmWallets,
    );
    const wallet = walletHash(destination.walletNormalized);

    return this.transaction(async (tx) => {
      const profile = (
        await tx.query<{ id: string; status: string } & QueryResultRow>(
          "SELECT id, status FROM affiliate_profiles WHERE user_id = $1",
          [userId],
        )
      ).rows[0];
      if (profile === undefined || profile.status !== "ACTIVE")
        throw new AffiliateWithdrawalError("AFFILIATE_PROFILE_NOT_FOUND");
      const fingerprint = requestFingerprint({
        affiliateId: profile.id,
        amount,
        walletHash: wallet,
        network: destination.network,
        asset: destination.asset,
      });
      // The canonical serialization point: the progress row (created empty on first use).
      await tx.query(
        `INSERT INTO affiliate_renewal_progress (affiliate_id, updated_at) VALUES ($1, public.prop_venturas_risk_now())
           ON CONFLICT (affiliate_id) DO NOTHING`,
        [profile.id],
      );
      const progress = (
        await tx.query<
          {
            commission_recognized: string;
            withdrawal_reserved: string;
            withdrawal_paid: string;
          } & QueryResultRow
        >(
          `SELECT commission_recognized::text AS commission_recognized, withdrawal_reserved::text AS withdrawal_reserved,
                  withdrawal_paid::text AS withdrawal_paid
             FROM affiliate_renewal_progress WHERE affiliate_id = $1 FOR UPDATE`,
          [profile.id],
        )
      ).rows[0];
      if (progress === undefined) throw new Error("AFFILIATE_PROGRESS_MISSING");

      const prior = (
        await tx.query<RequestRow>(
          `SELECT ${REQUEST_COLUMNS} FROM affiliate_withdrawal_requests WHERE affiliate_id = $1 AND idempotency_key = $2`,
          [profile.id, key],
        )
      ).rows[0];
      if (prior !== undefined) {
        if (prior.request_fingerprint !== fingerprint)
          throw new AffiliateWithdrawalError("IDEMPOTENCY_CONFLICT");
        return { withdrawal: toView(prior), replayed: true };
      }

      const available = moneyFromString(progress.commission_recognized)
        .minus(moneyFromString(progress.withdrawal_reserved))
        .minus(moneyFromString(progress.withdrawal_paid));
      if (moneyFromString(amount).gt(available))
        throw new AffiliateWithdrawalError("WITHDRAWAL_INSUFFICIENT_AVAILABLE");

      try {
        const row = (
          await tx.query<RequestRow>(
            `INSERT INTO affiliate_withdrawal_requests
               (id, affiliate_id, amount, status, idempotency_key, request_fingerprint, destination_network,
                destination_asset, wallet_address_encrypted, wallet_normalized_hash, requested_at, version)
             VALUES ($1, $2, $3::numeric, 'REQUESTED', $4, $5, $6, $7, $8, $9, public.prop_venturas_risk_now(), 0)
             RETURNING ${REQUEST_COLUMNS}`,
            [
              randomUUID(),
              profile.id,
              amount,
              key,
              fingerprint,
              destination.network,
              destination.asset,
              this.#cipher.encrypt(destination.walletNormalized),
              wallet,
            ],
          )
        ).rows[0];
        if (row === undefined) throw new Error("WITHDRAWAL_NOT_RECORDED");
        return { withdrawal: toView(row), replayed: false };
      } catch (error) {
        // The money CHECK on the progress row is the backstop of the availability test above.
        if (isMoneyCheckViolation(error))
          throw new AffiliateWithdrawalError("WITHDRAWAL_INSUFFICIENT_AVAILABLE");
        throw error;
      }
    });
  }

  // ---------------------------------------------------------------- Admin decision

  /**
   * REQUESTED -> APPROVED or REJECTED (a REJECTED request releases its reservation exactly once, in
   * the trigger); APPROVED -> REJECTED while no transfer evidence exists. `expectedVersion` is the
   * request version the Admin saw; a duplicate decision is a conflict, never a second effect.
   */
  async decide(
    adminId: string,
    id: string,
    input: { action: "APPROVE" | "REJECT"; reason: string; expectedVersion: number },
  ): Promise<WithdrawalView> {
    const reason = validReason(input.reason);
    return await this.transaction(async (tx) => {
      const target = await this.lockWithdrawal(tx, id);
      if (target.version !== String(input.expectedVersion))
        throw new AffiliateWithdrawalError("WITHDRAWAL_VERSION_CONFLICT");
      const allowed =
        input.action === "APPROVE"
          ? target.status === "REQUESTED"
          : target.status === "REQUESTED" || target.status === "APPROVED";
      if (!allowed) throw new AffiliateWithdrawalError("WITHDRAWAL_STATE_INVALID");
      const next: WithdrawalStatus = input.action === "APPROVE" ? "APPROVED" : "REJECTED";
      const row = (
        await tx.query<RequestRow>(
          `UPDATE affiliate_withdrawal_requests
              SET status = $2, decided_at = COALESCE(decided_at, public.prop_venturas_risk_now()),
                  decided_by_admin_id = $3, decision_reason = $4, version = version + 1
            WHERE id = $1 RETURNING ${REQUEST_COLUMNS}`,
          [id, next, adminId, reason],
        )
      ).rows[0];
      if (row === undefined) throw new AffiliateWithdrawalError("WITHDRAWAL_NOT_FOUND");
      return toView(row);
    });
  }

  // ---------------------------------------------------------------- transfer evidence

  /**
   * Records evidence about a transfer that finance made outside this system. It never sends funds.
   *
   * - `SENT_UNCONFIRMED`: APPROVED -> PAYMENT_UNKNOWN. At most one such attempt exists: a repeat (any
   *   retry after an unknown outcome) returns the existing attempt and writes nothing.
   * - `CONFIRMED` (needs `providerReference`, validated for the payout rail): APPROVED or
   *   PAYMENT_UNKNOWN -> PAID, posts DEBIT `AFFILIATE_PAYABLE` / CREDIT `AFFILIATE_PAYOUT_CLEARING`
   *   under key `affiliate-withdrawal:<id>`, and moves the reservation to paid.
   * - `NOT_SENT_PROVEN`: PAYMENT_UNKNOWN -> REJECTED, releasing the reservation once.
   * A replay with the same outcome and evidence fingerprint returns the recorded attempt.
   */
  async recordAttempt(
    adminId: string,
    id: string,
    input: {
      readonly outcome: AttemptOutcome;
      readonly providerReference?: string | undefined;
      readonly evidenceFingerprint: string;
      readonly safeNote?: string | undefined;
    },
  ): Promise<{ withdrawal: WithdrawalView; attempt: WithdrawalAttemptView; replayed: boolean }> {
    if (!/^[0-9a-f]{64}$/.test(input.evidenceFingerprint))
      throw new AffiliateWithdrawalError("WITHDRAWAL_EVIDENCE_INVALID", "fingerprint");
    if (!["SENT_UNCONFIRMED", "CONFIRMED", "NOT_SENT_PROVEN"].includes(input.outcome))
      throw new AffiliateWithdrawalError("WITHDRAWAL_EVIDENCE_INVALID", "outcome");
    if (input.outcome === "CONFIRMED" && (input.providerReference ?? "").trim().length === 0)
      throw new AffiliateWithdrawalError("WITHDRAWAL_EVIDENCE_INVALID", "providerReference");
    const note = input.safeNote === undefined ? null : input.safeNote.trim().slice(0, 500) || null;
    return await this.transaction(async (tx) => {
      const target = await this.lockWithdrawal(tx, id);
      const existing = await tx.query<AttemptRow>(
        `SELECT ${ATTEMPT_COLUMNS} FROM affiliate_withdrawal_attempts WHERE withdrawal_id = $1 ORDER BY attempt_number`,
        [id],
      );
      const replay = existing.rows.find(
        (row) =>
          row.outcome === input.outcome &&
          (input.outcome === "SENT_UNCONFIRMED" ||
            row.evidence_fingerprint === input.evidenceFingerprint),
      );
      if (replay !== undefined)
        return { withdrawal: toView(target), attempt: toAttempt(replay), replayed: true };

      const allowed: Record<AttemptOutcome, readonly WithdrawalStatus[]> = {
        SENT_UNCONFIRMED: ["APPROVED"],
        CONFIRMED: ["APPROVED", "PAYMENT_UNKNOWN"],
        NOT_SENT_PROVEN: ["PAYMENT_UNKNOWN"],
      };
      if (!allowed[input.outcome].includes(target.status))
        throw new AffiliateWithdrawalError("WITHDRAWAL_STATE_INVALID");

      let reference: string | null = null;
      if (input.outcome !== "NOT_SENT_PROVEN" && input.providerReference !== undefined) {
        const rail = payoutRailOrRefuse({
          asset: target.destination_asset,
          network: target.destination_network,
        });
        try {
          reference = assertPayoutTxReference(rail, input.providerReference.trim());
        } catch {
          throw new AffiliateWithdrawalError("WITHDRAWAL_EVIDENCE_INVALID", "providerReference");
        }
      }
      // A CONFIRMED attempt repeating a reference an earlier SENT_UNCONFIRMED attempt of this same
      // withdrawal already carries keeps the reference on the request only (the attempt index is unique).
      const attemptReference =
        reference !== null && existing.rows.some((row) => row.provider_reference === reference)
          ? null
          : reference;
      const attemptNumber = existing.rows.length + 1;
      let attempt: AttemptRow | undefined;
      try {
        attempt = (
          await tx.query<AttemptRow>(
            `INSERT INTO affiliate_withdrawal_attempts
               (id, withdrawal_id, attempt_number, outcome, provider_reference, evidence_fingerprint,
                recorded_by_admin_id, recorded_at, safe_note)
             VALUES ($1, $2, $3, $4, $5, $6, $7, public.prop_venturas_risk_now(), $8) RETURNING ${ATTEMPT_COLUMNS}`,
            [
              randomUUID(),
              id,
              attemptNumber,
              input.outcome,
              attemptReference,
              input.evidenceFingerprint,
              adminId,
              note,
            ],
          )
        ).rows[0];
      } catch (error) {
        if ((error as { code?: unknown }).code === "23505")
          throw new AffiliateWithdrawalError("WITHDRAWAL_REFERENCE_ALREADY_USED");
        throw error;
      }
      if (attempt === undefined) throw new Error("WITHDRAWAL_ATTEMPT_NOT_RECORDED");

      let row: RequestRow | undefined;
      if (input.outcome === "SENT_UNCONFIRMED") {
        row = (
          await tx.query<RequestRow>(
            `UPDATE affiliate_withdrawal_requests SET status = 'PAYMENT_UNKNOWN', version = version + 1
              WHERE id = $1 AND status = 'APPROVED' RETURNING ${REQUEST_COLUMNS}`,
            [id],
          )
        ).rows[0];
      } else if (input.outcome === "NOT_SENT_PROVEN") {
        row = (
          await tx.query<RequestRow>(
            `UPDATE affiliate_withdrawal_requests SET status = 'REJECTED', version = version + 1
              WHERE id = $1 AND status = 'PAYMENT_UNKNOWN' RETURNING ${REQUEST_COLUMNS}`,
            [id],
          )
        ).rows[0];
      } else {
        if (reference === null)
          throw new AffiliateWithdrawalError("WITHDRAWAL_EVIDENCE_INVALID", "providerReference");
        const journal = await this.postPaymentJournal(tx, target);
        try {
          row = (
            await tx.query<RequestRow>(
              `UPDATE affiliate_withdrawal_requests
                  SET status = 'PAID', settled_at = public.prop_venturas_risk_now(), settlement_reference = $2,
                      ledger_transaction_id = $3, version = version + 1
                WHERE id = $1 AND status IN ('APPROVED', 'PAYMENT_UNKNOWN') RETURNING ${REQUEST_COLUMNS}`,
              [id, reference, journal],
            )
          ).rows[0];
        } catch (error) {
          if ((error as { code?: unknown }).code === "23505")
            throw new AffiliateWithdrawalError("WITHDRAWAL_REFERENCE_ALREADY_USED");
          throw error;
        }
      }
      if (row === undefined) throw new AffiliateWithdrawalError("WITHDRAWAL_STATE_INVALID");
      return { withdrawal: toView(row), attempt: toAttempt(attempt), replayed: false };
    });
  }

  // ---------------------------------------------------------------- internals

  /** Progress row first, then the request row (design 5 lock order). */
  private async lockWithdrawal(tx: DatabaseTransaction, id: string): Promise<RequestRow> {
    const owner = (
      await tx.query<{ affiliate_id: string } & QueryResultRow>(
        "SELECT affiliate_id FROM affiliate_withdrawal_requests WHERE id = $1",
        [id],
      )
    ).rows[0];
    if (owner === undefined) throw new AffiliateWithdrawalError("WITHDRAWAL_NOT_FOUND");
    await tx.query(
      "SELECT affiliate_id FROM affiliate_renewal_progress WHERE affiliate_id = $1 FOR UPDATE",
      [owner.affiliate_id],
    );
    const row = (
      await tx.query<RequestRow>(
        `SELECT ${REQUEST_COLUMNS} FROM affiliate_withdrawal_requests WHERE id = $1 FOR UPDATE`,
        [id],
      )
    ).rows[0];
    if (row === undefined) throw new AffiliateWithdrawalError("WITHDRAWAL_NOT_FOUND");
    return row;
  }

  private async postPaymentJournal(tx: DatabaseTransaction, target: RequestRow): Promise<string> {
    const key = `affiliate-withdrawal:${target.id}`;
    const header = randomUUID();
    const inserted = await tx.query<{ id: string } & QueryResultRow>(
      `INSERT INTO ledger_transactions
         (id, transaction_type, source_type, source_id, idempotency_key, status, occurred_at, posted_at, metadata, created_at)
       VALUES ($1, 'AFFILIATE_WITHDRAWAL_PAYMENT', 'AffiliateWithdrawal', $2, $3, 'POSTED',
               public.prop_venturas_risk_now(), public.prop_venturas_risk_now(), $4::jsonb, public.prop_venturas_risk_now())
       ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`,
      [header, target.id, key, JSON.stringify({ affiliateId: target.affiliate_id })],
    );
    if (inserted.rows[0] === undefined) {
      const prior = (
        await tx.query<{ id: string } & QueryResultRow>(
          "SELECT id FROM ledger_transactions WHERE idempotency_key = $1",
          [key],
        )
      ).rows[0];
      if (prior === undefined) throw new Error("AFFILIATE_WITHDRAWAL_JOURNAL_MISSING");
      return prior.id;
    }
    const user = (
      await tx.query<{ user_id: string } & QueryResultRow>(
        "SELECT user_id FROM affiliate_profiles WHERE id = $1",
        [target.affiliate_id],
      )
    ).rows[0];
    if (user === undefined) throw new Error("AFFILIATE_PROFILE_MISSING");
    for (const [scope, direction] of [
      ["AFFILIATE_PAYABLE", "DEBIT"],
      ["AFFILIATE_PAYOUT_CLEARING", "CREDIT"],
    ] as const) {
      await tx.query(
        `INSERT INTO ledger_entries
           (id, ledger_transaction_id, ledger_scope, user_id, entry_type, direction, amount, currency, created_at)
         VALUES ($1, $2, $3, $4, 'AFFILIATE_WITHDRAWAL_PAYMENT', $5, $6::numeric, 'USD', public.prop_venturas_risk_now())`,
        [randomUUID(), header, scope, user.user_id, direction, target.amount],
      );
    }
    return header;
  }
}
