import { recordAdminAuditEvent } from "../../../platform/audit/index.js";
import {
  assertRollingPayoutEligible,
  rollingPayoutAvailability,
  ROLLING_FULL_SETTLEMENT_COUNT,
  ROLLING_REQUEST_POLICY_VERSION,
  ROLLING_APPROVAL_POLICY_VERSION,
  UNIVERSAL_TRADER_SPLITS,
} from "../domain/payout-policy.js";
import { assertAccountRiskSettled, assertFundedBillingAllowsPayout } from "@propfirm/database";
import { SystemClock, WeeklyBillingCalendar } from "@propfirm/shared/time";
import { createHash, randomUUID } from "node:crypto";
import {
  allocateDisplayNumber,
  lockLifecycleAuthority,
  gateLifecycleForCommand,
  readPayoutLifecycleMapping,
  openPayoutProceedHold,
  setBalanceMutationSource,
  withTransaction,
  type DatabaseClient,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import { assertPayoutSeparationOfDuties } from "./payout-separation-of-duties.js";
import { payoutReleaseGateFromConfig, type PayoutReleaseGate } from "./payout-release-gate.js";
import {
  createPayoutComplianceCheck,
  type PayoutRequestComplianceCheck,
} from "../../compliance/infrastructure/payout-compliance-check.js";
import {
  canonicalPayoutDestination,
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
import {
  assertUniversalPayoutEligible,
  confirmPayoutDestination,
  universalPayoutAvailability,
  universalTraderSplit,
  type PayoutDestinationInput,
} from "../domain/index.js";

const ACTIVE_PAYOUT_STATUSES = ["REQUESTED", "UNDER_REVIEW", "APPROVED", "PROCESSING"];

interface AuthorityRow extends QueryResultRow {
  readonly funded_account_id: string;
  readonly instance_id: string;
  readonly instance_status: string;
  readonly trading_user_id: string;
  readonly purpose: string;
  readonly lock_reason: string | null;
  readonly user_id: string;
  readonly mode: string | null;
  readonly funded_status: string;
  readonly activated_at: Date | null;
  readonly trading_account_id: string;
  readonly trading_status: string;
  readonly starting_balance: string;
  readonly original_funded_size: string;
  readonly balance: string;
  readonly equity_snapshot: string;
  readonly floating_pnl_snapshot: string;
  readonly used_margin_snapshot: string;
}

interface PayoutRow extends QueryResultRow {
  readonly id: string;
  readonly public_payout_id: string;
  readonly idempotency_key: string;
  readonly user_id: string;
  readonly funded_account_id: string;
  readonly requested_gross_amount: string;
  readonly eligible_gross_amount_snapshot: string;
  readonly eligibility_snapshot: Record<string, unknown>;
  readonly approved_gross_amount: string | null;
  readonly trader_net_amount: string | null;
  readonly firm_share: string | null;
  readonly split_trader_pct: string | null;
  readonly split_firm_pct: string | null;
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
}

function fingerprint(input: unknown): string {
  return createHash("sha256").update(JSON.stringify(input), "utf8").digest("hex");
}

function payoutResult(row: PayoutRow) {
  return Object.freeze({
    id: row.id,
    userId: row.user_id,
    publicPayoutId: row.public_payout_id,
    fundedAccountId: row.funded_account_id,
    requestedGrossAmount: row.requested_gross_amount,
    eligibleGrossAmount: row.eligible_gross_amount_snapshot,
    approvedGrossAmount: row.approved_gross_amount,
    traderNetAmount: row.trader_net_amount,
    firmShare: row.firm_share,
    splitTraderPct: row.split_trader_pct,
    splitFirmPct: row.split_firm_pct,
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

// Each lock is a separate statement: joined FOR UPDATE does not define acquisition order.
async function authority(
  executor: Pick<DatabaseTransaction, "query">,
  fundedAccountId: string,
  lock: boolean,
  allowEndedInstance = false,
): Promise<AuthorityRow> {
  const select = `SELECT funded.id AS funded_account_id,funded.user_id,funded.mode,
            funded.status AS funded_status,funded.activated_at,
            instance.id AS instance_id,instance.status AS instance_status,
            instance.trading_account_id,trading.status AS trading_status,
            trading.user_id AS trading_user_id,trading.purpose,trading.lock_reason,
            trading.starting_balance::text,trading.balance::text,trading.equity_snapshot::text,
            trading.floating_pnl_snapshot::text,trading.used_margin_snapshot::text,funded.original_funded_size::text
       FROM funded_accounts funded
       JOIN funded_account_instances instance ON instance.funded_account_id=funded.id
       JOIN trading_accounts trading ON trading.id=instance.trading_account_id
      WHERE funded.id=$1${allowEndedInstance ? "" : " AND instance.status='ACTIVE'"}
      ORDER BY instance.instance_number DESC LIMIT 1`;
  const discovered = (await executor.query<AuthorityRow>(select, [fundedAccountId])).rows[0];
  if (discovered === undefined) throw new Error("PAYOUT_FUNDED_ACCOUNT_NOT_FOUND");
  if (!lock) return discovered;
  await executor.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [
    discovered.trading_account_id,
  ]);
  await executor.query("SELECT id FROM funded_accounts WHERE id=$1 FOR UPDATE", [fundedAccountId]);
  await executor.query("SELECT id FROM funded_account_instances WHERE id=$1 FOR UPDATE", [
    discovered.instance_id,
  ]);
  // Do not chase a replacement while holding the old account: abort and retry discovery.
  const row = (await executor.query<AuthorityRow>(select, [fundedAccountId])).rows[0];
  if (
    row === undefined ||
    row.instance_id !== discovered.instance_id ||
    row.trading_account_id !== discovered.trading_account_id ||
    row.user_id !== discovered.user_id ||
    row.trading_user_id !== row.user_id ||
    row.purpose !== "FUNDED"
  )
    throw new Error("PAYOUT_ACCOUNT_AUTHORITY_CHANGED");
  return row;
}

async function lockedPayout(transaction: DatabaseTransaction, payoutId: string) {
  const discovered = await payoutById(transaction, payoutId);
  // Ended instances allow cancellation/provider replay after breach without resurrecting it.
  const account = await authority(transaction, discovered.funded_account_id, true, true);
  const payout = await payoutById(transaction, payoutId, true);
  if (
    payout.funded_account_id !== account.funded_account_id ||
    payout.user_id !== account.user_id
  ) {
    throw new Error("PAYOUT_ACCOUNT_AUTHORITY_CHANGED");
  }
  return { payout, account };
}

async function payoutById(
  executor: Pick<DatabaseTransaction, "query">,
  payoutId: string,
  lock = false,
): Promise<PayoutRow> {
  const selected = await executor.query<PayoutRow>(
    `SELECT id,public_payout_id,idempotency_key,user_id,funded_account_id,
            requested_gross_amount::text,eligible_gross_amount_snapshot::text,
            eligibility_snapshot,approved_gross_amount::text,trader_net_amount::text,
            firm_share::text,split_trader_pct::text,split_firm_pct::text,asset,network,status,
            requested_at,review_started_at,approved_at,processing_at,paid_at,rejected_at,
            cancelled_at,version
       FROM payout_requests WHERE id=$1 AND payout_type='FUNDED_UNIVERSAL'${lock ? " FOR UPDATE" : ""}`,
    [payoutId],
  );
  const row = selected.rows[0];
  if (row === undefined) throw new Error("PAYOUT_NOT_FOUND");
  return row;
}

async function appendStatusEvent(
  transaction: DatabaseTransaction,
  input: {
    readonly payoutId: string;
    readonly fromStatus: string | null;
    readonly toStatus: string;
    readonly actorType: string;
    readonly actorId: string | null;
    readonly reason?: string;
    readonly at: Date;
  },
) {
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
  payload: Record<string, unknown>,
  at: Date,
) {
  await transaction.query(
    `INSERT INTO outbox_messages
       (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,published_at,attempt_count)
     VALUES ($1,$2,'Payout',$3,$4::jsonb,$5,$5,NULL,0)`,
    [randomUUID(), eventType, payoutId, JSON.stringify(payload), at],
  );
}

export class DrizzleUniversalPayoutService {
  readonly #cipher: FieldCipher;

  constructor(
    private readonly database: DatabaseClient,
    protection: ApiConfig["dataProtection"]["payoutDestination"] = loadApiConfig().dataProtection
      .payoutDestination,
    private readonly releaseGate: PayoutReleaseGate = payoutReleaseGateFromConfig(),
    private readonly requestCompliance: PayoutRequestComplianceCheck = createPayoutComplianceCheck(
      loadApiConfig(),
    ),
  ) {
    this.#cipher = new FieldCipher(protection.keyring, "base64url");
  }

  async eligibility(userId: string, fundedAccountId: string, now: Date) {
    const account = await authority(this.database, fundedAccountId, false);
    if (account.user_id !== userId || account.mode !== "UNIVERSAL") {
      throw new Error("PAYOUT_FUNDED_ACCOUNT_NOT_FOUND");
    }
    const [paid, active, kyc, openPositions, pendingOrders] = await Promise.all([
      this.database.query<{ count: number } & QueryResultRow>(
        `SELECT COUNT(*)::int AS count FROM payout_requests
          WHERE funded_account_id=$1 AND payout_type='FUNDED_UNIVERSAL' AND status='PAID'`,
        [fundedAccountId],
      ),
      this.database.query<{ count: number } & QueryResultRow>(
        `SELECT COUNT(*)::int AS count FROM payout_requests
          WHERE funded_account_id=$1 AND status=ANY($2::text[])`,
        [fundedAccountId, ACTIVE_PAYOUT_STATUSES],
      ),
      this.database.query<{ count: number } & QueryResultRow>(
        `SELECT COUNT(*)::int AS count FROM kyc_cases kyc
          JOIN funded_accounts funded ON funded.source_challenge_id=kyc.source_challenge_id
         WHERE funded.id=$1 AND kyc.user_id=$2 AND kyc.status='APPROVED'`,
        [fundedAccountId, userId],
      ),
      this.database.query<{ count: number } & QueryResultRow>(
        "SELECT COUNT(*)::int AS count FROM positions WHERE trading_account_id=$1 AND status IN ('OPEN','CLOSING')",
        [account.trading_account_id],
      ),
      this.database.query<{ count: number } & QueryResultRow>(
        "SELECT COUNT(*)::int AS count FROM orders WHERE trading_account_id=$1 AND status IN ('PENDING','ACCEPTED','TRIGGERED')",
        [account.trading_account_id],
      ),
    ]);
    if (account.activated_at === null) throw new Error("PAYOUT_FUNDED_ACCOUNT_NOT_ACTIVE");
    const paidRow = paid.rows[0];
    const mapping = await readPayoutLifecycleMapping(this.database, account.trading_account_id);
    if (mapping) {
      const state = (
        await this.database.query<{ state: string; entitled: boolean; holds: string[] }>(
          `SELECT l.state,
        EXISTS (SELECT 1 FROM weekly_subscriptions s WHERE s.funded_account_id=l.funded_account_id AND s.evaluation_challenge_id IS NULL AND s.paid_through>public.prop_venturas_risk_now()) AS entitled,
        ARRAY(SELECT reason FROM account_lifecycle_holds WHERE lifecycle_id=l.id AND status='ACTIVE' ORDER BY reason) AS holds
        FROM account_lifecycles l WHERE l.id=$1`,
          [mapping.lifecycleId],
        )
      ).rows[0];
      if (!state) throw new Error("PAYOUT_ACCOUNT_AUTHORITY_CHANGED");
      // Phase 8: the Proceed hold is derived from the ACTIVE PAYOUT_PROCEED_REQUIRED hold whose
      // source_operation_key is the payout id; PAID, REJECTED and CANCELLED each stay held. An
      // in-flight payout (REQUESTED..PROCESSING) is reported by hasActivePayout, not as a hold.
      const proceed = (
        await this.database.query<{
          payout_id: string;
          payout_status: string;
          since: Date;
        }>(
          `SELECT p.id AS payout_id, p.status AS payout_status, h.created_at AS since
             FROM account_lifecycle_holds h
             JOIN payout_requests p ON p.id::text = h.source_operation_key
            WHERE h.lifecycle_id=$1 AND h.reason='PAYOUT_PROCEED_REQUIRED' AND h.status='ACTIVE'
              AND p.status IN ('PAID','REJECTED','CANCELLED')
            ORDER BY h.created_at ASC, h.id ASC LIMIT 1`,
          [mapping.lifecycleId],
        )
      ).rows[0];
      const proceedHold =
        proceed === undefined
          ? { held: false, payoutId: null, payoutStatus: null, since: null }
          : {
              held: true,
              payoutId: proceed.payout_id,
              payoutStatus: proceed.payout_status,
              since: proceed.since.toISOString(),
            };
      const rolling = rollingPayoutAvailability({
        balance: account.balance,
        originalFundedSize: account.original_funded_size,
        paidPayoutCount: paidRow?.count ?? 0,
      });
      const blockers = [
        ...(state.state !== "OPEN" ? ["PAYOUT_ACCOUNT_NOT_ACTIVE"] : []),
        ...(!state.entitled ? ["PAYOUT_SUBSCRIPTION_NOT_ACTIVE"] : []),
        ...(!rolling.balanceEligible ? ["PAYOUT_BALANCE_BELOW_ELIGIBILITY"] : []),
        ...(account.funded_status !== "ACTIVE" ||
        account.trading_status !== "ACTIVE" ||
        state.holds.length > 0
          ? ["PAYOUT_ACCOUNT_NOT_ACTIVE"]
          : []),
        ...((kyc.rows[0]?.count ?? 0) !== 1 ? ["PAYOUT_KYC_REQUIRED"] : []),
        ...((active.rows[0]?.count ?? 0) > 0 ? ["PAYOUT_ACTIVE_EXISTS"] : []),
        ...((openPositions.rows[0]?.count ?? 0) > 0 ? ["PAYOUT_OPEN_POSITIONS"] : []),
      ];
      return Object.freeze({
        model: "ROLLING" as const,
        payoutProgression: UNIVERSAL_TRADER_SPLITS,
        fundedAccountId,
        fundedAccountStatus: account.funded_status,
        tradingAccountStatus: account.trading_status,
        kycApproved: (kyc.rows[0]?.count ?? 0) === 1,
        hasActivePayout: (active.rows[0]?.count ?? 0) > 0,
        openPositionCount: openPositions.rows[0]?.count ?? 0,
        pendingOrderCount: pendingOrders.rows[0]?.count ?? 0,
        paidPayoutCount: paidRow?.count ?? 0,
        nextPayoutNumber: (paidRow?.count ?? 0) + 1,
        minimumMet: rolling.balanceEligible,
        lifecycleState: state.state,
        entitled: state.entitled,
        activeHoldReasons: state.holds,
        blockers: [...new Set(blockers)],
        ...rolling,
        proceedHold,
      });
    }
    const availability = universalPayoutAvailability({
      currentBalance: account.balance,
      startingBalance: account.starting_balance,
      originalFundedSize: account.original_funded_size,
      activatedAt: account.activated_at,
      paidPayoutCount: paidRow?.count ?? 0,
      now,
    });
    const paidCount = paidRow?.count ?? 0;
    let billingAllowed = true;
    try {
      await assertFundedBillingAllowsPayout(this.database, fundedAccountId, now);
    } catch (e: unknown) {
      if (e instanceof Error && e.message === "PAYOUT_BILLING_LOCKED") billingAllowed = false;
      else throw e;
    }
    return Object.freeze({
      paymentWindowOpen: new WeeklyBillingCalendar(new SystemClock()).paymentWindowOpen(now),
      billingAllowed,
      payoutProgression: UNIVERSAL_TRADER_SPLITS,
      fundedAccountId,
      fundedAccountStatus: account.funded_status,
      tradingAccountStatus: account.trading_status,
      kycApproved: (kyc.rows[0]?.count ?? 0) === 1,
      hasActivePayout: (active.rows[0]?.count ?? 0) > 0,
      openPositionCount: openPositions.rows[0]?.count ?? 0,
      pendingOrderCount: pendingOrders.rows[0]?.count ?? 0,
      paidPayoutCount: paidCount,
      nextPayoutNumber: paidCount + 1,
      nextTraderSplitPct: universalTraderSplit(paidCount),
      ...availability,
    });
  }

  request(input: {
    readonly userId: string;
    readonly fundedAccountId: string;
    readonly requestedAmount: string;
    readonly destination: PayoutDestinationInput;
    readonly idempotencyKey: string;
    readonly passwordReentryVerified: boolean;
    readonly requestedAt: Date;
    /** Trusted client address, for the F-03 IP-country gate (unused until a resolver is wired). */
    readonly clientIp?: string | undefined;
  }) {
    const destination = canonicalPayoutDestination(confirmPayoutDestination(input.destination));
    const requestFingerprint = fingerprint({
      fundedAccountId: input.fundedAccountId,
      requestedAmount: input.requestedAmount,
      destination,
    });
    return withTransaction(this.database.pool, async (transaction) => {
      const replay = await transaction.query<PayoutRow>(
        `SELECT id,public_payout_id,idempotency_key,user_id,funded_account_id,
                requested_gross_amount::text,eligible_gross_amount_snapshot::text,
                eligibility_snapshot,approved_gross_amount::text,trader_net_amount::text,
                firm_share::text,split_trader_pct::text,split_firm_pct::text,asset,network,status,
                requested_at,review_started_at,approved_at,processing_at,paid_at,rejected_at,
                cancelled_at,version
           FROM payout_requests WHERE idempotency_key=$1`,
        [input.idempotencyKey],
      );
      const replayRow = replay.rows[0];
      if (replayRow !== undefined) {
        if (
          replayRow.user_id !== input.userId ||
          replayRow.eligibility_snapshot["requestFingerprint"] !== requestFingerprint
        ) {
          throw new Error("IDEMPOTENCY_KEY_REUSED");
        }
        return payoutResult(replayRow);
      }
      const account = await authority(transaction, input.fundedAccountId, true);
      const lifecycleAuthority = await lockLifecycleAuthority(
        transaction,
        { by: "account", tradingAccountId: account.trading_account_id },
        { subscription: true },
      );
      if (
        lifecycleAuthority &&
        lifecycleAuthority.lifecycle.fundedAccountId !== input.fundedAccountId
      )
        throw new Error("PAYOUT_ACCOUNT_AUTHORITY_CHANGED");
      // Shared risk hold and continuity proof, under the canonical account lock (C3).
      await assertAccountRiskSettled(transaction, account.trading_account_id);
      if (!decimalFromString(account.starting_balance).equals(account.original_funded_size))
        throw new Error("PAYOUT_STATIC_FLOOR_AUTHORITY_CONFLICT");
      await transaction.query("SELECT public.assert_account_day_write($1)", [
        account.trading_account_id,
      ]);
      if (account.user_id !== input.userId) throw new Error("PAYOUT_FUNDED_ACCOUNT_NOT_FOUND");
      const concurrentReplay = await transaction.query<PayoutRow>(
        `SELECT id,public_payout_id,idempotency_key,user_id,funded_account_id,
                requested_gross_amount::text,eligible_gross_amount_snapshot::text,
                eligibility_snapshot,approved_gross_amount::text,trader_net_amount::text,
                firm_share::text,split_trader_pct::text,split_firm_pct::text,asset,network,status,
                requested_at,review_started_at,approved_at,processing_at,paid_at,rejected_at,
                cancelled_at,version
           FROM payout_requests WHERE idempotency_key=$1`,
        [input.idempotencyKey],
      );
      const concurrentReplayRow = concurrentReplay.rows[0];
      if (concurrentReplayRow !== undefined) {
        if (
          concurrentReplayRow.user_id !== input.userId ||
          concurrentReplayRow.eligibility_snapshot["requestFingerprint"] !== requestFingerprint
        ) {
          throw new Error("IDEMPOTENCY_KEY_REUSED");
        }
        return payoutResult(concurrentReplayRow);
      }
      if (lifecycleAuthority) {
        const gate = await gateLifecycleForCommand(
          transaction,
          account.trading_account_id,
          "ENTRY",
          lifecycleAuthority.lifecycle,
        );
        if (gate.kind === "BLOCKED")
          return {
            blocked:
              gate.reason === "EXPIRED"
                ? "PAYOUT_SUBSCRIPTION_NOT_ACTIVE"
                : "PAYOUT_ACCOUNT_NOT_ACTIVE",
          };
        if (
          gate.kind !== "CLEAR" ||
          gate.coverage.kind !== "RESOLVED" ||
          gate.coverage.paidThroughText === null ||
          gate.coverage.paidThroughText <= gate.now.text
        )
          return { blocked: "PAYOUT_SUBSCRIPTION_NOT_ACTIVE" };
        const held = await transaction.query(
          "SELECT 1 FROM account_lifecycle_holds WHERE lifecycle_id=$1 AND status='ACTIVE' LIMIT 1",
          [lifecycleAuthority.lifecycle.id],
        );
        if (account.trading_status !== "ACTIVE" || held.rowCount)
          return { blocked: "PAYOUT_ACCOUNT_NOT_ACTIVE" };
      } else {
        new WeeklyBillingCalendar(new SystemClock()).assertPaymentWindow(input.requestedAt);
        await assertFundedBillingAllowsPayout(
          transaction,
          input.fundedAccountId,
          input.requestedAt,
        );
      }
      const facts = await transaction.query<
        {
          paid_count: number;
          active_count: number;
          kyc_count: number;
          open_count: number;
          pending_count: number;
          undrainable_count: number;
        } & QueryResultRow
      >(
        `SELECT
           (SELECT COUNT(*)::int FROM payout_requests WHERE funded_account_id=$1
             AND payout_type='FUNDED_UNIVERSAL' AND status='PAID') AS paid_count,
           (SELECT COUNT(*)::int FROM payout_requests WHERE funded_account_id=$1
             AND status=ANY($3::text[])) AS active_count,
           (SELECT COUNT(*)::int FROM kyc_cases kyc JOIN funded_accounts funded
             ON funded.source_challenge_id=kyc.source_challenge_id
             WHERE funded.id=$1 AND kyc.user_id=$2 AND kyc.status='APPROVED') AS kyc_count,
           (SELECT COUNT(*)::int FROM positions WHERE trading_account_id=$4
             AND status IN ('OPEN','CLOSING')) AS open_count,
           (SELECT COUNT(*)::int FROM orders WHERE trading_account_id=$4
             AND status IN ('PENDING','ACCEPTED','TRIGGERED')) AS pending_count,
           (SELECT COUNT(*)::int FROM orders o WHERE trading_account_id=$4 AND status IN ('PENDING','ACCEPTED','TRIGGERED') AND EXISTS (SELECT 1 FROM trade_executions e WHERE e.order_id=o.id)) AS undrainable_count`,
        [input.fundedAccountId, input.userId, ACTIVE_PAYOUT_STATUSES, account.trading_account_id],
      );
      const fact = facts.rows[0];
      if (fact === undefined || account.activated_at === null) {
        throw new Error("PAYOUT_FUNDED_ACCOUNT_NOT_ACTIVE");
      }
      const eligibility = lifecycleAuthority
        ? assertRollingPayoutEligible({
            fundedAccountStatus: account.funded_status,
            fundedMode: account.mode ?? "",
            kycStatus: fact.kyc_count === 1 ? "APPROVED" : "REQUIRED",
            balance: account.balance,
            originalFundedSize: account.original_funded_size,
            requestedAmount: input.requestedAmount,
            openPositionCount: fact.open_count,
            undrainableOrderCount: fact.undrainable_count,
            hasActivePayoutForFundedAccount: fact.active_count > 0,
            passwordReentryVerified: input.passwordReentryVerified,
            paidPayoutCount: fact.paid_count,
          })
        : assertUniversalPayoutEligible({
            fundedAccountStatus: account.funded_status,
            fundedMode: account.mode ?? "",
            kycStatus: fact.kyc_count === 1 ? "APPROVED" : "REQUIRED",
            currentBalance: account.balance,
            startingBalance: account.starting_balance,
            originalFundedSize: account.original_funded_size,
            requestedAmount: input.requestedAmount,
            openPositionCount: fact.open_count,
            pendingOrderCount: fact.pending_count,
            hasActivePayoutForFundedAccount: fact.active_count > 0,
            passwordReentryVerified: input.passwordReentryVerified,
            activatedAt: account.activated_at,
            paidPayoutCount: fact.paid_count,
            now: input.requestedAt,
          });
      // F-03: restricted country (KYC, profile, IP) and age, under the same lock as the request.
      await this.requestCompliance.assertRequestCompliant(transaction, {
        userId: input.userId,
        fundedAccountId: input.fundedAccountId,
        clientIp: input.clientIp,
      });
      let cancelledOrderIds: string[] = [];
      if (lifecycleAuthority) {
        const cancelled = await transaction.query<{ id: string }>(
          `WITH cancellable AS (
          SELECT o.id FROM orders o WHERE o.trading_account_id=$1 AND o.status IN ('PENDING','ACCEPTED','TRIGGERED')
          AND NOT EXISTS (SELECT 1 FROM trade_executions e WHERE e.order_id=o.id) ORDER BY o.id FOR UPDATE)
          UPDATE orders SET status='CANCELLED',cancelled_at=public.prop_venturas_risk_now(),version=version+1
          WHERE id IN (SELECT id FROM cancellable) RETURNING id`,
          [account.trading_account_id],
        );
        cancelledOrderIds = cancelled.rows.map((row) => row.id);
        await this.assertAccountFlat(transaction, account);
      }
      const payoutId = randomUUID();
      const publicNumber = await allocateDisplayNumber(transaction, "PAYOUT");
      const eligibilitySnapshot = Object.freeze({
        version: lifecycleAuthority ? 2 : 1,
        policy: lifecycleAuthority ? "UNIVERSAL_ROLLING_DAILY" : "UNIVERSAL_ROLLING_7_DAY",
        requestFingerprint,
        ...eligibility,
        startingPrincipal: account.starting_balance,
        currentBalanceAtRequest: account.balance,
        ...(lifecycleAuthority
          ? {
              balanceAtRequest: account.balance,
              originalPrincipal: account.original_funded_size,
              cancelledOrderIds,
            }
          : {}),
      });
      await transaction.query(
        `INSERT INTO payout_requests
           (id,public_payout_id,idempotency_key,user_id,payout_type,funded_account_id,
            scaling_cycle_id,requested_gross_amount,eligible_gross_amount_snapshot,
            eligibility_snapshot,reserved_gross_amount,approved_gross_amount,trader_net_amount,
            firm_share,forfeited_amount,amount_currency,split_trader_pct,split_firm_pct,asset,
            network,wallet_address_encrypted,wallet_normalized_hash,status,requested_at,version)
         VALUES ($1,$2,$3,$4,'FUNDED_UNIVERSAL',$5,NULL,$6,$7,$8::jsonb,$6,NULL,$9,$10,
                 '0.00000000','USD',$11,$12,$13,$14,$15,$16,'REQUESTED',$17,0)`,
        [
          payoutId,
          `PAYOUT-${publicNumber.toString().padStart(8, "0")}`,
          input.idempotencyKey,
          input.userId,
          input.fundedAccountId,
          eligibility.requestedGrossAmount,
          eligibility.eligibleGrossAmount,
          JSON.stringify(eligibilitySnapshot),
          eligibility.traderNetAmount,
          eligibility.firmShare,
          eligibility.splitTraderPct,
          eligibility.splitFirmPct,
          destination.asset,
          destination.network,
          this.#cipher.encrypt(destination.walletNormalized),
          fingerprint(destination.walletNormalized),
          input.requestedAt,
        ],
      );
      if (lifecycleAuthority)
        await openPayoutProceedHold(transaction, lifecycleAuthority.lifecycle, payoutId);
      await transaction.query(
        "UPDATE funded_accounts SET status='PAYOUT_LOCKED',updated_at=$2,version=version+1 WHERE id=$1 AND status='ACTIVE'",
        [input.fundedAccountId, input.requestedAt],
      );
      await transaction.query(
        "UPDATE trading_accounts SET status='LOCKED',lock_reason='PAYOUT_ACTIVE',updated_at=$2,version=version+1 WHERE id=$1 AND status='ACTIVE'",
        [account.trading_account_id, input.requestedAt],
      );
      await appendStatusEvent(transaction, {
        payoutId,
        fromStatus: null,
        toStatus: "REQUESTED",
        actorType: "TRADER",
        actorId: input.userId,
        at: input.requestedAt,
      });
      await appendOutbox(
        transaction,
        "UniversalPayoutRequested",
        payoutId,
        {
          payoutId,
          fundedAccountId: input.fundedAccountId,
          tradingAccountId: account.trading_account_id,
          userId: input.userId,
          requestedGrossAmount: eligibility.requestedGrossAmount,
          payoutNumber: eligibility.payoutNumber,
          ...(lifecycleAuthority
            ? {
                lifecycleId: lifecycleAuthority.lifecycle.id,
                settlementMode:
                  eligibilitySnapshot["settlementMode" as keyof typeof eligibilitySnapshot],
                cancelledOrderIds,
              }
            : {}),
        },
        input.requestedAt,
      );
      return payoutResult(await payoutById(transaction, payoutId));
    }).then((result) => {
      if ("blocked" in result) throw new Error(result.blocked);
      return result;
    });
  }

  async listForTrader(userId: string) {
    const selected = await this.database.query<PayoutRow>(
      `SELECT id,public_payout_id,idempotency_key,user_id,funded_account_id,
              requested_gross_amount::text,eligible_gross_amount_snapshot::text,
              eligibility_snapshot,approved_gross_amount::text,trader_net_amount::text,
              firm_share::text,split_trader_pct::text,split_firm_pct::text,asset,network,status,
              requested_at,review_started_at,approved_at,processing_at,paid_at,rejected_at,
              cancelled_at,version
         FROM payout_requests WHERE user_id=$1 AND payout_type='FUNDED_UNIVERSAL'
        ORDER BY requested_at DESC`,
      [userId],
    );
    return Object.freeze(selected.rows.map(payoutResult));
  }

  async adminQueue() {
    const selected = await this.database.query<PayoutRow>(
      `SELECT id,public_payout_id,idempotency_key,user_id,funded_account_id,
              requested_gross_amount::text,eligible_gross_amount_snapshot::text,
              eligibility_snapshot,approved_gross_amount::text,trader_net_amount::text,
              firm_share::text,split_trader_pct::text,split_firm_pct::text,asset,network,status,
              requested_at,review_started_at,approved_at,processing_at,paid_at,rejected_at,
              cancelled_at,version
         FROM payout_requests WHERE payout_type='FUNDED_UNIVERSAL'
        ORDER BY requested_at DESC`,
      [],
    );
    // Phase 8: server settlement facts per funded account, so the Admin never counts PAID rows in a
    // page. The mode is the Phase 7 rule (`ROLLING_FULL_SETTLEMENT_COUNT`) applied to the live count
    // for a lifecycle-mapped account; an unmapped (legacy) account has none.
    const accountIds = [...new Set(selected.rows.map((row) => row.funded_account_id))];
    const facts = new Map<string, { paid: number; mapped: boolean }>();
    if (accountIds.length > 0) {
      const counted = await this.database.query<{
        funded_account_id: string;
        paid: number;
        mapped: boolean;
      }>(
        `SELECT f.id AS funded_account_id,
                (SELECT COUNT(*)::int FROM payout_requests p
                  WHERE p.funded_account_id = f.id AND p.status = 'PAID') AS paid,
                EXISTS (SELECT 1 FROM funded_account_instances fi
                          JOIN account_lifecycle_accounts m ON m.trading_account_id = fi.trading_account_id
                         WHERE fi.funded_account_id = f.id) AS mapped
           FROM funded_accounts f WHERE f.id = ANY($1::uuid[])`,
        [accountIds],
      );
      for (const row of counted.rows)
        facts.set(row.funded_account_id, { paid: row.paid, mapped: row.mapped });
    }
    return Object.freeze(
      selected.rows.map((row) => {
        const fact = facts.get(row.funded_account_id) ?? { paid: 0, mapped: false };
        const recorded = (row.eligibility_snapshot as { settlementMode?: unknown } | null)
          ?.settlementMode;
        return Object.freeze({
          ...payoutResult(row),
          paidPayoutCount: fact.paid,
          settlementMode: fact.mapped
            ? fact.paid < ROLLING_FULL_SETTLEMENT_COUNT
              ? ("FULL" as const)
              : ("PARTIAL" as const)
            : null,
          requestSettlementMode: recorded === "FULL" || recorded === "PARTIAL" ? recorded : null,
        });
      }),
    );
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
      const { payout, account } = await lockedPayout(transaction, input.payoutId);
      const mapping = await readPayoutLifecycleMapping(transaction, account.trading_account_id);
      if (BigInt(payout.version) !== input.expectedVersion) throw new Error("PAYOUT_STALE_REVIEW");
      const transitions: Record<typeof input.action, readonly [string[], string]> = {
        START_REVIEW: [["REQUESTED"], "UNDER_REVIEW"],
        APPROVE: [["UNDER_REVIEW"], "APPROVED"],
        REJECT: [["UNDER_REVIEW"], "REJECTED"],
        CANCEL: [["REQUESTED", "UNDER_REVIEW", "APPROVED"], "CANCELLED"],
        MARK_PROCESSING: [["APPROVED"], "PROCESSING"],
      };
      const [allowed, resultingStatus] = transitions[input.action];
      if (!allowed.includes(payout.status)) throw new Error("PAYOUT_INVALID_STATE");
      await assertPayoutSeparationOfDuties(transaction, payout.id, input.adminId, resultingStatus);
      // Progress toward money leaving is refused while the account's risk outcome is unresolved;
      // rejection and cancellation remain available.
      if (input.action !== "REJECT" && input.action !== "CANCEL")
        await assertAccountRiskSettled(transaction, account.trading_account_id);
      if (input.action === "APPROVE" || input.action === "MARK_PROCESSING")
        await this.releaseGate.assertReleasable(transaction, {
          payoutId: payout.id,
          userId: payout.user_id,
        });
      const timestampColumn: Record<string, string> = {
        UNDER_REVIEW: "review_started_at",
        APPROVED: "approved_at",
        PROCESSING: "processing_at",
        REJECTED: "rejected_at",
        CANCELLED: "cancelled_at",
      };
      const approvedSql =
        resultingStatus === "APPROVED" ? ",approved_gross_amount=requested_gross_amount" : "";
      const updated = await transaction.query(
        `UPDATE payout_requests SET status=$2,${timestampColumn[resultingStatus]}=$3,
                version=version+1${approvedSql}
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
      if (
        resultingStatus === "APPROVED" ||
        resultingStatus === "REJECTED" ||
        resultingStatus === "CANCELLED"
      ) {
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
      if (mapping && resultingStatus === "APPROVED") {
        if (
          typeof payout.eligibility_snapshot["balanceAtRequest"] !== "string" ||
          !decimalFromString(account.balance).equals(
            payout.eligibility_snapshot["balanceAtRequest"],
          )
        )
          throw new Error("PAYOUT_BALANCE_CHANGED");
        const paid = await transaction.query<{ count: number }>(
          "SELECT COUNT(*)::int AS count FROM payout_requests WHERE funded_account_id=$1 AND payout_type='FUNDED_UNIVERSAL' AND status='PAID'",
          [payout.funded_account_id],
        );
        if (paid.rows[0]?.count !== payout.eligibility_snapshot["paidPayoutCountBefore"])
          throw new Error("PAYOUT_TIER_CONFLICT");
        await transaction.query(
          `INSERT INTO payout_settlement_evidence
          (id,payout_request_id,funded_account_id,lifecycle_id,settlement_mode,original_principal,balance_at_approval,eligible_gross_amount,gross_amount,trader_net_amount,firm_share_amount,trader_split_pct,paid_count_before,request_policy_version,approval_policy_version,reserved_gross_amount)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$9)`,
          [
            randomUUID(),
            payout.id,
            payout.funded_account_id,
            mapping.lifecycleId,
            decimalFromString(payout.requested_gross_amount).equals(
              payout.eligible_gross_amount_snapshot,
            )
              ? "FULL"
              : "PARTIAL",
            account.original_funded_size,
            account.balance,
            payout.eligible_gross_amount_snapshot,
            payout.requested_gross_amount,
            payout.trader_net_amount,
            payout.firm_share,
            payout.split_trader_pct,
            paid.rows[0]?.count,
            ROLLING_REQUEST_POLICY_VERSION,
            ROLLING_APPROVAL_POLICY_VERSION,
          ],
        );
      }
      if (!mapping && (resultingStatus === "REJECTED" || resultingStatus === "CANCELLED")) {
        await this.unlockAccount(transaction, account, input.at);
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
        `UniversalPayout${resultingStatus}`,
        payout.id,
        {
          payoutId: payout.id,
          fundedAccountId: payout.funded_account_id,
          status: resultingStatus,
        },
        input.at,
      );
      await recordAdminAuditEvent(transaction, {
        before: { status: payout.status, version: payout.version.toString() },
        after: {
          status: resultingStatus,
          action: input.action,
          reason: input.reason,
          requestedGrossAmount: payout.requested_gross_amount,
        },
      });
      return payoutResult(await payoutById(transaction, payout.id));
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
      const { payout, account } = await lockedPayout(transaction, rawInput.payoutId);
      const mapping = await readPayoutLifecycleMapping(transaction, account.trading_account_id);
      // P-02 (D-05): a known rail and a transaction reference of the payout network's shape.
      const input = { ...rawInput, ...validatePaidEvidence(payout, rawInput) };
      if (payout.status === "PAID") {
        const replay = await transaction.query<
          {
            provider_idempotency_key: string;
            provider_reference: string | null;
            request_fingerprint: string;
            outcome_state: string;
          } & QueryResultRow
        >(
          `SELECT provider_idempotency_key,provider_reference,request_fingerprint,outcome_state
             FROM payout_provider_transfers WHERE payout_id=$1`,
          [payout.id],
        );
        const transfer = replay.rows[0];
        if (
          transfer?.provider_idempotency_key === input.providerIdempotencyKey &&
          transfer.provider_reference === input.providerReference &&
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
          return payoutResult(payout);
        }
        throw new Error("PAYOUT_PROVIDER_EVIDENCE_CONFLICT");
      }
      if (BigInt(payout.version) !== input.expectedVersion || payout.status !== "PROCESSING") {
        throw new Error("PAYOUT_STALE_REVIEW");
      }
      await assertPayoutSeparationOfDuties(transaction, payout.id, input.adminId, "PAID");
      // D-48: the quantity on chain is the trader net exactly (USDT) or the recorded BTC quantity.
      const paidAmount = validatePaidAmount(payoutRailOrRefuse(payout), payout, input);
      await assertTxReferenceUnused(transaction, payout, input.providerReference);
      // Provider-confirmed completion and the final debit, under the same account lock.
      await assertAccountRiskSettled(transaction, account.trading_account_id);
      await this.releaseGate.assertReleasable(transaction, {
        payoutId: payout.id,
        userId: payout.user_id,
      });
      if (
        account.instance_status !== "ACTIVE" ||
        account.funded_status !== "PAYOUT_LOCKED" ||
        account.trading_status !== "LOCKED" ||
        account.lock_reason !== "PAYOUT_ACTIVE"
      )
        throw new Error("PAYOUT_ACCOUNT_NOT_RESTRICTED");
      // Request-time flatness is insufficient: revalidate under canonical account locks
      // immediately before committing the provider evidence and gross debit.
      await this.assertAccountFlat(transaction, account);
      if (mapping) {
        const evidence = (
          await transaction.query<{
            gross_amount: string;
            trader_net_amount: string;
            firm_share_amount: string;
          }>(
            "SELECT gross_amount::text,trader_net_amount::text,firm_share_amount::text FROM payout_settlement_evidence WHERE payout_request_id=$1",
            [payout.id],
          )
        ).rows[0];
        if (!evidence) throw new Error("PAYOUT_SETTLEMENT_EVIDENCE_MISSING");
        if (
          payout.approved_gross_amount === null ||
          payout.trader_net_amount === null ||
          payout.firm_share === null ||
          !decimalFromString(evidence.gross_amount).equals(payout.approved_gross_amount) ||
          !decimalFromString(evidence.trader_net_amount).equals(payout.trader_net_amount) ||
          !decimalFromString(evidence.firm_share_amount).equals(payout.firm_share)
        )
          throw new Error("PAYOUT_SETTLEMENT_EVIDENCE_MISMATCH");
      }
      if (!decimalFromString(account.starting_balance).equals(account.original_funded_size))
        throw new Error("PAYOUT_STATIC_FLOOR_AUTHORITY_CONFLICT");
      const snapshotPaidCount = Number(payout.eligibility_snapshot["paidPayoutCountBefore"]);
      const paidCountResult = await transaction.query<{ count: number } & QueryResultRow>(
        `SELECT COUNT(*)::int AS count FROM payout_requests
          WHERE funded_account_id=$1 AND payout_type='FUNDED_UNIVERSAL' AND status='PAID'`,
        [payout.funded_account_id],
      );
      const paidCount = paidCountResult.rows[0]?.count ?? 0;
      if (paidCount !== snapshotPaidCount) throw new Error("PAYOUT_TIER_CONFLICT");
      if (payout.approved_gross_amount === null) throw new Error("PAYOUT_INVALID_STATE");
      const remaining = decimalFromString(account.balance).minus(payout.approved_gross_amount);
      if (remaining.lessThan(account.starting_balance)) {
        throw new Error("PAYOUT_PRINCIPAL_PROTECTED");
      }
      const fixedFloor = decimalFromString(account.original_funded_size).times("0.98");
      if (
        decimalFromString(account.equity_snapshot)
          .minus(payout.approved_gross_amount)
          .lessThanOrEqualTo(fixedFloor)
      )
        throw new Error("PAYOUT_STATIC_FLOOR_BREACH");
      const minimum = decimalFromString(account.original_funded_size).times("0.02");
      if (decimalFromString(payout.approved_gross_amount).lessThan(minimum))
        throw new Error("PAYOUT_MINIMUM_NOT_MET");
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
      const recordedTransfer = (
        await transaction.query<
          {
            provider: string;
            provider_idempotency_key: string;
            provider_reference: string | null;
            request_fingerprint: string;
            outcome_state: string;
          } & QueryResultRow
        >(
          `SELECT provider,provider_idempotency_key,provider_reference,request_fingerprint,outcome_state
           FROM payout_provider_transfers WHERE payout_id=$1 FOR UPDATE`,
          [payout.id],
        )
      ).rows[0];
      if (
        recordedTransfer?.provider !== input.provider ||
        recordedTransfer.provider_idempotency_key !== input.providerIdempotencyKey ||
        recordedTransfer.provider_reference !== input.providerReference ||
        recordedTransfer.request_fingerprint !== transferFingerprint ||
        recordedTransfer.outcome_state !== "CONFIRMED"
      )
        throw new Error("PAYOUT_PROVIDER_EVIDENCE_CONFLICT");
      const ledgerTransactionId = randomUUID();
      await transaction.query(
        `INSERT INTO ledger_transactions
           (id,transaction_type,source_type,source_id,idempotency_key,status,description,
            occurred_at,posted_at,metadata,created_at)
         VALUES ($1,'PAYOUT_DEBIT','PAYOUT',$2,$3,'POSTED','Universal Funded payout',$4,$4,$5::jsonb,$4)`,
        [
          ledgerTransactionId,
          payout.id,
          `universal-payout-paid:${payout.id}`,
          input.at,
          JSON.stringify({
            payoutNumber: paidCount + 1,
            providerReference: input.providerReference,
          }),
        ],
      );
      if (payout.trader_net_amount === null || payout.firm_share === null) {
        throw new Error("PAYOUT_SPLIT_SNAPSHOT_MISSING");
      }
      await transaction.query(
        `INSERT INTO ledger_entries
           (id,ledger_transaction_id,ledger_scope,account_id,user_id,entry_type,direction,
            amount,currency,metadata,created_at)
         VALUES ($1,$2,'TRADING_ACCOUNT',$3,$4,'PAYOUT_DEBIT','DEBIT',$5,'USD','{}'::jsonb,$6),
                ($7,$2,'TRADER_PAYOUT',NULL,$4,'PAYOUT_PAYABLE','CREDIT',$8,'USD','{}'::jsonb,$6)`,
        [
          randomUUID(),
          ledgerTransactionId,
          account.trading_account_id,
          payout.user_id,
          payout.approved_gross_amount,
          input.at,
          randomUUID(),
          payout.trader_net_amount,
        ],
      );
      if (decimalFromString(payout.firm_share).greaterThan(0)) {
        await transaction.query(
          `INSERT INTO ledger_entries
             (id,ledger_transaction_id,ledger_scope,account_id,user_id,entry_type,direction,
              amount,currency,metadata,created_at)
           VALUES ($1,$2,'PLATFORM',NULL,NULL,'PAYOUT_FIRM_SHARE','CREDIT',$3,'USD','{}'::jsonb,$4)`,
          [randomUUID(), ledgerTransactionId, payout.firm_share, input.at],
        );
      }
      await setBalanceMutationSource(transaction, {
        tradingAccountId: account.trading_account_id,
        sourceType: "FUNDED_PAYOUT",
        sourceEventId: payout.id,
      });
      const debited = await transaction.query(
        `UPDATE trading_accounts SET balance=balance-$2,equity_snapshot=equity_snapshot-$2,
                updated_at=$3,version=version+1
          WHERE id=$1 AND balance-$2>=starting_balance AND equity_snapshot-$2>starting_balance*0.98`,
        [account.trading_account_id, payout.approved_gross_amount, input.at],
      );
      if (debited.rowCount !== 1) throw new Error("PAYOUT_PRINCIPAL_PROTECTED");
      const updated = await transaction.query(
        `UPDATE payout_requests SET status='PAID',paid_at=$2,reserved_gross_amount='0.00000000',
                version=version+1 WHERE id=$1 AND status='PROCESSING' AND version=$3`,
        [payout.id, input.at, input.expectedVersion.toString()],
      );
      if (updated.rowCount !== 1) throw new Error("PAYOUT_STALE_REVIEW");
      if (!mapping) await this.unlockAccount(transaction, account, input.at);
      await appendStatusEvent(transaction, {
        payoutId: payout.id,
        fromStatus: "PROCESSING",
        toStatus: "PAID",
        actorType: "ADMIN",
        actorId: input.adminId,
        reason: `Provider confirmation ${input.providerReference}`,
        at: input.at,
      });
      await appendOutbox(
        transaction,
        "UniversalPayoutPaid",
        payout.id,
        {
          payoutId: payout.id,
          fundedAccountId: payout.funded_account_id,
          tradingAccountId: account.trading_account_id,
          paidPayoutNumber: paidCount + 1,
          nextTraderSplitPct: universalTraderSplit(paidCount + 1),
        },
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
          approvedGrossAmount: payout.approved_gross_amount,
          ledgerTransactionId,
        },
      });
      return payoutResult(await payoutById(transaction, payout.id));
    });
  }

  private async assertAccountFlat(transaction: DatabaseTransaction, account: AuthorityRow) {
    const exposure = await transaction.query<{ flat: boolean } & QueryResultRow>(
      `SELECT NOT EXISTS(SELECT 1 FROM positions WHERE trading_account_id=$1 AND status IN ('OPEN','CLOSING'))
          AND NOT EXISTS(SELECT 1 FROM orders WHERE trading_account_id=$1 AND status IN ('PENDING','ACCEPTED','TRIGGERED')) AS flat`,
      [account.trading_account_id],
    );
    if (
      !exposure.rows[0]?.flat ||
      !decimalFromString(account.used_margin_snapshot).isZero() ||
      !decimalFromString(account.floating_pnl_snapshot).isZero() ||
      !decimalFromString(account.equity_snapshot).equals(account.balance)
    )
      throw new Error("PAYOUT_FLATNESS_UNPROVEN");
  }

  private async unlockAccount(transaction: DatabaseTransaction, account: AuthorityRow, at: Date) {
    // Authority is already locked. Never revive an account claimed by breach processing.
    if (
      account.funded_status !== "PAYOUT_LOCKED" ||
      account.instance_status !== "ACTIVE" ||
      account.trading_status !== "LOCKED" ||
      account.lock_reason !== "PAYOUT_ACTIVE"
    )
      return;
    await transaction.query("SELECT public.assert_account_day_write($1)", [
      account.trading_account_id,
    ]);
    await transaction.query(
      `UPDATE trading_accounts SET status='ACTIVE',lock_reason=NULL,updated_at=$2,version=version+1
        WHERE id=$1 AND status='LOCKED' AND lock_reason='PAYOUT_ACTIVE'`,
      [account.trading_account_id, at],
    );
    await transaction.query(
      "UPDATE funded_accounts SET status='ACTIVE',updated_at=$2,version=version+1 WHERE id=$1 AND status='PAYOUT_LOCKED'",
      [account.funded_account_id, at],
    );
  }
}
