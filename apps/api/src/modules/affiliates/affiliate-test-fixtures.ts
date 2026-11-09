/**
 * Test-only fixtures for the affiliate persistence integration tests (factory databases only).
 * Not imported by production code. Every helper writes through plain SQL on the isolated database.
 */
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { withTransaction } from "@propfirm/database";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";

export const MIGRATIONS_FOLDER = fileURLToPath(
  new URL("../../../../../packages/database/src/migrations", import.meta.url),
);

export function openFactoryDatabase(): Promise<IsolatedTestDatabase> {
  return createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder: MIGRATIONS_FOLDER,
  });
}

let displayNumber = 710000;

export async function seedUser(db: IsolatedTestDatabase, at: Date): Promise<string> {
  const id = randomUUID();
  displayNumber += 1;
  await db.client.query(
    `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
     VALUES ($1,$2,$3,$3,'ACTIVE',$4,$4)`,
    [id, displayNumber, `${id}@example.test`, at],
  );
  return id;
}

export interface SeededAffiliate {
  readonly userId: string;
  readonly affiliateId: string;
  readonly codeId: string;
  readonly code: string;
}

export async function seedAffiliate(
  db: IsolatedTestDatabase,
  at: Date,
  code: string,
): Promise<SeededAffiliate> {
  const userId = await seedUser(db, at);
  const affiliateId = randomUUID();
  const codeId = randomUUID();
  await db.client.query(
    "INSERT INTO affiliate_profiles(id,user_id,status,created_at,updated_at) VALUES($1,$2,'ACTIVE',$3,$3)",
    [affiliateId, userId, at],
  );
  await db.client.query(
    `INSERT INTO affiliate_codes(id,affiliate_id,code_normalized,code_display,code_source,status,created_at,updated_at)
     VALUES($1,$2,$3,$3,'CUSTOM','ACTIVE',$4,$4)`,
    [codeId, affiliateId, code.toUpperCase(), at],
  );
  return { userId, affiliateId, codeId, code: code.toUpperCase() };
}

export interface SeededAdmin {
  readonly adminId: string;
  /** Mints one `admin_audit_events` row and returns its id (the caller-recorded audit reference). */
  readonly audit: (action: string) => Promise<string>;
}

export async function seedAdmin(db: IsolatedTestDatabase, at: Date): Promise<SeededAdmin> {
  const adminId = randomUUID();
  await db.client.query(
    `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
     VALUES($1,$2,$2,'Fixture Admin','SUPER_ADMIN','ACTIVE',$3,$3)`,
    [adminId, `${adminId}@example.test`, at],
  );
  return {
    adminId,
    audit: async (action: string) => {
      const id = randomUUID();
      await db.client.query(
        `INSERT INTO admin_audit_events(id,occurred_at,surface,actor_id,actor_role,action,target_type,target_id,request_id,recorded_in_transaction)
         VALUES($1::uuid,$2,'ADMIN',$3,'SUPER_ADMIN',$4,'AFFILIATE_CONFIG',$1::text,$5,true)`,
        [id, at, adminId, action, `fixture:${id}`],
      );
      return id;
    },
  };
}

export interface RollingObligationInput {
  readonly userId: string;
  readonly at: Date;
  readonly weeks: number;
  readonly plan?: "ONE_STEP" | "TWO_STEP";
  readonly size?: string;
  /** Unit price snapshot of the obligation (defaults to the published price): gross = unit x weeks. */
  readonly unitPrice?: string;
  readonly category:
    "FIRST_PURCHASE" | "FIRST_PURCHASE_MULTIWEEK" | "ORDINARY_RENEWAL" | "REACTIVATION";
  readonly attribution?: { periodId: string; codeId: string } | null;
  readonly override?: { versionId: string; rate: string } | null;
  readonly categoryPolicyVersionId?: string | null;
  /** The affiliate discount that explains `amount` (a RESERVED redemption is written in the same transaction). */
  readonly discount?: {
    versionId: string;
    source: "AFFILIATE_GLOBAL" | "AFFILIATE_CODE";
    amount: string;
  } | null;
}

export interface SeededRollingObligation {
  readonly subscriptionId: string;
  readonly obligationId: string;
  readonly paymentId: string;
  /** Net amount = commission basis. */
  readonly net: string;
}

/**
 * A FUNDED-scope rolling subscription (no checkout needed), one rolling `DUE` obligation and one
 * `CONFIRMED` payment, with the same CHECK-complete column set issuance will use. The purpose is
 * always SUBSCRIPTION_RENEWAL (a PURCHASE payment would need a checkout); the commission service never
 * reads the purpose, only the category, the basis, the weeks and the captured versions.
 */
export async function seedRollingObligation(
  db: IsolatedTestDatabase,
  input: RollingObligationInput,
): Promise<SeededRollingObligation> {
  const plan = input.plan ?? "ONE_STEP";
  const size = input.size ?? "10000";
  const price = (
    await db.client.query<{ id: string; unit_price: string }>(
      "SELECT id, unit_price::text AS unit_price FROM subscription_price_versions WHERE plan=$1 AND account_size=$2::numeric AND status='PUBLISHED'",
      [plan, size],
    )
  ).rows[0]!;
  const unit = input.unitPrice ?? price.unit_price;
  const amounts = (
    await db.client.query<{ gross: string; net: string; discount: string }>(
      `SELECT g::text AS gross, (g - d)::text AS net, d::text AS discount
         FROM (SELECT ($1::numeric * $2)::numeric(24,8) AS g, COALESCE($3::numeric, 0)::numeric(24,8) AS d) t`,
      [unit, input.weeks, input.discount?.amount ?? null],
    )
  ).rows[0]!;
  const { gross, net, discount } = amounts;
  const subscriptionId = randomUUID();
  const obligationId = randomUUID();
  const paymentId = randomUUID();
  await db.client.query(
    `INSERT INTO weekly_subscriptions(id,user_id,account_size,weekly_fee,scope,plan,price_version_id,billing_state,created_at,updated_at)
     VALUES($1,$2,$3::numeric,$4::numeric,'FUNDED',$5,$6,'PENDING',$7,$7)`,
    [subscriptionId, input.userId, size, price.unit_price, plan, price.id, input.at],
  );
  await withTransaction(db.client.pool, async (t) => {
    await t.query(
      `INSERT INTO billing_obligations
         (id,subscription_id,purpose,amount,base_amount,discount_amount,commission_basis,state,idempotency_key,
          affiliate_code_id,purchased_weeks,duration_seconds,unit_price,price_version_id,discount_source,
          attribution_period_id,commission_category,override_state,override_version_id,override_rate,
          category_policy_version_id,request_fingerprint,created_at,updated_at,affiliate_discount_version_id)
       VALUES($1,$2,'SUBSCRIPTION_RENEWAL',$3::numeric,$4::numeric,$5::numeric,$3::numeric,'DUE',$6,$7,$8,$9,$10::numeric,$11,$12,
              $13,$14,$15,$16,$17::numeric,$18,$19,$20,$20,$21)`,
      [
        obligationId,
        subscriptionId,
        net,
        discount === "0.00000000" ? null : gross,
        discount,
        `fixture:${obligationId}`,
        input.attribution?.codeId ?? null,
        input.weeks,
        input.weeks * 604800,
        unit,
        price.id,
        input.discount?.source ?? "NONE",
        input.attribution?.periodId ?? null,
        input.category,
        input.override === undefined || input.override === null ? "NONE" : "APPLIED",
        input.override?.versionId ?? null,
        input.override?.rate ?? null,
        input.categoryPolicyVersionId ?? null,
        "a".repeat(64),
        input.at,
        input.discount?.versionId ?? null,
      ],
    );
    if (input.discount !== undefined && input.discount !== null)
      await t.query(
        `INSERT INTO affiliate_discount_redemptions(id,obligation_id,discount_version_id,amount,state,created_at)
         VALUES (gen_random_uuid(),$1,$2,$3::numeric,'RESERVED',$4)`,
        [obligationId, input.discount.versionId, discount, input.at],
      );
  });
  await db.client.query(
    `INSERT INTO payments(id,public_payment_id,idempotency_key,user_id,purpose,billing_obligation_id,asset,network,status,provider,created_at,updated_at)
     VALUES($1::uuid,$1::text,$1::text,$2,'SUBSCRIPTION_RENEWAL',$3,'CRYPTO','PLISIO_HOSTED','CONFIRMED','PLISIO',$4,$4)`,
    [paymentId, input.userId, obligationId, input.at],
  );
  return { subscriptionId, obligationId, paymentId, net };
}
