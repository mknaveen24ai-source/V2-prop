import { randomUUID } from "node:crypto";
import type { DatabaseTransaction } from "../transactions/index.js";
import {
  readSubscriptionCoverage,
  type DbInstant,
  type LockedAccountLifecycle,
} from "./account-lifecycle-authority.js";

type Queryable = Pick<DatabaseTransaction, "query">;
export interface PayoutProceedFacts {
  payoutId: string;
  payoutFundedAccountId: string | null;
  lifecycleFundedAccountId: string | null;
  payoutStatus: string;
  payoutVersion: bigint;
  lifecycleVersion: bigint;
  lifecycleState: string;
  holdId: string | null;
  holdVersion: bigint | null;
  transferOutcomeState: string | null;
  transferReconciliationStatus: string | null;
  coverageActive: boolean;
  unreconciledIntentCount: number;
  openPositionCount: number;
  workingOrderCount: number;
  otherActiveHoldCount: number;
  fundedStatus: string;
  instanceStatus: string;
  tradingStatus: string;
  lockReason: string | null;
}
export async function readPayoutLifecycleMapping(
  q: Queryable,
  tradingAccountId: string,
): Promise<{ lifecycleId: string } | null> {
  const row = (
    await q.query<{ lifecycle_id: string }>(
      `SELECT lifecycle_id FROM account_lifecycle_accounts WHERE trading_account_id=$1`,
      [tradingAccountId],
    )
  ).rows[0];
  return row ? { lifecycleId: row.lifecycle_id } : null;
}
export async function openPayoutProceedHold(
  tx: DatabaseTransaction,
  lifecycle: LockedAccountLifecycle,
  payoutId: string,
): Promise<{ holdId: string; created: boolean }> {
  if (lifecycle.state !== "OPEN" || lifecycle.scope !== "FUNDED")
    throw new Error("PAYOUT_PROCEED_LIFECYCLE_NOT_OPEN");
  const row = (
    await tx.query<{ id: string }>(
      `INSERT INTO account_lifecycle_holds (id,lifecycle_id,reason,source_operation_key,status,version)
    VALUES ($1,$2,'PAYOUT_PROCEED_REQUIRED',$3,'ACTIVE',0) ON CONFLICT DO NOTHING RETURNING id`,
      [randomUUID(), lifecycle.id, payoutId],
    )
  ).rows[0];
  if (row) return { holdId: row.id, created: true };
  const existing = (
    await tx.query<{ id: string }>(
      `SELECT id FROM account_lifecycle_holds WHERE lifecycle_id=$1 AND reason='PAYOUT_PROCEED_REQUIRED' AND source_operation_key=$2`,
      [lifecycle.id, payoutId],
    )
  ).rows[0];
  if (!existing) throw new Error("PAYOUT_PROCEED_HOLD_MISSING");
  return { holdId: existing.id, created: false };
}
export async function readPayoutProceedFacts(
  q: Queryable,
  lifecycle: LockedAccountLifecycle,
  payoutId: string,
  now: DbInstant,
): Promise<PayoutProceedFacts> {
  const row = (
    await q.query<{
      funded_account_id: string | null;
      status: string;
      version: string;
      hold_id: string | null;
      hold_version: string | null;
      outcome_state: string | null;
      reconciliation_status: string | null;
      funded_status: string;
      instance_status: string;
      trading_status: string;
      lock_reason: string | null;
      intents: string;
      positions: string;
      orders: string;
      other_holds: string;
    }>(
      `SELECT p.funded_account_id,p.status,p.version::text,
    h.id AS hold_id,h.version::text AS hold_version,t.outcome_state,t.reconciliation_status,
    f.status AS funded_status,i.status AS instance_status,a.status AS trading_status,a.lock_reason,
    (SELECT count(*) FROM account_liquidation_intents WHERE lifecycle_id=$2 AND state<>'RECONCILED')::text AS intents,
    (SELECT count(*) FROM positions x JOIN account_lifecycle_accounts m ON m.trading_account_id=x.trading_account_id WHERE m.lifecycle_id=$2 AND x.status IN ('OPEN','CLOSING'))::text AS positions,
    (SELECT count(*) FROM orders x JOIN account_lifecycle_accounts m ON m.trading_account_id=x.trading_account_id WHERE m.lifecycle_id=$2 AND x.status IN ('PENDING','ACCEPTED','TRIGGERED'))::text AS orders,
    (SELECT count(*) FROM account_lifecycle_holds x WHERE x.lifecycle_id=$2 AND x.status='ACTIVE' AND x.id IS DISTINCT FROM h.id)::text AS other_holds
    FROM payout_requests p
    LEFT JOIN account_lifecycle_holds h ON h.lifecycle_id=$2 AND h.reason='PAYOUT_PROCEED_REQUIRED' AND h.source_operation_key=p.id::text AND h.status='ACTIVE'
    LEFT JOIN payout_provider_transfers t ON t.payout_id=p.id
    JOIN funded_accounts f ON f.id=p.funded_account_id
    JOIN trading_accounts a ON a.id=$3
    JOIN funded_account_instances i ON i.trading_account_id=a.id AND i.funded_account_id=f.id
    WHERE p.id=$1`,
      [payoutId, lifecycle.id, lifecycle.currentTradingAccountId],
    )
  ).rows[0];
  if (!row) throw new Error("PAYOUT_PROCEED_LINEAGE");
  // Coverage is selected by lifecycle target; legacy shared rows never grant entitlement.
  const coverage = await readSubscriptionCoverage(q as DatabaseTransaction, lifecycle, {
    lock: false,
  });
  return {
    payoutId,
    payoutFundedAccountId: row.funded_account_id,
    lifecycleFundedAccountId: lifecycle.fundedAccountId,
    payoutStatus: row.status,
    payoutVersion: BigInt(row.version),
    lifecycleVersion: lifecycle.version,
    lifecycleState: lifecycle.state,
    holdId: row.hold_id,
    holdVersion: row.hold_version === null ? null : BigInt(row.hold_version),
    transferOutcomeState: row.outcome_state,
    transferReconciliationStatus: row.reconciliation_status,
    coverageActive:
      coverage.kind === "RESOLVED" &&
      coverage.paidThroughText !== null &&
      coverage.paidThroughText > now.text,
    unreconciledIntentCount: Number(row.intents),
    openPositionCount: Number(row.positions),
    workingOrderCount: Number(row.orders),
    otherActiveHoldCount: Number(row.other_holds),
    fundedStatus: row.funded_status,
    instanceStatus: row.instance_status,
    tradingStatus: row.trading_status,
    lockReason: row.lock_reason,
  };
}
export async function insertPayoutProceedAuthorization(
  tx: DatabaseTransaction,
  i: {
    id: string;
    payoutId: string;
    holdId: string;
    lifecycleId: string;
    adminIdentityId: string;
    idempotencyKey: string;
    requestFingerprint: string;
    expectedPayoutVersion: bigint;
    expectedLifecycleVersion: bigint;
    payoutStatus: "PAID" | "REJECTED" | "CANCELLED";
    auditEventId: string;
    resultingPermissions: object;
  },
): Promise<{ id: string; authorizedAt: string }> {
  const row = (
    await tx.query<{ id: string; authorized_at: string }>(
      `INSERT INTO payout_proceed_authorizations
    (id,payout_request_id,hold_id,lifecycle_id,admin_identity_id,idempotency_key,request_fingerprint,expected_payout_version,expected_lifecycle_version,payout_status_at_authorization,audit_event_id,resulting_permissions)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb)
    RETURNING id,to_char(authorized_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS authorized_at`,
      [
        i.id,
        i.payoutId,
        i.holdId,
        i.lifecycleId,
        i.adminIdentityId,
        i.idempotencyKey,
        i.requestFingerprint,
        i.expectedPayoutVersion.toString(),
        i.expectedLifecycleVersion.toString(),
        i.payoutStatus,
        i.auditEventId,
        JSON.stringify(i.resultingPermissions),
      ],
    )
  ).rows[0];
  if (!row) throw new Error("PAYOUT_PROCEED_AUTHORIZATION_MISSING");
  return { id: row.id, authorizedAt: row.authorized_at };
}
export async function releasePayoutProceedHold(
  tx: DatabaseTransaction,
  i: {
    holdId: string;
    holdVersion: bigint;
    authorizationId: string;
    adminIdentityId: string;
    auditEventId: string;
  },
): Promise<void> {
  const result = await tx.query(
    `UPDATE account_lifecycle_holds SET status='RELEASED',release_actor_type='ADMIN',released_by_admin_id=$3,release_audit_event_id=$4,release_operation_id=$5,released_at=clock_timestamp(),version=version+1 WHERE id=$1 AND version=$2 AND status='ACTIVE' AND reason='PAYOUT_PROCEED_REQUIRED'`,
    [i.holdId, i.holdVersion.toString(), i.adminIdentityId, i.auditEventId, i.authorizationId],
  );
  if (result.rowCount !== 1) throw new Error("LIFECYCLE_HOLD_VERSION_CONFLICT");
}
