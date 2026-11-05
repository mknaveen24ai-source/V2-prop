import { randomUUID } from "node:crypto";
import {
  withTransaction,
  createFundedLifecycleForActivation,
  openAccountLifecycle,
  lockRollingBillingAuthority,
  grantSubscriptionCoverage,
  readDatabaseRiskNow,
} from "@propfirm/database";
import {
  seedVerifiedCalendarFixture,
  queryBalanceFixture,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { DrizzleUniversalFundedService } from "../../funded/infrastructure/index.js";
import { seedKycEvidence } from "../../compliance/infrastructure/kyc-evidence-fixture.js";
export const USER_ID = "55000000-0000-4000-8000-000000000001";
export const ADMIN_ID = "55000000-0000-4000-8000-000000000002";
export const APPROVER_ID = "55000000-0000-4000-8000-000000000003";
export const PAYER_ID = "55000000-0000-4000-8000-000000000004";
const ACTIVATED_AT = new Date();
export async function seedRollingPayoutFixture(database: IsolatedTestDatabase, size = "10000") {
  // Each policy scenario has a fresh authority; capital containment from a
  // previous paid test cannot authorize synthetic trading profit in this one.
  await database.client.query(
    "CREATE OR REPLACE FUNCTION public.prop_venturas_risk_now() RETURNS timestamptz LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS $$ SELECT clock_timestamp() $$",
    [],
  );
  await resetDatabaseTables(database);
  await database.client.query(
    `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,550001,'payout@example.test','payout@example.test','ACTIVE',$2,$2)`,
    [USER_ID, ACTIVATED_AT],
  );
  await database.client.query(
    `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES ($1,'payout-admin@example.test','payout-admin@example.test','Payout Admin',
               'SUPER_ADMIN','ACTIVE',$2,$2),
              ($3,'payout-approver@example.test','payout-approver@example.test','Payout Approver',
               'SUPER_ADMIN','ACTIVE',$2,$2),
              ($4,'payout-payer@example.test','payout-payer@example.test','Payout Payer',
               'SUPER_ADMIN','ACTIVE',$2,$2)`,
    [ADMIN_ID, ACTIVATED_AT, APPROVER_ID, PAYER_ID],
  );
  await database.client.query(
    `INSERT INTO display_id_counters(namespace,next_value,updated_at)
       VALUES ('FUNDED',5501,$1),('PAYOUT',5501,$1)
       ON CONFLICT(namespace) DO UPDATE SET next_value=EXCLUDED.next_value,updated_at=EXCLUDED.updated_at`,
    [ACTIVATED_AT],
  );
  await database.client.query(
    `INSERT INTO challenge_products(id,product_version,challenge_type,account_size,base_price,currency,status,billing_kind,created_at,updated_at)
      VALUES($1,1,'ONE_STEP',10000,9,'USD','ACTIVE','WEEKLY',$2,$2)`,
    [randomUUID(), ACTIVATED_AT],
  );
  const product = await database.client.query<{ id: string } & Record<string, unknown>>(
    "SELECT id FROM challenge_products WHERE account_size=10000 AND billing_kind='WEEKLY' ORDER BY id LIMIT 1",
    [],
  );
  const productId = product.rows[0]?.id;
  if (productId === undefined) throw new Error("Current weekly 10K fixture missing");
  const checkoutId = randomUUID();
  const orderId = randomUUID();
  const challengeId = randomUUID();
  await database.client.query(
    `INSERT INTO challenge_checkouts
         (id,public_checkout_id,user_id,challenge_product_id,product_snapshot,quantity,
          unit_base_amount,unit_discount_amount,unit_final_amount,total_base_amount,
          total_discount_amount,total_final_amount,currency,code_application_type,status,
          idempotency_key,request_fingerprint,created_at,updated_at,completed_at,version)
       VALUES ($1,$2,$3,$4,'{}',1,10,0,10,10,0,10,'USD','NONE','COMPLETED',$5,$6,$7,$7,$7,0)`,
    [checkoutId, randomUUID(), USER_ID, productId, randomUUID(), randomUUID(), ACTIVATED_AT],
  );
  await database.client.query(
    `INSERT INTO challenge_orders
         (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,
          base_amount,discount_amount,final_amount,currency,code_application_type,status,
          created_at,updated_at,completed_at,version)
       VALUES ($1,$2,$3,$4,$5,'{}',10,0,10,'USD','NONE','COMPLETED',$6,$6,$6,0)`,
    [orderId, randomUUID(), checkoutId, USER_ID, productId, ACTIVATED_AT],
  );
  await database.client.query(
    `INSERT INTO challenges
         (id,user_id,challenge_order_id,challenge_type,challenge_model_id,model_rule_version_id,
          original_account_size,product_version,current_phase_number,status,created_at,completed_at,version)
       VALUES ($1,$2,$3,'ONE_STEP',NULL,NULL,$5,1,1,'PASSED',$4,$4,1)`,
    [challengeId, USER_ID, orderId, ACTIVATED_AT, size],
  );
  const kycCaseId = randomUUID();
  await database.client.query(
    `INSERT INTO kyc_cases
         (id,user_id,trigger_type,source_challenge_id,status,created_at,submitted_at,reviewed_at,version)
       VALUES ($1,$2,'CHALLENGE',$3,'APPROVED',$4,$4,$4,3)`,
    [kycCaseId, USER_ID, challengeId, ACTIVATED_AT],
  );
  // F-03: an approved case carries the identity evidence (allowed country, adult DOB) the gates read.
  await seedKycEvidence(database.client, { kycCaseId, submittedAt: ACTIVATED_AT });
  const funded = await new DrizzleUniversalFundedService(
    database.client,
  ).ensureForApprovedChallenge(challengeId, ACTIVATED_AT);
  const fundedAccountId = funded.fundedAccountId;
  const tradingAccountId = funded.tradingAccountId;
  if (!tradingAccountId) throw new Error("ROLLING_FIXTURE_ACCOUNT_MISSING");
  await seedVerifiedCalendarFixture(database);
  const lifecycleId = await withTransaction(database.client.pool, async (tx) => {
    const lifecycle = await createFundedLifecycleForActivation(tx, {
      scope: "FUNDED",
      fundedAccountId,
      tradingAccountId,
    });
    await openAccountLifecycle(tx, lifecycle);
    const subscriptionId = randomUUID(),
      obligationId = randomUUID(),
      paymentId = randomUUID(),
      ledgerId = randomUUID();
    const priceVersionId = randomUUID();
    await tx.query(
      `INSERT INTO subscription_price_versions (id,plan,account_size,version,unit_price,currency,status,effective_from,reason,created_by_admin_id,created_at)
        VALUES ($1,'ONE_STEP',$2,1,9,'USD','PUBLISHED',clock_timestamp(),'Rolling payout fixture',$3,clock_timestamp())`,
      [priceVersionId, size, ADMIN_ID],
    );
    await tx.query(
      `INSERT INTO weekly_subscriptions (id,user_id,initial_checkout_id,funded_account_id,account_size,weekly_fee,scope,plan,price_version_id,billing_state,created_at,updated_at,version)
        VALUES ($1,$2,$3,$4,$5,9,'FUNDED','ONE_STEP',$6,'PENDING',clock_timestamp(),clock_timestamp(),0)`,
      [subscriptionId, USER_ID, checkoutId, fundedAccountId, size, priceVersionId],
    );
    await tx.query(
      `INSERT INTO billing_obligations (id,subscription_id,purpose,amount,commission_basis,discount_amount,state,idempotency_key,created_at,updated_at,version,purchased_weeks,duration_seconds,unit_price,price_version_id,discount_source,commission_category,override_state,request_fingerprint)
        VALUES ($1::uuid,$2,'FUNDED_ACTIVATION',9,9,0,'DUE',$1::text,clock_timestamp(),clock_timestamp(),0,1,604800,9,$3,'NONE','FIRST_PURCHASE','NONE',$4)`,
      [obligationId, subscriptionId, priceVersionId, "a".repeat(64)],
    );
    await tx.query(
      `INSERT INTO payments (id,public_payment_id,idempotency_key,user_id,purpose,billing_obligation_id,asset,status,provider,created_at,updated_at)
        VALUES ($1::uuid,$1::text,$1::text,$2,'FUNDED_ACTIVATION',$3,'USDT','CONFIRMED','plisio',clock_timestamp(),clock_timestamp())`,
      [paymentId, USER_ID, obligationId],
    );
    await tx.query(
      `INSERT INTO ledger_transactions (id,transaction_type,source_type,source_id,idempotency_key,status,occurred_at,posted_at,created_at)
        VALUES ($1::uuid,'WEEKLY_BILLING_RECEIPT','PAYMENT',$2,$1::text,'POSTED',clock_timestamp(),clock_timestamp(),clock_timestamp())`,
      [ledgerId, paymentId],
    );
    const locked = await lockRollingBillingAuthority(tx, subscriptionId);
    await grantSubscriptionCoverage(tx, {
      subscriptionId,
      obligationId,
      paymentId,
      couponGrantId: null,
      purchasedWeeks: 1,
      now: await readDatabaseRiskNow(tx),
      ledgerTransactionId: ledgerId,
      locked: locked.subscription,
    });
    return lifecycle.id;
  });
  await queryBalanceFixture(
    database,
    tradingAccountId,
    `UPDATE trading_accounts SET balance='10300.00000000',equity_snapshot='10300.00000000',
              realized_pnl_snapshot='300.00000000' WHERE id=$1`,
    [tradingAccountId],
  );
  return {
    fundedAccountId,
    tradingAccountId,
    lifecycleId,
    kycCaseId,
    userId: USER_ID,
    reviewerId: ADMIN_ID,
    approverId: APPROVER_ID,
    payerId: PAYER_ID,
  };
}
