import { Logger } from "@nestjs/common";
import { loadApiConfig, type ApiConfig } from "@propfirm/config/server";
import {
  normalizeKycIdentity,
  normalizePhone,
  normalizeWalletForLinkage,
  syncPlainIdentitySignals,
  upsertIdentitySignals,
  type FraudExecutor,
  type IdentitySignalInput,
  type IdentitySignalScope,
  type QueryResultRow,
} from "@propfirm/database";
import { FieldCipher } from "../../platform/security/field-encryption.js";

const PAGE = 2_000;

interface KycRow extends QueryResultRow {
  readonly id: string;
  readonly user_id: string;
  readonly first_name_encrypted: string;
  readonly last_name_encrypted: string;
  readonly date_of_birth_encrypted: string;
  readonly phone_encrypted: string;
  readonly submitted_at: Date;
}

interface WalletRow extends QueryResultRow {
  readonly id: string;
  readonly user_id: string;
  readonly wallet_address_encrypted: string;
  readonly requested_at: Date;
}

export class IdentitySignalDecryptionError extends Error {
  override readonly name = "IdentitySignalDecryptionError";
  readonly code = "RISK_FLAG_SCAN_UNAVAILABLE";
}

/**
 * F-01 (D-37): observes the linkage signals. KYC identity, KYC phone and payout wallets are
 * encrypted at rest, so only the API (which holds those keyrings) can read them; each value is
 * decrypted, normalised, blind-indexed with the identity-linkage HMAC key and discarded. Email,
 * device and IP need no decryption and are read by the database package. Incremental when
 * `since` is given, restricted to one user when `userId` is given, and idempotent either way.
 *
 * A value that cannot be decrypted is counted, never logged (no value, no user id). A scan for a
 * single user (the check before a payout step) treats that as a failure, because a payout must
 * not proceed on evidence the system could not read.
 */
export class IdentitySignalSync {
  readonly #logger = new Logger(IdentitySignalSync.name);
  readonly #kyc: FieldCipher;
  readonly #payout: FieldCipher;
  readonly #hmacKey: Buffer;

  constructor(protection: ApiConfig["dataProtection"] = loadApiConfig().dataProtection) {
    this.#kyc = new FieldCipher(protection.kyc.keyring, "base64");
    this.#payout = new FieldCipher(protection.payoutDestination.keyring, "base64url");
    this.#hmacKey = Buffer.from(protection.identityLinkage.hmacKeyBase64, "base64");
  }

  async sync(executor: FraudExecutor, scope: IdentitySignalScope): Promise<Record<string, number>> {
    const plain = await syncPlainIdentitySignals(executor, this.#hmacKey, scope);
    const userId = scope.userId ?? null;
    let kycIdentity = 0;
    let phone = 0;
    let wallet = 0;
    let decryptFailures = 0;

    let after: string | null = null;
    for (;;) {
      const page: { rows: KycRow[] } = await executor.query<KycRow>(
        `SELECT s.id::text,c.user_id::text,s.first_name_encrypted,s.last_name_encrypted,
                s.date_of_birth_encrypted,s.phone_encrypted,s.submitted_at
           FROM kyc_submissions s JOIN kyc_cases c ON c.id=s.kyc_case_id
          WHERE ($1::timestamptz IS NULL OR s.submitted_at>=$1) AND ($2::uuid IS NULL OR c.user_id=$2)
            AND ($3::uuid IS NULL OR s.id>$3::uuid) ORDER BY s.id LIMIT $4`,
        [scope.since, userId, after, PAGE],
      );
      const inputs: IdentitySignalInput[] = [];
      for (const row of page.rows) {
        try {
          const identity = normalizeKycIdentity(
            this.#kyc.decrypt(row.first_name_encrypted),
            this.#kyc.decrypt(row.last_name_encrypted),
            this.#kyc.decrypt(row.date_of_birth_encrypted),
          );
          if (identity !== null) {
            inputs.push({
              userId: row.user_id,
              type: "KYC_IDENTITY",
              canonicalValue: identity,
              source: "kyc_submission",
              observedAt: row.submitted_at,
            });
            kycIdentity += 1;
          }
          const normalizedPhone = normalizePhone(this.#kyc.decrypt(row.phone_encrypted));
          if (normalizedPhone !== null) {
            inputs.push({
              userId: row.user_id,
              type: "PHONE",
              canonicalValue: normalizedPhone,
              source: "kyc_submission",
              observedAt: row.submitted_at,
            });
            phone += 1;
          }
        } catch {
          decryptFailures += 1;
        }
      }
      await upsertIdentitySignals(executor, this.#hmacKey, inputs);
      if (page.rows.length < PAGE) break;
      after = page.rows[page.rows.length - 1]!.id;
    }

    after = null;
    for (;;) {
      const page: { rows: WalletRow[] } = await executor.query<WalletRow>(
        `SELECT id::text,user_id::text,wallet_address_encrypted,requested_at FROM payout_requests
          WHERE ($1::timestamptz IS NULL OR requested_at>=$1) AND ($2::uuid IS NULL OR user_id=$2)
            AND ($3::uuid IS NULL OR id>$3::uuid) ORDER BY id LIMIT $4`,
        [scope.since, userId, after, PAGE],
      );
      const inputs: IdentitySignalInput[] = [];
      for (const row of page.rows) {
        try {
          const canonical = normalizeWalletForLinkage(
            this.#payout.decrypt(row.wallet_address_encrypted),
          );
          if (canonical !== null) {
            inputs.push({
              userId: row.user_id,
              type: "PAYOUT_WALLET",
              canonicalValue: canonical,
              source: "payout_request",
              observedAt: row.requested_at,
            });
            wallet += 1;
          }
        } catch {
          decryptFailures += 1;
        }
      }
      await upsertIdentitySignals(executor, this.#hmacKey, inputs);
      if (page.rows.length < PAGE) break;
      after = page.rows[page.rows.length - 1]!.id;
    }

    if (decryptFailures > 0) {
      this.#logger.error(
        JSON.stringify({ event: "IDENTITY_SIGNAL_DECRYPT_FAILED", decryptFailures }),
      );
      if (userId !== null)
        throw new IdentitySignalDecryptionError("A linkage signal could not be read");
    }
    return {
      email: plain.email,
      device: plain.device,
      ip: plain.ip,
      kycIdentity,
      phone,
      payoutWallet: wallet,
      decryptFailures,
    };
  }
}
