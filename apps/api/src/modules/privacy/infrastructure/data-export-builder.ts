import type { DatabaseTransaction } from "@propfirm/database";
import type { FieldCipher } from "../../../platform/security/field-encryption.js";
import { profileName } from "../../users/application/profile-name.js";
import type { ZipEntry } from "./zip-writer.js";

/**
 * L-02 (D-46): everything personal the platform holds about ONE trader, as JSON files in a ZIP.
 *
 * Money and other numeric columns reach the file as the exact text PostgreSQL produced
 * (`to_jsonb(...)::text`, or `::text` casts): nothing numeric is ever parsed into a JS number.
 * Left out on purpose: password hashes, tokens and refresh secrets, KYC document images, staff
 * internal notes and reasons, other people's data, and the identity-linkage signals (one-way
 * hashes used for fraud checks). The README inside the archive says so.
 */
export const EXPORT_MAX_PLAINTEXT_BYTES = 256 * 1024 * 1024;
const PAGE_SIZE = 5_000;
const NIL_UUID = "00000000-0000-0000-0000-000000000000";

export interface ExportCiphers {
  /** KYC submissions (`base64` parts). */
  readonly kyc: FieldCipher;
  /** Payout destinations (`base64url` parts). */
  readonly payoutDestination: FieldCipher;
}

class SizeBudget {
  #used = 0;

  add(text: string): string {
    this.#used += Buffer.byteLength(text, "utf8");
    if (this.#used > EXPORT_MAX_PLAINTEXT_BYTES) throw new Error("DATA_EXPORT_TOO_LARGE");
    return text;
  }
}

/** A JSON array of the rows of `sql`, each serialised by PostgreSQL. */
async function jsonRows(
  transaction: DatabaseTransaction,
  budget: SizeBudget,
  sql: string,
  parameters: readonly unknown[],
): Promise<string> {
  const result = await transaction.query<{ doc: string }>(
    `SELECT to_jsonb(exported)::text AS doc FROM (${sql}) exported`,
    parameters,
  );
  return budget.add(`[${result.rows.map((row) => row.doc).join(",")}]`);
}

/** Same, for tables that can be large: keyset pages by id inside the snapshot transaction. */
async function jsonPages(
  transaction: DatabaseTransaction,
  budget: SizeBudget,
  select: string,
  from: string,
  parameters: readonly unknown[],
): Promise<string> {
  const documents: string[] = [];
  let after = NIL_UUID;
  for (;;) {
    const page = await transaction.query<{ doc: string; id: string }>(
      `SELECT ${select} AS doc, t.id::text AS id FROM ${from} AND t.id > $${parameters.length + 1}::uuid
        ORDER BY t.id LIMIT ${PAGE_SIZE}`,
      [...parameters, after],
    );
    for (const row of page.rows) documents.push(budget.add(row.doc));
    const last = page.rows.at(-1);
    if (last === undefined || page.rows.length < PAGE_SIZE) break;
    after = last.id;
  }
  return `[${documents.join(",")}]`;
}

function jsonObject(entries: Readonly<Record<string, string>>): string {
  return `{${Object.entries(entries)
    .map(([key, value]) => `${JSON.stringify(key)}:${value}`)
    .join(",")}}`;
}

export async function buildExportEntries(
  transaction: DatabaseTransaction,
  userId: string,
  ciphers: ExportCiphers,
  generatedAt: Date,
): Promise<readonly ZipEntry[]> {
  // One consistent snapshot for the whole archive.
  const budget = new SizeBudget();
  const accountIds = (
    await transaction.query<{ id: string }>(
      "SELECT id::text FROM trading_accounts WHERE user_id = $1 ORDER BY id",
      [userId],
    )
  ).rows.map((row) => row.id);
  const file = (name: string, text: string): ZipEntry => ({
    name,
    data: Buffer.from(text, "utf8"),
    modifiedAt: generatedAt,
  });

  // DB-02: the names are decrypted here (KYC keyring) and passed back in so PostgreSQL still
  // serialises the row with the same keys; an unreadable name is exported as null.
  const storedName = (
    await transaction.query<{
      first_name: string;
      last_name: string;
      first_name_encrypted: string | null;
      last_name_encrypted: string | null;
    }>(
      `SELECT first_name, last_name, first_name_encrypted, last_name_encrypted
         FROM trader_profiles WHERE user_id = $1`,
      [userId],
    )
  ).rows[0];
  const name =
    storedName === undefined
      ? { firstName: null, lastName: null }
      : profileName(storedName, ciphers.kyc);

  const profile = jsonObject({
    account: await jsonRows(
      transaction,
      budget,
      `SELECT id, display_number::text AS display_number, email_original AS email, email_verified_at,
              status, created_at, updated_at FROM users WHERE id = $1`,
      [userId],
    ),
    profile: await jsonRows(
      transaction,
      budget,
      `SELECT $2::text AS first_name, $3::text AS last_name, country_code,
              phone_encrypted IS NOT NULL AS has_phone_on_file,
              marketing_consent, terms_accepted_at, privacy_accepted_at, risk_disclosure_accepted_at,
              created_at, updated_at FROM trader_profiles WHERE user_id = $1`,
      [userId, name.firstName, name.lastName],
    ),
  });

  const submissions = await transaction.query<{
    id: string;
    kyc_case_id: string;
    submission_number: number;
    first_name_encrypted: string;
    last_name_encrypted: string;
    date_of_birth_encrypted: string;
    residential_address_encrypted: string;
    country_code: string;
    phone_encrypted: string;
    submitted_at: Date;
  }>(
    `SELECT submission.id, submission.kyc_case_id, submission.submission_number,
            submission.first_name_encrypted, submission.last_name_encrypted,
            submission.date_of_birth_encrypted, submission.residential_address_encrypted,
            submission.country_code, submission.phone_encrypted, submission.submitted_at
       FROM kyc_submissions submission JOIN kyc_cases kyc_case ON kyc_case.id = submission.kyc_case_id
      WHERE kyc_case.user_id = $1 ORDER BY submission.submitted_at, submission.id`,
    [userId],
  );
  const kyc = jsonObject({
    cases: await jsonRows(
      transaction,
      budget,
      `SELECT id, trigger_type, status, created_at, submitted_at, reviewed_at
         FROM kyc_cases WHERE user_id = $1 ORDER BY created_at, id`,
      [userId],
    ),
    submissions: budget.add(
      JSON.stringify(
        submissions.rows.map((row) => ({
          id: row.id,
          kycCaseId: row.kyc_case_id,
          submissionNumber: row.submission_number,
          firstName: ciphers.kyc.decrypt(row.first_name_encrypted),
          lastName: ciphers.kyc.decrypt(row.last_name_encrypted),
          dateOfBirth: ciphers.kyc.decrypt(row.date_of_birth_encrypted),
          residentialAddress: ciphers.kyc.decrypt(row.residential_address_encrypted),
          countryCode: row.country_code,
          phone: ciphers.kyc.decrypt(row.phone_encrypted),
          submittedAt: row.submitted_at,
        })),
      ),
    ),
    // Metadata only: the document images themselves are not part of the archive.
    documents: await jsonRows(
      transaction,
      budget,
      `SELECT document.id, document.kyc_submission_id, document.document_type, document.content_type,
              document.size_bytes::text AS size_bytes, document.scan_status, document.uploaded_at
         FROM kyc_documents document
         JOIN kyc_submissions submission ON submission.id = document.kyc_submission_id
         JOIN kyc_cases kyc_case ON kyc_case.id = submission.kyc_case_id
        WHERE kyc_case.user_id = $1 ORDER BY document.uploaded_at, document.id`,
      [userId],
    ),
    // The decision and what the reviewer told the trader; the internal reason is a staff note.
    reviews: await jsonRows(
      transaction,
      budget,
      `SELECT review.id, review.kyc_case_id, review.submission_id, review.decision,
              review.customer_safe_reason, review.required_corrections, review.created_at
         FROM kyc_reviews review JOIN kyc_cases kyc_case ON kyc_case.id = review.kyc_case_id
        WHERE kyc_case.user_id = $1 ORDER BY review.created_at, review.id`,
      [userId],
    ),
  });

  const orders = jsonObject({
    checkouts: await jsonRows(
      transaction,
      budget,
      `SELECT id, public_checkout_id, challenge_product_id, product_snapshot, quantity,
              total_base_amount, total_discount_amount, total_final_amount, currency,
              code_application_type, status, checkout_kind, created_at, completed_at
         FROM challenge_checkouts WHERE user_id = $1 ORDER BY created_at, id`,
      [userId],
    ),
    orders: await jsonRows(
      transaction,
      budget,
      `SELECT id, public_order_id, checkout_id, challenge_product_id, product_snapshot, base_amount,
              discount_amount, final_amount, currency, code_application_type, status, source,
              created_at, completed_at
         FROM challenge_orders WHERE user_id = $1 ORDER BY created_at, id`,
      [userId],
    ),
    payments: await jsonRows(
      transaction,
      budget,
      `SELECT id, public_payment_id, purpose, asset, network, expected_asset_quantity,
              received_asset_quantity, status, provider, provider_reference, expires_at,
              detected_at, confirmed_at, created_at
         FROM payments WHERE user_id = $1 ORDER BY created_at, id`,
      [userId],
    ),
    refunds: await jsonRows(
      transaction,
      budget,
      `SELECT refund.id, refund.payment_id, refund.asset_quantity, refund.asset, refund.network,
              refund.status, refund.provider_reference, refund.created_at, refund.completed_at
         FROM refunds refund JOIN payments payment ON payment.id = refund.payment_id
        WHERE payment.user_id = $1 ORDER BY refund.created_at, refund.id`,
      [userId],
    ),
    weeklySubscriptions: await jsonRows(
      transaction,
      budget,
      `SELECT id, account_size::text, weekly_fee::text, unlock_fee::text, renewal_anchor, paid_through,
              scope, plan, activated_at, price_version_id, billing_state, version::text, created_at, updated_at
         FROM weekly_subscriptions WHERE user_id = $1 ORDER BY created_at, id`,
      [userId],
    ),
  });

  // Retained lifecycle/financial evidence is personal data even when it carries UUIDs only.
  // Explicit columns omit staff text, signatures, provider payloads, credentials and destinations.
  const retainedRows = (table: string, columns: string, ownership: string) =>
    jsonPages(
      transaction,
      budget,
      "to_jsonb(safe)::text",
      `${table} t CROSS JOIN LATERAL (SELECT ${columns}) safe WHERE ${ownership}`,
      [userId],
    );
  const ownedAccount =
    "EXISTS (SELECT 1 FROM trading_accounts a WHERE a.id=t.trading_account_id AND a.user_id=$1)";
  const ownedLifecycle =
    "EXISTS (SELECT 1 FROM account_lifecycle_accounts m JOIN trading_accounts a ON a.id=m.trading_account_id WHERE m.lifecycle_id=t.lifecycle_id AND a.user_id=$1)";
  const ownedSubscription =
    "EXISTS (SELECT 1 FROM weekly_subscriptions s WHERE s.id=t.subscription_id AND s.user_id=$1)";
  const ownedAffiliate =
    "EXISTS (SELECT 1 FROM affiliate_profiles p WHERE p.id=t.affiliate_id AND p.user_id=$1)";
  const lifecycleEvidence = jsonObject({
    lifecycles: await retainedRows(
      "account_lifecycles",
      "t.id,t.scope,t.state,t.version::text,t.activated_at,t.last_qualifying_activity_at,t.inactivity_deadline_at,t.completed_at,t.terminal_effective_at,t.terminal_recorded_at,t.terminal_reasons",
      "EXISTS (SELECT 1 FROM account_lifecycle_accounts m JOIN trading_accounts a ON a.id=m.trading_account_id WHERE m.lifecycle_id=t.id AND a.user_id=$1)",
    ),
    mappings: await jsonRows(
      transaction,
      budget,
      "SELECT m.trading_account_id,m.lifecycle_id,m.ordinal,m.mapped_at FROM account_lifecycle_accounts m JOIN trading_accounts a ON a.id=m.trading_account_id WHERE a.user_id=$1 ORDER BY m.lifecycle_id,m.ordinal",
      [userId],
    ),
    holds: await retainedRows(
      "account_lifecycle_holds",
      "t.id,t.lifecycle_id,t.reason,t.status,t.created_at,t.released_at,t.release_actor_type,t.version::text",
      ownedLifecycle,
    ),
    activity: await retainedRows(
      "account_activity_events",
      "t.id,t.lifecycle_id,t.trading_account_id,t.source_type,t.source_id,t.event_kind,t.actor_class,t.effective_at,t.source_version::text",
      ownedAccount,
    ),
    liquidations: await retainedRows(
      "account_liquidation_intents",
      "t.id,t.lifecycle_id,t.trading_account_id,t.cause,t.state,t.required_at,t.reconciled_at,t.version::text",
      ownedAccount,
    ),
    liquidationAttempts: await retainedRows(
      "account_liquidation_attempts",
      "t.id,t.intent_id,t.position_id,t.position_version::text,t.requested_volume::text,t.outcome,t.trade_execution_id,t.executed_volume::text,t.created_at,t.resolved_at",
      "EXISTS (SELECT 1 FROM account_liquidation_intents i JOIN trading_accounts a ON a.id=i.trading_account_id WHERE i.id=t.intent_id AND a.user_id=$1)",
    ),
    qualifications: await retainedRows(
      "evaluation_qualifications",
      "t.id,t.lifecycle_id,t.trading_account_id,t.challenge_phase_attempt_id,t.model_rule_version_id,t.rule_snapshot_version,t.account_version::text,t.balance_version::text,t.baseline_balance::text,t.target_balance::text,t.realized_balance::text,t.equity::text,t.net_realized_profit::text,t.highest_profitable_day_profit::text,t.qualified_at",
      ownedAccount,
    ),
    qualificationReconciliations: await retainedRows(
      "evaluation_qualification_reconciliations",
      "t.id,t.qualification_id,t.sequence,t.status,t.liquidation_intent_id,t.reason_code,t.recorded_at",
      "EXISTS (SELECT 1 FROM evaluation_qualifications q JOIN trading_accounts a ON a.id=q.trading_account_id WHERE q.id=t.qualification_id AND a.user_id=$1)",
    ),
    boundaryReleases: await retainedRows(
      "account_day_boundary_releases",
      "t.id,t.trading_account_id,t.authority_blocked_reason,t.evidence_capture_id,t.daily_risk_state_id,t.created_at",
      ownedAccount,
    ),
    obligations: await retainedRows(
      "billing_obligations",
      "t.id,t.subscription_id,t.purpose,t.state,t.amount::text,t.base_amount::text,t.discount_amount::text,t.commission_basis::text,t.purchased_weeks,t.duration_seconds::text,t.unit_price::text,t.price_version_id,t.invoice_issued_at,t.invoice_valid_until,t.settled_at,t.created_at",
      ownedSubscription,
    ),
    coverageGrants: await retainedRows(
      "billing_periods",
      "t.id,t.subscription_id,t.obligation_id,t.payment_id,t.kind,t.purchased_weeks,t.duration_seconds::text,t.period_start,t.period_end,t.activated_at,t.previous_paid_through",
      ownedSubscription,
    ),
    invoices: await retainedRows(
      "payment_provider_invoices",
      "t.id,t.payment_id,t.provider,t.provider_transaction_id,t.provider_status,t.source_amount::text,t.source_currency,t.crypto_amount::text,t.crypto_currency,t.received_amount::text,t.first_seen_at,t.last_seen_at",
      "EXISTS (SELECT 1 FROM payments p WHERE p.id=t.payment_id AND p.user_id=$1)",
    ),
    attribution: await retainedRows(
      "affiliate_attribution_periods",
      "t.id,t.affiliate_code_id,t.code_used,t.source,t.recorded_at,t.expires_at,t.superseded_at",
      "t.buyer_user_id=$1",
    ),
    affiliateProgress: await jsonRows(
      transaction,
      budget,
      "SELECT r.lifetime_renewals::text,r.policy_version,r.updated_at,r.version::text FROM affiliate_renewal_progress r JOIN affiliate_profiles p ON p.id=r.affiliate_id WHERE p.user_id=$1 ORDER BY r.affiliate_id",
      [userId],
    ),
    commissions: await retainedRows(
      "affiliate_commission_events",
      "t.id,t.affiliate_code_id,t.category,t.allocated_weeks,t.counted_weeks,t.count_before::text,t.count_after::text,t.tier_before,t.tier_after,t.default_rate::text,t.override_rate::text,t.effective_rate::text,t.basis::text,t.commission_amount::text,t.recognized_at,t.available_at",
      ownedAffiliate,
    ),
    withdrawals: await retainedRows(
      "affiliate_withdrawal_requests",
      "t.id,t.amount::text,t.status,t.destination_network,t.destination_asset,t.requested_at,t.decided_at,t.settled_at,t.version::text",
      ownedAffiliate,
    ),
    withdrawalAttempts: await retainedRows(
      "affiliate_withdrawal_attempts",
      "t.id,t.withdrawal_id,t.attempt_number,t.outcome,t.recorded_at",
      "EXISTS (SELECT 1 FROM affiliate_withdrawal_requests w JOIN affiliate_profiles p ON p.id=w.affiliate_id WHERE w.id=t.withdrawal_id AND p.user_id=$1)",
    ),
  });

  const accounts = jsonObject({
    tradingAccounts: await jsonRows(
      transaction,
      budget,
      `SELECT id, public_account_id, purpose, currency, starting_balance, balance,
              equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, used_margin_snapshot,
              status, lock_reason, created_at, activated_at, closed_at
         FROM trading_accounts WHERE user_id = $1 ORDER BY created_at, id`,
      [userId],
    ),
    challenges: await jsonRows(
      transaction,
      budget,
      `SELECT id, challenge_order_id, challenge_type, original_account_size, current_phase_number,
              status, created_at, completed_at, failed_at
         FROM challenges WHERE user_id = $1 ORDER BY created_at, id`,
      [userId],
    ),
    fundedAccounts: await jsonRows(
      transaction,
      budget,
      `SELECT id, source_challenge_id, public_account_id, mode, original_funded_size,
              current_funded_size, status, activated_at, failed_at, created_at
         FROM funded_accounts WHERE user_id = $1 ORDER BY created_at, id`,
      [userId],
    ),
    competitionEntries: await jsonRows(
      transaction,
      budget,
      `SELECT id, public_entry_id, competition_id, trading_account_id, participant_type, status,
              public_alias, registered_at, final_balance, final_equity, maximum_drawdown_percent
         FROM competition_entries WHERE user_id = $1 ORDER BY registered_at, id`,
      [userId],
    ),
  });

  const trades = jsonObject({
    orders: await jsonPages(
      transaction,
      budget,
      "to_jsonb(t)::text",
      "orders t WHERE t.trading_account_id = ANY($1::uuid[])",
      [accountIds],
    ),
    positions: await jsonPages(
      transaction,
      budget,
      "to_jsonb(t)::text",
      "positions t WHERE t.trading_account_id = ANY($1::uuid[])",
      [accountIds],
    ),
    executions: await jsonPages(
      transaction,
      budget,
      "to_jsonb(t)::text",
      "trade_executions t WHERE t.trading_account_id = ANY($1::uuid[])",
      [accountIds],
    ),
  });

  const payoutRows = await transaction.query<
    Record<string, unknown> & { wallet_address_encrypted: string }
  >(
    `SELECT id, public_payout_id, payout_type, funded_account_id, requested_gross_amount::text,
            approved_gross_amount::text, trader_net_amount::text, firm_share::text,
            amount_currency, split_trader_pct::text, asset, network, wallet_address_encrypted,
            status, requested_at, review_started_at, approved_at, processing_at, paid_at,
            rejected_at, cancelled_at
       FROM payout_requests WHERE user_id = $1 ORDER BY requested_at, id`,
    [userId],
  );
  const payouts = jsonObject({
    payouts: budget.add(
      JSON.stringify(
        payoutRows.rows.map(({ wallet_address_encrypted: encrypted, ...rest }) => ({
          ...rest,
          walletAddress: ciphers.payoutDestination.decrypt(encrypted),
        })),
      ),
    ),
    // What happened and when. The reason an admin typed on each step is a staff note (it can
    // name other traders or fraud findings), so it is not exported; see `decisions`.
    statusHistory: await jsonRows(
      transaction,
      budget,
      `SELECT event.payout_id, event.from_status, event.to_status, event.actor_type, event.created_at
         FROM payout_status_events event JOIN payout_requests payout ON payout.id = event.payout_id
        WHERE payout.user_id = $1 ORDER BY event.created_at, event.id`,
      [userId],
    ),
    // The review decisions with only the text written for the trader (NULL on an approval).
    decisions: await jsonRows(
      transaction,
      budget,
      `SELECT review.payout_id, review.decision, review.approved_amount, review.forfeited_amount,
              review.customer_safe_reason, review.created_at
         FROM payout_reviews review JOIN payout_requests payout ON payout.id = review.payout_id
        WHERE payout.user_id = $1 ORDER BY review.created_at, review.id`,
      [userId],
    ),
    transfers: await jsonRows(
      transaction,
      budget,
      `SELECT transfer.payout_id, transfer.provider, transfer.provider_reference,
              transfer.asset_quantity::text AS asset_quantity, transfer.asset, transfer.network,
              transfer.reconciliation_status, transfer.created_at
         FROM payout_provider_transfers transfer
         JOIN payout_requests payout ON payout.id = transfer.payout_id
        WHERE payout.user_id = $1 ORDER BY transfer.created_at, transfer.id`,
      [userId],
    ),
  });

  const support = jsonObject({
    tickets: await jsonRows(
      transaction,
      budget,
      `SELECT id, public_ticket_id, category, priority, status, subject, created_at, resolved_at,
              closed_at FROM support_tickets WHERE user_id = $1 ORDER BY created_at, id`,
      [userId],
    ),
    // Customer-visible messages only: internal notes are staff working papers.
    messages: await jsonRows(
      transaction,
      budget,
      `SELECT message.ticket_id, message.author_type, message.body, message.created_at
         FROM support_messages message JOIN support_tickets ticket ON ticket.id = message.ticket_id
        WHERE ticket.user_id = $1 AND message.visibility = 'CUSTOMER_VISIBLE'
        ORDER BY message.created_at, message.id`,
      [userId],
    ),
  });

  const acceptances = await jsonRows(
    transaction,
    budget,
    `SELECT id, document_type, version, content_sha256, accepted_at, host(ip) AS ip, user_agent, context
       FROM policy_acceptances WHERE user_id = $1 ORDER BY accepted_at, id`,
    [userId],
  );

  const security = jsonObject({
    events: await jsonRows(
      transaction,
      budget,
      `SELECT event_type, success, host(ip) AS ip, device_id, user_agent, metadata, created_at
         FROM security_events WHERE principal_type = 'TRADER' AND principal_id = $1
        ORDER BY created_at, id`,
      [userId],
    ),
    sessions: await jsonRows(
      transaction,
      budget,
      `SELECT id, device_id, host(created_ip) AS created_ip, host(last_ip) AS last_ip, user_agent,
              approx_country, approx_region, created_at, last_active_at, expires_at, revoked_at,
              revoke_reason FROM trader_sessions WHERE user_id = $1 ORDER BY created_at, id`,
      [userId],
    ),
  });

  const readme = [
    "Prop Venturas personal data export",
    `Generated: ${generatedAt.toISOString()}`,
    "",
    "profile.json              account and profile",
    "kyc.json                  identity verification: cases, what you submitted, document metadata, decisions",
    "orders-and-payments.json  checkouts, orders, payments, refunds, subscriptions",
    "accounts.json             trading accounts, challenges, funded accounts, competition entries",
    "lifecycle-evidence.json   retained lifecycle, qualification, rolling billing and affiliate evidence",
    "trades.json               orders, positions and executions of your trading accounts",
    "payouts.json              payout requests (with your payout address), status history, review decisions, transfers",
    "support.json              your support tickets and the messages you could see",
    "policy-acceptances.json   the legal documents you accepted, with the time, address and browser",
    "security.json             sign-in events and sessions",
    "",
    "Not included: password hashes and tokens, the images of identity documents, internal staff notes",
    "(including the reasons staff record on identity checks, payout steps and support tickets), and",
    "other people's data. Where staff wrote a message for you, it is included. Amounts are exact decimal",
    "text as stored.",
  ].join("\n");

  return [
    file("README.txt", readme),
    file("profile.json", profile),
    file("kyc.json", kyc),
    file("orders-and-payments.json", orders),
    file("accounts.json", accounts),
    file("lifecycle-evidence.json", lifecycleEvidence),
    file("trades.json", trades),
    file("payouts.json", payouts),
    file("support.json", support),
    file("policy-acceptances.json", acceptances),
    file("security.json", security),
  ];
}
