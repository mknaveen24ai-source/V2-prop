import { randomUUID } from "node:crypto";
import {
  allocateDisplayNumber,
  assertAccountRiskSettled,
  assertNoPendingAccountRiskHold,
  withTransaction,
  type DatabaseClient,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import { ACCOUNT_LIFECYCLE_SCHEMA_VERSION } from "@propfirm/contracts/account-lifecycle";
import { recordAdminAuditEvent } from "../../../platform/audit/index.js";
import {
  buildFundedRuleSnapshot,
  formatFundedPublicAccountId,
  fundedError,
  fundedStaticFloor,
  normalizeFundedDecimal,
} from "../domain/index.js";

const INACTIVITY_MILLISECONDS = 30 * 24 * 60 * 60_000;

interface UniversalAuthorityRow extends QueryResultRow {
  readonly id: string;
  readonly user_id: string;
  readonly source_challenge_id: string;
  readonly public_account_id: string;
  readonly public_number: string | bigint;
  readonly mode: string | null;
  readonly original_funded_size: string;
  readonly current_funded_size: string;
  readonly status: string;
  readonly activated_at: Date | null;
  readonly last_closed_trade_at: Date | null;
  readonly inactivity_deadline_at: Date | null;
  readonly version: string | bigint;
  readonly trading_account_id: string | null;
  readonly balance: string | null;
  readonly equity_snapshot: string | null;
  readonly static_floor: string | null;
}

const UNIVERSAL_SELECT = `SELECT funded.id,funded.user_id,funded.source_challenge_id,
       funded.public_account_id,funded.public_number,funded.mode,
       funded.original_funded_size::text,funded.current_funded_size::text,funded.status,
       funded.activated_at,funded.last_closed_trade_at,funded.inactivity_deadline_at,
       funded.version,instance.trading_account_id,trading.balance::text,
       trading.equity_snapshot::text,drawdown.current_floor::text AS static_floor
  FROM funded_accounts funded
  LEFT JOIN funded_account_instances instance
    ON instance.funded_account_id=funded.id AND instance.status='ACTIVE'
  LEFT JOIN trading_accounts trading ON trading.id=instance.trading_account_id
  LEFT JOIN drawdown_states drawdown ON drawdown.trading_account_id=instance.trading_account_id`;

function result(row: UniversalAuthorityRow) {
  return Object.freeze({
    fundedAccountId: row.id,
    userId: row.user_id,
    sourceChallengeId: row.source_challenge_id,
    publicAccountId: row.public_account_id,
    publicNumber: row.public_number.toString(),
    mode: row.mode,
    originalFundedSize: row.original_funded_size,
    currentFundedSize: row.current_funded_size,
    status: row.status,
    activatedAt: row.activated_at?.toISOString() ?? null,
    lastClosedTradeAt: row.last_closed_trade_at?.toISOString() ?? null,
    inactivityDeadlineAt: row.inactivity_deadline_at?.toISOString() ?? null,
    tradingAccountId: row.trading_account_id,
    balance: row.balance,
    equity: row.equity_snapshot,
    staticFloor: row.static_floor,
    version: row.version.toString(),
  });
}

async function activeCount(transaction: DatabaseTransaction, userId: string): Promise<number> {
  const counted = await transaction.query<{ count: number } & QueryResultRow>(
    `SELECT COUNT(*)::int AS count FROM funded_accounts
      WHERE user_id=$1 AND status IN ('ACTIVE','PAYOUT_LOCKED','HELD')`,
    [userId],
  );
  return counted.rows[0]?.count ?? 0;
}

async function fundedCap(transaction: DatabaseTransaction): Promise<number> {
  const selected = await transaction.query<
    { max_funded_accounts_per_user: number } & QueryResultRow
  >("SELECT max_funded_accounts_per_user FROM platform_limits WHERE id=1", []);
  const cap = selected.rows[0]?.max_funded_accounts_per_user;
  if (cap === undefined)
    throw fundedError("FUNDED_PLATFORM_LIMITS_UNAVAILABLE", "Funded cap missing");
  return cap;
}

async function appendOutbox(
  transaction: DatabaseTransaction,
  eventType: string,
  aggregateId: string,
  payload: Record<string, unknown>,
  at: Date,
) {
  await transaction.query(
    `INSERT INTO outbox_messages
       (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,
        published_at,attempt_count)
     VALUES ($1,$2,'FundedAccount',$3,$4::jsonb,$5,$5,NULL,0)`,
    [randomUUID(), eventType, aggregateId, JSON.stringify(payload), at],
  );
}

/**
 * `lifecycleOwned` (Phase 6, paid activation of a lifecycle-mapped journey): the 240 hour inactivity
 * deadline belongs to `account_lifecycles`, so the legacy 30-day columns stay NULL here and the
 * outbox event is the contract's `FundedActivated`. The static floor math is the same call.
 */
async function activate(
  transaction: DatabaseTransaction,
  account: UniversalAuthorityRow,
  activatedAt: Date,
  options: { readonly lifecycleOwned?: boolean } = {},
): Promise<string> {
  const lifecycleOwned = options.lifecycleOwned === true;
  if (account.mode !== "UNIVERSAL") {
    throw fundedError("FUNDED_MODE_INVALID", "Universal activation requires UNIVERSAL mode");
  }
  if (account.status !== "PENDING_ACTIVATION" && account.status !== "FUNDED_ACTIVATION_PENDING") {
    throw fundedError("FUNDED_ACTIVATION_NOT_ALLOWED", "Funded account cannot be activated");
  }
  const balance = normalizeFundedDecimal(account.current_funded_size);
  if (balance !== normalizeFundedDecimal(account.original_funded_size)) {
    throw fundedError(
      "FUNDED_ORIGINAL_PRINCIPAL_UNPROVEN",
      "Initial funded balance must equal original principal",
    );
  }
  if (
    ![
      "5000.00000000",
      "10000.00000000",
      "25000.00000000",
      "50000.00000000",
      "100000.00000000",
      "200000.00000000",
    ].includes(balance)
  ) {
    throw fundedError(
      "FUNDED_SIZE_INVALID",
      "Funded account size must be an approved one-step size",
    );
  }
  const ruleSnapshot = buildFundedRuleSnapshot({
    mode: "UNIVERSAL",
    referenceBaseline: balance,
    originalFundedSize: account.original_funded_size,
  });
  const tradingAccountId = randomUUID();
  const instanceId = randomUUID();
  const inactivityDeadline = lifecycleOwned
    ? null
    : new Date(activatedAt.getTime() + INACTIVITY_MILLISECONDS);
  await transaction.query(
    `INSERT INTO trading_accounts
       (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
        floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,lock_reason,
        rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at,closed_at,version)
     VALUES ($1,$2,$3,'FUNDED','USD',$4,$4,$4,'0.00000000','0.00000000','0.00000000',
             'ACTIVE',NULL,$5::jsonb,2,$6,$6,$6,NULL,0)`,
    [
      tradingAccountId,
      account.user_id,
      account.public_account_id,
      balance,
      JSON.stringify(ruleSnapshot),
      activatedAt,
    ],
  );
  await transaction.query(
    `INSERT INTO funded_account_instances
       (id,funded_account_id,trading_account_id,instance_number,status,started_at,ended_at)
     VALUES ($1,$2,$3,1,'ACTIVE',$4,NULL)`,
    [instanceId, account.id, tradingAccountId, activatedAt],
  );
  await transaction.query(
    `INSERT INTO drawdown_states
       (trading_account_id,drawdown_type,highest_balance,reference_balance,current_floor,
        rule_percent,updated_at,version)
     VALUES ($1,'STATIC',NULL,$2,$3,'2.00000000',$4,0)`,
    [tradingAccountId, balance, fundedStaticFloor(balance), activatedAt],
  );
  const updated = await transaction.query(
    `UPDATE funded_accounts SET status='ACTIVE',activated_at=$2,last_closed_trade_at=NULL,
            inactivity_deadline_at=$3,updated_at=$2,version=version+1
      WHERE id=$1 AND status IN ('PENDING_ACTIVATION','FUNDED_ACTIVATION_PENDING')`,
    [account.id, activatedAt, inactivityDeadline],
  );
  if (updated.rowCount !== 1) throw fundedError("FUNDED_ACTIVATION_CONFLICT", "Activation raced");
  await appendOutbox(
    transaction,
    lifecycleOwned ? "FundedActivated" : "UniversalFundedActivated",
    account.id,
    {
      ...(lifecycleOwned
        ? envelope("FundedActivated", account.id, BigInt(account.version) + 1n, activatedAt)
        : {}),
      fundedAccountId: account.id,
      userId: account.user_id,
      tradingAccountId,
      staticFloor: fundedStaticFloor(balance),
      inactivityDeadlineAt: inactivityDeadline?.toISOString() ?? null,
      activatedAt: activatedAt.toISOString(),
    },
    activatedAt,
  );
  return tradingAccountId;
}

/** The lifecycle contract envelope (Q12) for the two Funded events this file emits. */
function envelope(
  eventType: "FundedSubscriptionActivationRequired" | "FundedActivated",
  fundedAccountId: string,
  version: string | bigint,
  at: Date,
) {
  return {
    eventType,
    schemaVersion: ACCOUNT_LIFECYCLE_SCHEMA_VERSION,
    operationId: randomUUID(),
    aggregateId: fundedAccountId,
    aggregateVersion: version.toString(),
    correlationId: `funded:${fundedAccountId}`,
    occurredAt: at.toISOString(),
  };
}

/**
 * PV-ROLLING-MODEL-002 Phase 6 (T11, design 7.2): activates a Funded shell for a paid FUNDED
 * subscription inside the caller's transaction (the rolling fulfillment, after the receipt is
 * accepted). Creates the trading account, instance and STATIC drawdown (static floor math
 * untouched) and marks the Funded account ACTIVE with the legacy inactivity columns NULL (the
 * lifecycle owns the 240 hour deadline). Returns the new trading account id.
 *
 * The caller holds the users and subscription locks; this takes the Funded row lock. A shell that
 * is not unpaid, a subscription that is not this account's FUNDED subscription, or a source
 * challenge that is not lifecycle-mapped is refused, so no path activates a rolling Funded account
 * without the paid subscription.
 */
export async function activateFundedForPaidSubscription(
  transaction: DatabaseTransaction,
  input: { readonly fundedAccountId: string; readonly subscriptionId: string; readonly now: Date },
): Promise<{ readonly tradingAccountId: string }> {
  const selected = await transaction.query<UniversalAuthorityRow>(
    `${UNIVERSAL_SELECT} WHERE funded.id=$1 FOR UPDATE OF funded`,
    [input.fundedAccountId],
  );
  const account = selected.rows[0];
  if (account === undefined) throw fundedError("FUNDED_NOT_FOUND", "Funded account not found");
  const subscription = await transaction.query(
    `SELECT id FROM weekly_subscriptions
      WHERE id=$1 AND funded_account_id=$2 AND user_id=$3 AND scope='FUNDED'`,
    [input.subscriptionId, account.id, account.user_id],
  );
  if (subscription.rowCount !== 1) {
    throw fundedError("FUNDED_ACTIVATION_NOT_ALLOWED", "Subscription does not fund this account");
  }
  if (!(await sourceIsLifecycleMapped(transaction, account.source_challenge_id))) {
    throw fundedError("FUNDED_ACTIVATION_NOT_ALLOWED", "Source challenge is not lifecycle mapped");
  }
  const tradingAccountId = await activate(transaction, account, input.now, {
    lifecycleOwned: true,
  });
  return { tradingAccountId };
}

/** True when the source challenge's last attempt account has an `account_lifecycle_accounts` row. */
async function sourceIsLifecycleMapped(
  transaction: DatabaseTransaction,
  sourceChallengeId: string,
): Promise<boolean> {
  const mapped = await transaction.query(
    `SELECT 1 FROM (
       SELECT a.trading_account_id FROM challenge_phases p
         JOIN challenge_phase_attempts a ON a.challenge_phase_id=p.id
        WHERE p.challenge_id=$1 ORDER BY a.started_at DESC,a.id DESC LIMIT 1) last
      JOIN account_lifecycle_accounts m ON m.trading_account_id=last.trading_account_id`,
    [sourceChallengeId],
  );
  return mapped.rowCount === 1;
}

export class DrizzleUniversalFundedService {
  constructor(private readonly database: DatabaseClient) {}

  ensureForApprovedChallenge(sourceChallengeId: string, at: Date) {
    return withTransaction(
      this.database.pool,
      async (transaction) => {
        // Existing subscription recovery locks financial authority before lifecycle parents.
        const source = await transaction.query<
          { user_id: string; trading_account_id: string | null } & QueryResultRow
        >(
          `SELECT c.user_id,a.trading_account_id FROM challenges c
         LEFT JOIN challenge_phases p ON p.challenge_id=c.id
         LEFT JOIN challenge_phase_attempts a ON a.challenge_phase_id=p.id
         WHERE c.id=$1 ORDER BY a.started_at DESC,a.id DESC LIMIT 1`,
          [sourceChallengeId],
        );
        const discovered = source.rows[0];
        if (discovered?.trading_account_id) {
          await transaction.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [
            discovered.trading_account_id,
          ]);
          // The funded account is a benefit of this evaluation's risk outcome (C3).
          await assertAccountRiskSettled(transaction, discovered.trading_account_id);
        }
        // Selector S1 (design 1.2): a lifecycle-mapped journey only ever gets the shell here.
        const lifecycleMapped =
          discovered?.trading_account_id != null &&
          (
            await transaction.query(
              "SELECT 1 FROM account_lifecycle_accounts WHERE trading_account_id=$1",
              [discovered.trading_account_id],
            )
          ).rowCount === 1;
        const existingAuthority = await transaction.query<
          {
            trading_account_id: string;
            funded_account_id: string;
            instance_id: string;
          } & QueryResultRow
        >(
          `SELECT i.trading_account_id,f.id AS funded_account_id,i.id AS instance_id FROM funded_accounts f JOIN funded_account_instances i ON i.funded_account_id=f.id WHERE f.source_challenge_id=$1 ORDER BY i.instance_number DESC LIMIT 1`,
          [sourceChallengeId],
        );
        const fundedAuthority = existingAuthority.rows[0];
        if (fundedAuthority) {
          await transaction.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [
            fundedAuthority.trading_account_id,
          ]);
          await assertNoPendingAccountRiskHold(transaction, fundedAuthority.trading_account_id);
          await transaction.query("SELECT id FROM funded_accounts WHERE id=$1 FOR UPDATE", [
            fundedAuthority.funded_account_id,
          ]);
          await transaction.query(
            "SELECT id FROM funded_account_instances WHERE id=$1 FOR UPDATE",
            [fundedAuthority.instance_id],
          );
        }
        if (discovered)
          await transaction.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [
            discovered.user_id,
          ]);
        const challengeResult = await transaction.query<
          {
            id: string;
            user_id: string;
            original_account_size: string;
            status: string;
          } & QueryResultRow
        >(
          "SELECT id,user_id,original_account_size::text,status FROM challenges WHERE id=$1 FOR UPDATE",
          [sourceChallengeId],
        );
        const challenge = challengeResult.rows[0];
        if (challenge === undefined || challenge.status !== "PASSED") {
          throw fundedError("FUNDED_SOURCE_CHALLENGE_NOT_PASSED", "Source Challenge is not PASSED");
        }
        await transaction.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [challenge.user_id]);
        const kyc = await transaction.query<{ count: number } & QueryResultRow>(
          `SELECT COUNT(*)::int AS count FROM kyc_cases
          WHERE source_challenge_id=$1 AND user_id=$2 AND trigger_type='CHALLENGE'
            AND status='APPROVED'`,
          [challenge.id, challenge.user_id],
        );
        if (kyc.rows[0]?.count !== 1) {
          throw fundedError("FUNDED_KYC_NOT_APPROVED", "Approved Challenge KYC is required");
        }
        const existingResult = await transaction.query<UniversalAuthorityRow>(
          `${UNIVERSAL_SELECT} WHERE funded.source_challenge_id=$1`,
          [challenge.id],
        );
        let account = existingResult.rows[0];
        if (
          account?.trading_account_id &&
          (!fundedAuthority ||
            account.trading_account_id !== fundedAuthority.trading_account_id ||
            account.id !== fundedAuthority.funded_account_id)
        ) {
          throw Object.assign(new Error("SUBSCRIPTION_AUTHORITY_CHANGED"), { code: "40001" });
        }
        if (account && !account.trading_account_id)
          await transaction.query("SELECT id FROM funded_accounts WHERE id=$1 FOR UPDATE", [
            account.id,
          ]);
        if (account === undefined) {
          const cap = await fundedCap(transaction);
          const count = await activeCount(transaction, challenge.user_id);
          const publicNumber = await allocateDisplayNumber(transaction, "FUNDED");
          const fundedAccountId = randomUUID();
          const fundedSize = normalizeFundedDecimal(challenge.original_account_size);
          const status = count >= cap ? "FUNDED_ACTIVATION_PENDING" : "PENDING_ACTIVATION";
          await transaction.query(
            `INSERT INTO funded_accounts
             (id,user_id,source_challenge_id,public_account_id,public_number,mode,
              original_funded_size,current_funded_size,status,activated_at,last_closed_trade_at,
              inactivity_deadline_at,failed_at,created_at,updated_at,version)
           VALUES ($1,$2,$3,$4,$5,'UNIVERSAL',$6,$6,$7,NULL,NULL,NULL,NULL,$8,$8,0)`,
            [
              fundedAccountId,
              challenge.user_id,
              challenge.id,
              formatFundedPublicAccountId(publicNumber),
              publicNumber.toString(),
              fundedSize,
              status,
              at,
            ],
          );
          if (lifecycleMapped)
            await appendOutbox(
              transaction,
              "FundedSubscriptionActivationRequired",
              fundedAccountId,
              {
                ...envelope("FundedSubscriptionActivationRequired", fundedAccountId, 0n, at),
                fundedAccountId,
                sourceChallengeId: challenge.id,
                userId: challenge.user_id,
                status,
              },
              at,
            );
          await appendOutbox(
            transaction,
            "UniversalFundedCreated",
            fundedAccountId,
            {
              fundedAccountId,
              sourceChallengeId: challenge.id,
              userId: challenge.user_id,
              status,
              createdAt: at.toISOString(),
            },
            at,
          );
          const inserted = await transaction.query<UniversalAuthorityRow>(
            `${UNIVERSAL_SELECT} WHERE funded.id=$1 FOR UPDATE OF funded`,
            [fundedAccountId],
          );
          account = inserted.rows[0];
        }
        if (account === undefined) throw new Error("Universal Funded insert returned no row");
        if (account.mode !== "UNIVERSAL") {
          return result(account);
        }
        // Mapped journey (T11): the shell only. No trading account, no activation and no change to
        // `weekly_subscriptions`: the Funded account starts with its own paid FUNDED subscription.
        if (lifecycleMapped) return result(account);
        // Carry the same subscription and original Monday anchor; no second fee or account.
        await transaction.query(
          `UPDATE weekly_subscriptions SET funded_account_id=$2,
          billing_state=CASE WHEN billing_state='PAYMENT_REVIEW' THEN billing_state WHEN paid_through > $3 THEN 'PAID' ELSE 'FUNDED_LOCKED' END,
          updated_at=$3,version=version+1
         WHERE evaluation_challenge_id=$1 AND funded_account_id IS NULL`,
          [sourceChallengeId, account.id, at],
        );
        if (account.status === "ACTIVE") return result(account);
        if (
          account.status === "PENDING_ACTIVATION" ||
          account.status === "FUNDED_ACTIVATION_PENDING"
        ) {
          const cap = await fundedCap(transaction);
          if ((await activeCount(transaction, account.user_id)) < cap) {
            await activate(transaction, account, at);
          }
        }
        const current = await transaction.query<UniversalAuthorityRow>(
          `${UNIVERSAL_SELECT} WHERE funded.id=$1`,
          [account.id],
        );
        const row = current.rows[0];
        if (row === undefined) throw new Error("Universal Funded account disappeared");
        return result(row);
      },
      { maximumAttempts: 3 },
    );
  }

  activatePending(
    fundedAccountId: string,
    at: Date,
    audit?: { readonly adminId: string; readonly reason: string },
  ) {
    return withTransaction(this.database.pool, async (transaction) => {
      const selected = await transaction.query<UniversalAuthorityRow>(
        `${UNIVERSAL_SELECT} WHERE funded.id=$1 FOR UPDATE OF funded`,
        [fundedAccountId],
      );
      const account = selected.rows[0];
      if (account === undefined) throw fundedError("FUNDED_NOT_FOUND", "Funded account not found");
      await transaction.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [account.user_id]);
      if (account.status === "ACTIVE") {
        if (audit !== undefined)
          await recordAdminAuditEvent(transaction, {
            after: { status: "ACTIVE", idempotentReplay: true, reason: audit.reason },
          });
        return result(account);
      }
      if (account.status !== "FUNDED_ACTIVATION_PENDING") {
        throw fundedError("FUNDED_ACTIVATION_NOT_ALLOWED", "Account is not activation pending");
      }
      // A rolling shell has no free activation: only its paid FUNDED subscription activates it.
      if (await sourceIsLifecycleMapped(transaction, account.source_challenge_id)) {
        throw fundedError(
          "FUNDED_ACTIVATION_NOT_ALLOWED",
          "A lifecycle-mapped Funded account activates only through its paid subscription",
        );
      }
      if ((await activeCount(transaction, account.user_id)) >= (await fundedCap(transaction))) {
        throw fundedError("FUNDED_ACCOUNT_CAPACITY_EXCEEDED", "Funded account capacity is full");
      }
      await activate(transaction, account, at);
      if (audit !== undefined) {
        await transaction.query(
          `INSERT INTO rule_audit_history
             (id,admin_id,target_entity,attribute_name,old_value,new_value,reason,
              effective_timestamp,affected_scope,rule_version,created_at)
           VALUES ($1,$2,$3,'funded_activation', $4::jsonb,$5::jsonb,$6,$7,
                   'SPECIFIC_ACCOUNTS',$8,$7)`,
          [
            randomUUID(),
            audit.adminId,
            `funded_account:${account.id}`,
            JSON.stringify({ status: account.status }),
            JSON.stringify({ status: "ACTIVE" }),
            audit.reason,
            at,
            Number(BigInt(account.version) + 1n),
          ],
        );
        await recordAdminAuditEvent(transaction, {
          before: { status: account.status },
          after: { status: "ACTIVE", reason: audit.reason },
        });
      }
      const current = await transaction.query<UniversalAuthorityRow>(
        `${UNIVERSAL_SELECT} WHERE funded.id=$1`,
        [account.id],
      );
      const row = current.rows[0];
      if (row === undefined) throw new Error("Universal Funded account disappeared");
      return result(row);
    });
  }

  async list(userId?: string) {
    const selected = await this.database.query<UniversalAuthorityRow>(
      `${UNIVERSAL_SELECT} WHERE funded.mode='UNIVERSAL'${userId === undefined ? "" : " AND funded.user_id=$1"}
       ORDER BY funded.created_at DESC`,
      userId === undefined ? [] : [userId],
    );
    return Object.freeze(selected.rows.map(result));
  }
}
