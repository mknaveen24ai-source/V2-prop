import { createHash, randomUUID } from "node:crypto";
import {
  assertAccountRiskSettled,
  decideLifecycleDeadlines,
  enforceLifecycleDeadlines,
  insertPayoutProceedAuthorization,
  lockLifecycleAuthority,
  readDatabaseRiskNow,
  readPayoutProceedFacts,
  releasePayoutProceedHold,
  withTransaction,
  type DatabaseClient,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import { recordAdminAuditEventWithId } from "../../../platform/audit/index.js";
import { evaluateProceedBlockers } from "../domain/payout-proceed-policy.js";
import {
  payoutReleaseGateFromConfig,
  type PayoutReleaseGate,
} from "../infrastructure/payout-release-gate.js";

export interface PayoutProceedInput {
  readonly payoutId: string;
  readonly adminId: string;
  readonly expectedPayoutVersion: bigint;
  readonly expectedLifecycleVersion: bigint;
  readonly reason: string;
  readonly idempotencyKey: string;
}

const PERMISSIONS = Object.freeze({
  tradingAccountStatus: "ACTIVE" as const,
  fundedAccountStatus: "ACTIVE" as const,
  remainingActiveHolds: 0 as const,
});

export interface PayoutProceedResult {
  readonly authorizationId: string;
  readonly payoutId: string;
  readonly holdId: string;
  readonly lifecycleId: string;
  readonly authorizedAt: string;
  readonly payoutStatus: "PAID" | "REJECTED" | "CANCELLED";
  readonly resultingPermissions: typeof PERMISSIONS;
  readonly replayed: boolean;
  readonly lifecycleState: string;
}

interface AuthorizationRow extends QueryResultRow {
  id: string;
  payout_request_id: string;
  hold_id: string;
  lifecycle_id: string;
  request_fingerprint: string;
  payout_status_at_authorization: "PAID" | "REJECTED" | "CANCELLED";
  authorized_at: string;
  state: string;
}

function fail(code: string): Error {
  return Object.assign(new Error(code), { code });
}

async function replay(
  tx: DatabaseTransaction,
  key: string,
  fingerprint: string,
): Promise<PayoutProceedResult | null> {
  const found = (
    await tx.query<AuthorizationRow>(
      `SELECT a.id,a.payout_request_id,a.hold_id,a.lifecycle_id,a.request_fingerprint,
              a.payout_status_at_authorization,l.state,
              to_char(a.authorized_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS authorized_at
         FROM payout_proceed_authorizations a JOIN account_lifecycles l ON l.id=a.lifecycle_id
        WHERE a.idempotency_key=$1`,
      [key],
    )
  ).rows[0];
  if (found === undefined) return null;
  if (found.request_fingerprint !== fingerprint) throw fail("IDEMPOTENCY_KEY_REUSED");
  return {
    authorizationId: found.id,
    payoutId: found.payout_request_id,
    holdId: found.hold_id,
    lifecycleId: found.lifecycle_id,
    authorizedAt: found.authorized_at,
    payoutStatus: found.payout_status_at_authorization,
    resultingPermissions: PERMISSIONS,
    replayed: true,
    lifecycleState: found.state,
  };
}

async function discover(tx: DatabaseTransaction, payoutId: string) {
  const found = (
    await tx.query<{ trading_account_id: string; user_id: string } & QueryResultRow>(
      `SELECT i.trading_account_id,p.user_id FROM payout_requests p
         JOIN funded_account_instances i ON i.funded_account_id=p.funded_account_id
        WHERE p.id=$1 ORDER BY i.instance_number DESC LIMIT 1`,
      [payoutId],
    )
  ).rows[0];
  if (found === undefined) throw fail("PAYOUT_NOT_FOUND");
  return found;
}

/** A separate authorization releases a payout hold; it never transfers money or grants time. */
export class PayoutProceedService {
  constructor(
    private readonly database: DatabaseClient,
    private readonly releaseGate: PayoutReleaseGate = payoutReleaseGateFromConfig(),
  ) {}

  async proceed(input: PayoutProceedInput): Promise<PayoutProceedResult> {
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(input.idempotencyKey))
      throw fail("IDEMPOTENCY_KEY_REQUIRED");
    if (input.reason.trim().length < 3 || input.reason.length > 1000)
      throw fail("PAYOUT_PROCEED_REASON_INVALID");
    if (input.expectedPayoutVersion < 0n || input.expectedLifecycleVersion < 0n)
      throw fail("PAYOUT_PROCEED_STALE_VERSION");
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          payoutId: input.payoutId,
          adminId: input.adminId,
          expectedPayoutVersion: input.expectedPayoutVersion.toString(),
          expectedLifecycleVersion: input.expectedLifecycleVersion.toString(),
          reason: input.reason,
        }),
      )
      .digest("hex");
    const outcome = await withTransaction(this.database.pool, async (tx) => {
      const prior = await replay(tx, input.idempotencyKey, fingerprint);
      if (prior !== null) return { result: prior };
      const target = await discover(tx, input.payoutId);
      const authority = await lockLifecycleAuthority(
        tx,
        { by: "account", tradingAccountId: target.trading_account_id },
        { subscription: true },
      );
      if (authority === null) throw fail("PAYOUT_PROCEED_NO_HOLD");
      await tx.query("SELECT id FROM payout_requests WHERE id=$1 FOR UPDATE", [input.payoutId]);
      await tx.query("SELECT id FROM payout_provider_transfers WHERE payout_id=$1 FOR UPDATE", [
        input.payoutId,
      ]);
      await tx.query(
        `SELECT id FROM account_lifecycle_holds WHERE lifecycle_id=$1
        AND reason='PAYOUT_PROCEED_REQUIRED' AND source_operation_key=$2 FOR UPDATE`,
        [authority.lifecycle.id, input.payoutId],
      );
      const concurrent = await replay(tx, input.idempotencyKey, fingerprint);
      if (concurrent !== null) return { result: concurrent };
      let deadline = await enforceLifecycleDeadlines(tx, authority.lifecycle, {
        coverage: authority.coverage,
      });
      if (deadline.kind !== "CLEAR" || deadline.coverage !== "ACTIVE")
        return {
          refused:
            deadline.kind === "EXPIRED" || deadline.kind === "CLEAR"
              ? "PAYOUT_PROCEED_SUBSCRIPTION_NOT_ACTIVE"
              : "PAYOUT_PROCEED_LIFECYCLE_NOT_OPEN",
        };
      let now = await readDatabaseRiskNow(tx);
      let facts = await readPayoutProceedFacts(tx, deadline.lifecycle, input.payoutId, now);
      const blockers = evaluateProceedBlockers({
        ...facts,
        expectedPayoutVersion: input.expectedPayoutVersion,
        expectedLifecycleVersion: input.expectedLifecycleVersion,
      });
      if (blockers[0] !== undefined) throw fail(blockers[0]);
      await this.gate("PAYOUT_PROCEED_RISK_BLOCKED", () =>
        assertAccountRiskSettled(tx, target.trading_account_id),
      );
      await this.gate("PAYOUT_PROCEED_COMPLIANCE_BLOCKED", () =>
        this.releaseGate.assertReleasable(tx, { payoutId: input.payoutId, userId: target.user_id }),
      );
      // Screening can span a deadline. Re-sample authoritative time after it, commit any due
      // materialization, and refuse before creating authorization or releasing the hold.
      deadline = await enforceLifecycleDeadlines(tx, deadline.lifecycle, {
        coverage: authority.coverage,
      });
      if (deadline.kind !== "CLEAR" || deadline.coverage !== "ACTIVE")
        return {
          refused:
            deadline.kind === "EXPIRED" || deadline.kind === "CLEAR"
              ? "PAYOUT_PROCEED_SUBSCRIPTION_NOT_ACTIVE"
              : "PAYOUT_PROCEED_LIFECYCLE_NOT_OPEN",
        };
      now = deadline.now;
      facts = await readPayoutProceedFacts(tx, deadline.lifecycle, input.payoutId, now);
      const currentBlockers = evaluateProceedBlockers({
        ...facts,
        expectedPayoutVersion: input.expectedPayoutVersion,
        expectedLifecycleVersion: input.expectedLifecycleVersion,
      });
      if (currentBlockers[0] !== undefined) throw fail(currentBlockers[0]);
      await this.gate("PAYOUT_PROCEED_DAY_AUTHORITY_BLOCKED", () =>
        tx.query("SELECT assert_account_day_write($1,$2::timestamptz)", [
          target.trading_account_id,
          now.text,
        ]),
      );
      const auditEventId = await recordAdminAuditEventWithId(tx, {
        action: "PAYOUT_PROCEED",
        targetType: "PAYOUT",
        targetId: input.payoutId,
        before: {
          payoutStatus: facts.payoutStatus,
          holdId: facts.holdId,
          payoutVersion: facts.payoutVersion.toString(),
          lifecycleVersion: facts.lifecycleVersion.toString(),
        },
        after: { reason: input.reason, resultingPermissions: PERMISSIONS },
      });
      if (auditEventId === null) throw fail("PAYOUT_PROCEED_AUDIT_CONTEXT_REQUIRED");
      if (facts.holdId === null || facts.holdVersion === null) throw fail("PAYOUT_PROCEED_NO_HOLD");
      if (
        facts.payoutStatus !== "PAID" &&
        facts.payoutStatus !== "REJECTED" &&
        facts.payoutStatus !== "CANCELLED"
      )
        throw fail("PAYOUT_PROCEED_PAYOUT_NOT_SETTLED");
      const authorized = await insertPayoutProceedAuthorization(tx, {
        id: randomUUID(),
        payoutId: input.payoutId,
        holdId: facts.holdId,
        lifecycleId: authority.lifecycle.id,
        adminIdentityId: input.adminId,
        idempotencyKey: input.idempotencyKey,
        requestFingerprint: fingerprint,
        expectedPayoutVersion: input.expectedPayoutVersion,
        expectedLifecycleVersion: input.expectedLifecycleVersion,
        payoutStatus: facts.payoutStatus,
        auditEventId,
        resultingPermissions: PERMISSIONS,
      });
      await releasePayoutProceedHold(tx, {
        holdId: facts.holdId,
        holdVersion: facts.holdVersion,
        authorizationId: authorized.id,
        adminIdentityId: input.adminId,
        auditEventId,
      });
      const trading = await tx.query(
        `UPDATE trading_accounts SET status='ACTIVE',lock_reason=NULL,
        updated_at=$2::timestamptz,version=version+1 WHERE id=$1 AND status='LOCKED' AND lock_reason='PAYOUT_ACTIVE'`,
        [target.trading_account_id, now.text],
      );
      const funded = await tx.query(
        `UPDATE funded_accounts SET status='ACTIVE',updated_at=$2::timestamptz,
        version=version+1 WHERE id=$1 AND status='PAYOUT_LOCKED'`,
        [facts.payoutFundedAccountId, now.text],
      );
      if (trading.rowCount !== 1 || funded.rowCount !== 1)
        throw fail("PAYOUT_PROCEED_ACCOUNT_STATE");
      await tx.query(
        `INSERT INTO outbox_messages (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at)
        VALUES ($1,'PayoutProceedAuthorized','Payout',$2,$3::jsonb,$4::timestamptz,$4::timestamptz)`,
        [
          randomUUID(),
          input.payoutId,
          JSON.stringify({
            payoutId: input.payoutId,
            fundedAccountId: facts.payoutFundedAccountId,
            tradingAccountId: target.trading_account_id,
            lifecycleId: authority.lifecycle.id,
            authorizationId: authorized.id,
          }),
          now.text,
        ],
      );
      return {
        result: {
          authorizationId: authorized.id,
          payoutId: input.payoutId,
          holdId: facts.holdId,
          lifecycleId: authority.lifecycle.id,
          authorizedAt: authorized.authorizedAt,
          payoutStatus: facts.payoutStatus,
          resultingPermissions: PERMISSIONS,
          replayed: false,
          lifecycleState: deadline.lifecycle.state,
        } satisfies PayoutProceedResult,
      };
    });
    if (outcome.refused !== undefined) throw fail(outcome.refused);
    return outcome.result;
  }

  preview(payoutId: string) {
    return withTransaction(this.database.pool, async (tx) => {
      const target = await discover(tx, payoutId);
      const authority = await lockLifecycleAuthority(
        tx,
        { by: "account", tradingAccountId: target.trading_account_id },
        { subscription: true },
      );
      if (authority === null) return { blockers: ["PAYOUT_PROCEED_NO_HOLD"], facts: null };
      const now = await readDatabaseRiskNow(tx);
      const facts = await readPayoutProceedFacts(tx, authority.lifecycle, payoutId, now);
      const due =
        authority.lifecycle.state === "OPEN" && authority.lifecycle.inactivityDeadlineText !== null
          ? decideLifecycleDeadlines({
              nowText: now.text,
              inactivityDeadlineText: authority.lifecycle.inactivityDeadlineText,
              coverage: authority.coverage,
            })
          : null;
      const blockers = evaluateProceedBlockers({
        ...facts,
        ...(due?.kind === "TERMINAL" ? { lifecycleState: "PERMANENTLY_CLOSED" } : {}),
        expectedPayoutVersion: facts.payoutVersion,
        expectedLifecycleVersion: facts.lifecycleVersion,
      });
      // Bigints cross the HTTP boundary as exact strings; no wallet/provider payload is exposed.
      return {
        blockers,
        facts: {
          ...facts,
          payoutVersion: facts.payoutVersion.toString(),
          lifecycleVersion: facts.lifecycleVersion.toString(),
          holdVersion: facts.holdVersion?.toString() ?? null,
          terminalDue: due?.kind === "TERMINAL",
        },
      };
    });
  }

  private async gate(code: string, check: () => Promise<unknown>): Promise<void> {
    try {
      await check();
    } catch {
      throw fail(code);
    }
  }
}
