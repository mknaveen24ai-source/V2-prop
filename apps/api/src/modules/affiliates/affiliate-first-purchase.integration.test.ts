/** FD-1 uses real immutable evidence and buyer serialization, never invoice counters. */
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { withTransaction } from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  withLegacyHistoryFixture,
  insertChallengeCheckoutFixture,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AffiliateAttributionService } from "./affiliate-attribution-service.js";
import { AffiliateCommissionService } from "./affiliate-commission-service.js";
import {
  readFirstPurchaseEligibility,
  rollingCommercialPolicyBlock,
} from "./affiliate-first-purchase-authority.js";
import {
  MIGRATIONS_FOLDER,
  openFactoryDatabase,
  seedAffiliate,
  seedRollingObligation,
  seedUser,
  type SeededAffiliate,
} from "./affiliate-test-fixtures.js";

import {
  decideRollingFulfillment,
  fulfillRollingCore,
  type RollingFulfillmentContext,
  type RollingFulfillmentDeps,
} from "../billing/rolling-fulfillment.js";

const at = new Date("2026-11-03T12:00:00Z");
describe("FD-1 buyer/profile first purchase authority (0065)", () => {
  let db: IsolatedTestDatabase;
  const commission = new AffiliateCommissionService();
  const attribution = new AffiliateAttributionService();
  const tx = <T>(operation: Parameters<typeof withTransaction<T>>[1]) =>
    withTransaction(db.client.pool, operation);
  // 0068 seals weekly_affiliate_commissions; the 0065 identity guards are still exercised through the
  // seal's test-only history seam (factory test database + propfirm.legacy_history_fixture).
  const legacyWeeklyCommission = (params: unknown[]) =>
    withLegacyHistoryFixture(db, (t) =>
      t.query(
        "INSERT INTO weekly_affiliate_commissions(id,payment_id,obligation_id,affiliate_id,affiliate_code_id,rate,basis,amount,created_at) VALUES(gen_random_uuid(),$1,$2,$3,$4,40,14.99,5.996,$5)",
        params,
      ),
    );
  const eligibility = (buyerUserId: string, affiliateId: string, excludePaymentId?: string) =>
    tx(async (t) => {
      await t.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [buyerUserId]);
      return readFirstPurchaseEligibility(t, {
        buyerUserId,
        affiliateId,
        ...(excludePaymentId ? { excludePaymentId } : {}),
      });
    });
  async function scenario() {
    const affiliate = await seedAffiliate(
      db,
      at,
      `S6${randomUUID().replaceAll("-", "").slice(0, 12)}`,
    );
    const buyer = await seedUser(db, at);
    const period = await tx((t) =>
      attribution.recordCode(t, { buyerUserId: buyer, code: affiliate.code, source: "CHECKOUT" }),
    );
    const issue = () =>
      seedRollingObligation(db, {
        userId: buyer,
        at,
        weeks: 1,
        category: "FIRST_PURCHASE",
        attribution: { periodId: period.period.id, codeId: affiliate.codeId },
      });
    return { affiliate, buyer, period, issue };
  }
  async function genericSale(buyer: string, affiliate: SeededAffiliate, bundle = false) {
    // Synthetic retired one-time product: only SQL provenance is exercised; never a saleable offer.
    const productId = randomUUID();
    await db.client.query(
      "INSERT INTO challenge_products(id,product_version,challenge_type,account_size,base_price,currency,status,billing_kind,created_at,updated_at) VALUES($1,1,'ONE_STEP',10000,14.99,'USD','RETIRED','ONE_TIME',$2,$2)",
      [productId, at],
    );
    const checkoutId = await insertChallengeCheckoutFixture(db, {
      userId: buyer,
      challengeProductId: productId,
      productSnapshot: {},
      unitBaseAmount: "14.99",
      unitFinalAmount: "14.99",
      createdAt: at,
    });
    const orderId = randomUUID();
    await db.client.query(
      "INSERT INTO challenge_orders(id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,base_amount,discount_amount,final_amount,currency,code_application_type,status,created_at,updated_at,completed_at) VALUES($1::uuid,$1::text,$2,$3,$4,'{}',14.99,0,14.99,'USD','AFFILIATE','COMPLETED',$5,$5,$5)",
      [orderId, checkoutId, buyer, productId, at],
    );
    let itemId: string | null = null;
    let spareItemId: string | null = null;
    if (bundle) {
      await db.client.query(
        "UPDATE challenge_checkouts SET checkout_kind='BUNDLE',quantity=2 WHERE id=$1",
        [checkoutId],
      );
      const lineId = randomUUID();
      itemId = randomUUID();
      spareItemId = randomUUID();
      await db.client.query(
        "INSERT INTO challenge_checkout_items(id,checkout_id,line_index,challenge_product_id,product_snapshot,quantity,unit_base_amount,unit_discount_amount,unit_final_amount,line_base_amount,line_discount_amount,line_final_amount) VALUES($1,$2,1,$3,'{}',2,7.495,0,7.495,14.99,0,14.99)",
        [lineId, checkoutId, productId],
      );
      for (const [index, id] of [
        [1, itemId],
        [2, spareItemId],
      ] as const)
        await db.client.query(
          "INSERT INTO challenge_order_items(id,order_id,checkout_item_id,item_index,challenge_product_id,product_snapshot,unit_base_amount,unit_discount_amount,unit_final_amount,status) VALUES($1,$2,$3,$4,$5,'{}',7.495,0,7.495,'FULFILLED')",
          [id, orderId, lineId, index, productId],
        );
    }
    const challengeId = randomUUID();
    await db.client.query(
      "INSERT INTO challenges(id,user_id,challenge_order_id,challenge_order_item_id,challenge_type,original_account_size,product_version,current_phase_number,status,created_at) VALUES($1,$2,$3,$4,'ONE_STEP',10000,1,1,'ACTIVE',$5)",
      [challengeId, buyer, orderId, itemId, at],
    );
    const paymentId = randomUUID();
    await db.client.query(
      "INSERT INTO payments(id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,asset,status,provider,created_at,updated_at) VALUES($1::uuid,$1::text,$1::text,$2,'CHALLENGE_PURCHASE',$3,'CRYPTO','CONFIRMED','PLISIO',$4,$4)",
      [paymentId, buyer, checkoutId, at],
    );
    const attributionId = randomUUID();
    await db.client.query(
      "INSERT INTO affiliate_attributions(id,affiliate_id,affiliate_code_id,challenge_order_id,buyer_user_id,code_used,attributed_at) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [attributionId, affiliate.affiliateId, affiliate.codeId, orderId, buyer, affiliate.code, at],
    );
    const insert = (override: { paymentId?: string; challengeId?: string } = {}) =>
      db.client.query(
        "INSERT INTO affiliate_commissions(id,affiliate_id,challenge_order_id,attribution_id,source_payment_id,source_challenge_id,qualifying_purchase_count_snapshot,tier_rate,applied_rate,commission_basis,commission_amount,currency,recognized_at,created_at) VALUES(gen_random_uuid(),$1,$2,$3,$4,$5,1,40,40,14.99,5.996,'USD',$6,$6)",
        [
          affiliate.affiliateId,
          orderId,
          attributionId,
          override.paymentId ?? paymentId,
          override.challengeId ?? challengeId,
          at,
        ],
      );
    return {
      checkoutId,
      orderId,
      itemId,
      spareItemId,
      challengeId,
      paymentId,
      attributionId,
      insert,
    };
  }

  const recognize = (o: { obligationId: string; paymentId: string }) =>
    tx((t) =>
      commission.recognizeInTransaction(t, {
        payment: { id: o.paymentId },
        obligation: { id: o.obligationId },
        now: at,
        ledgerReceiptId: null,
      }),
    );
  beforeAll(async () => {
    db = await openFactoryDatabase();
    await setDatabaseRiskClock(db, at);
  }, 120_000);
  afterAll(async () => {
    await db.close();
    await db.destroy();
  });

  it("preissued/abandoned invoices consume nothing; first recognition consumes only that profile and replay is unchanged", async () => {
    const s = await scenario();
    const abandoned = await s.issue();
    const paid = await s.issue();
    expect((await eligibility(s.buyer, s.affiliate.affiliateId)).status).toBe("ELIGIBLE");
    expect(await recognize(paid)).toMatchObject({ commissionTotal: "5.99600000", replayed: false });
    const proof = await eligibility(s.buyer, s.affiliate.affiliateId);
    expect(proof.status).toBe("CONSUMED");
    expect(proof.evidence.map((e) => e.payment_id)).toEqual([paid.paymentId]);
    expect((await eligibility(s.buyer, s.affiliate.affiliateId, paid.paymentId)).status).toBe(
      "ELIGIBLE",
    );
    expect(await recognize(paid)).toMatchObject({ replayed: true });
    await expect(recognize(abandoned)).rejects.toMatchObject({ code: "CATEGORY_POLICY_REQUIRED" });
    const other = await seedAffiliate(db, at, `OTHER${randomUUID().slice(0, 8)}`);
    expect((await eligibility(s.buyer, other.affiliateId)).status).toBe("ELIGIBLE");
  });

  it("rollback restores eligibility and direct inserts cannot bypass a consumed relationship", async () => {
    const s = await scenario();
    const first = await s.issue();
    await expect(
      tx(async (t) => {
        await commission.recognizeInTransaction(t, {
          payment: { id: first.paymentId },
          obligation: { id: first.obligationId },
          now: at,
          ledgerReceiptId: null,
        });
        throw new Error("ROLLBACK_PROBE");
      }),
    ).rejects.toThrow("ROLLBACK_PROBE");
    expect((await eligibility(s.buyer, s.affiliate.affiliateId)).status).toBe("ELIGIBLE");
    await recognize(first);
    const second = await s.issue();
    await expect(
      db.client.query(
        `INSERT INTO affiliate_commission_events SELECT gen_random_uuid(), $2::uuid,$3::uuid,allocation_key,event_kind,affiliate_id,affiliate_code_id,attribution_period_id,category,allocated_weeks,counted_weeks,count_before,count_after,tier_before,tier_after,default_rate,override_rate,effective_rate,basis,commission_amount,policy_version,override_version_id,category_policy_version_id,ledger_transaction_id,recognized_at,available_at,created_at FROM affiliate_commission_events WHERE payment_id=$1`,
        [first.paymentId, second.paymentId, second.obligationId],
      ),
    ).rejects.toThrow("FIRST_PURCHASE_RELATIONSHIP_POLICY_REQUIRED");
  });

  it("another code for the same affiliate cannot reset first-purchase authority", async () => {
    const s = await scenario();
    await recognize(await s.issue());
    const codeId = randomUUID();
    const code = `ALT${randomUUID().slice(0, 8)}`.toUpperCase();
    await db.client.query(
      "INSERT INTO affiliate_codes(id,affiliate_id,code_normalized,code_display,code_source,status,created_at,updated_at) VALUES($1,$2,$3,$3,'CUSTOM','ACTIVE',$4,$4)",
      [codeId, s.affiliate.affiliateId, code, at],
    );
    const p = await tx((t) =>
      attribution.recordCode(t, { buyerUserId: s.buyer, code, source: "CODE_ENTRY" }),
    );
    const second = await seedRollingObligation(db, {
      userId: s.buyer,
      at,
      weeks: 1,
      category: "FIRST_PURCHASE",
      attribution: { periodId: p.period.id, codeId },
    });
    await expect(recognize(second)).rejects.toMatchObject({ code: "CATEGORY_POLICY_REQUIRED" });
  });

  it("legacy weekly first recognition blocks rolling and rolling blocks legacy protected inserts", async () => {
    const s = await scenario();
    const old = await s.issue();
    await expect(
      db.client.query(
        "INSERT INTO weekly_affiliate_commissions(id,payment_id,obligation_id,affiliate_id,affiliate_code_id,rate,basis,amount,created_at) VALUES(gen_random_uuid(),$1,$2,$3,$4,40,14.99,5.996,$5)",
        [old.paymentId, old.obligationId, s.affiliate.affiliateId, s.affiliate.codeId, at],
      ),
    ).rejects.toThrow("LEGACY_BILLING_WRITE_RETIRED");
    await legacyWeeklyCommission([
      old.paymentId,
      old.obligationId,
      s.affiliate.affiliateId,
      s.affiliate.codeId,
      at,
    ]);
    expect((await eligibility(s.buyer, s.affiliate.affiliateId)).status).toBe("CONSUMED");
    await expect(recognize(await s.issue())).rejects.toMatchObject({
      code: "CATEGORY_POLICY_REQUIRED",
    });
    const r = await scenario();
    await recognize(await r.issue());
    const legacy = await r.issue();
    await expect(
      legacyWeeklyCommission([
        legacy.paymentId,
        legacy.obligationId,
        r.affiliate.affiliateId,
        r.affiliate.codeId,
        at,
      ]),
    ).rejects.toThrow("FIRST_PURCHASE_RELATIONSHIP_POLICY_REQUIRED");
  });

  it("weekly protected inserts reject another affiliate's code instead of the obligation's captured code", async () => {
    const s = await scenario();
    const sale = await s.issue();
    const other = await seedAffiliate(db, at, `WRONG${randomUUID().slice(0, 8)}`);
    await expect(
      legacyWeeklyCommission([
        sale.paymentId,
        sale.obligationId,
        other.affiliateId,
        other.codeId,
        at,
      ]),
    ).rejects.toThrow("FIRST_PURCHASE_IDENTITY_MISMATCH");
    expect((await eligibility(s.buyer, other.affiliateId)).status).toBe("ELIGIBLE");
  });

  it("weekly protected inserts reject a different code of the same affiliate", async () => {
    const s = await scenario();
    const sale = await s.issue();
    const otherCodeId = randomUUID();
    const code = `WRONG${randomUUID().slice(0, 8)}`.toUpperCase();
    await db.client.query(
      "INSERT INTO affiliate_codes(id,affiliate_id,code_normalized,code_display,code_source,status,created_at,updated_at) VALUES($1,$2,$3,$3,'CUSTOM','ACTIVE',$4,$4)",
      [otherCodeId, s.affiliate.affiliateId, code, at],
    );
    await expect(
      legacyWeeklyCommission([
        sale.paymentId,
        sale.obligationId,
        s.affiliate.affiliateId,
        otherCodeId,
        at,
      ]),
    ).rejects.toThrow("FIRST_PURCHASE_IDENTITY_MISMATCH");
  });

  it("weekly protected inserts reject a payment buyer disconnected from the subscription buyer", async () => {
    const s = await scenario();
    const sale = await s.issue();
    const unrelated = await seedUser(db, at);
    await db.client.query("ALTER TABLE weekly_subscriptions DISABLE TRIGGER USER", []);
    try {
      await db.client.query("UPDATE weekly_subscriptions SET user_id=$2 WHERE id=$1", [
        sale.subscriptionId,
        unrelated,
      ]);
    } finally {
      await db.client.query("ALTER TABLE weekly_subscriptions ENABLE TRIGGER USER", []);
    }
    await expect(
      legacyWeeklyCommission([
        sale.paymentId,
        sale.obligationId,
        s.affiliate.affiliateId,
        s.affiliate.codeId,
        at,
      ]),
    ).rejects.toThrow("FIRST_PURCHASE_IDENTITY_MISMATCH");
  });

  it("weekly protected inserts refuse missing immutable attribution rather than falling back to a customer link", async () => {
    const s = await scenario();
    const sale = await seedRollingObligation(db, {
      userId: s.buyer,
      at,
      weeks: 1,
      category: "FIRST_PURCHASE",
    });
    await db.client.query(
      "INSERT INTO affiliate_customer_links(user_id,affiliate_id,affiliate_code_id,qualifying_purchase_count,updated_at,version) VALUES($1,$2,$3,0,$4,0)",
      [s.buyer, s.affiliate.affiliateId, s.affiliate.codeId, at],
    );
    await expect(
      legacyWeeklyCommission([
        sale.paymentId,
        sale.obligationId,
        s.affiliate.affiliateId,
        s.affiliate.codeId,
        at,
      ]),
    ).rejects.toThrow("FIRST_PURCHASE_IDENTITY_UNPROVEN");
  });

  it.each([false, true])(
    "generic protected inserts accept exact checkout/order/challenge lineage (bundle %s)",
    async (bundle) => {
      const s = await scenario();
      const sale = await genericSale(s.buyer, s.affiliate, bundle);
      await sale.insert();
      expect((await eligibility(s.buyer, s.affiliate.affiliateId)).status).toBe("CONSUMED");
    },
  );

  it("generic protected inserts reject an unrelated same-buyer payment and challenge", async () => {
    const s = await scenario();
    const sale = await genericSale(s.buyer, s.affiliate);
    const unrelated = await genericSale(s.buyer, s.affiliate, true);
    await expect(sale.insert({ paymentId: unrelated.paymentId })).rejects.toThrow(
      "FIRST_PURCHASE_IDENTITY_MISMATCH",
    );
    await expect(sale.insert({ challengeId: unrelated.challengeId })).rejects.toThrow(
      "FIRST_PURCHASE_IDENTITY_MISMATCH",
    );
    expect((await eligibility(s.buyer, s.affiliate.affiliateId)).status).toBe("ELIGIBLE");
  });

  it("generic protected inserts refuse a payment without checkout provenance", async () => {
    const s = await scenario();
    const sale = await genericSale(s.buyer, s.affiliate);
    const renewal = await s.issue();
    await expect(sale.insert({ paymentId: renewal.paymentId })).rejects.toThrow(
      "FIRST_PURCHASE_IDENTITY_UNPROVEN",
    );
  });

  it("generic bundled challenge evidence rejects a disconnected order-item lineage", async () => {
    const s = await scenario();
    const sale = await genericSale(s.buyer, s.affiliate, true);
    const unrelated = await genericSale(s.buyer, s.affiliate, true);
    await db.client.query("UPDATE challenges SET challenge_order_item_id=$2 WHERE id=$1", [
      sale.challengeId,
      unrelated.spareItemId,
    ]);
    await expect(sale.insert()).rejects.toThrow("FIRST_PURCHASE_IDENTITY_MISMATCH");
  });

  it("an unexplained legacy relationship counter is UNPROVEN, never a new commission opportunity", async () => {
    const s = await scenario();
    await db.client.query(
      "INSERT INTO affiliate_customer_links(user_id,affiliate_id,affiliate_code_id,qualifying_purchase_count,updated_at,version) VALUES($1,$2,$3,1,$4,0)",
      [s.buyer, s.affiliate.affiliateId, s.affiliate.codeId, at],
    );
    expect((await eligibility(s.buyer, s.affiliate.affiliateId)).status).toBe("UNPROVEN");
    await expect(recognize(await s.issue())).rejects.toMatchObject({
      code: "CATEGORY_POLICY_REQUIRED",
    });
  });

  it("payment buyer and attribution buyer must match even for direct SQL", async () => {
    const s = await scenario();
    const first = await s.issue();
    await recognize(first);
    const other = await scenario();
    const second = await other.issue();
    await expect(
      db.client.query(
        `INSERT INTO affiliate_commission_events SELECT gen_random_uuid(), $2::uuid,$3::uuid,allocation_key,event_kind,affiliate_id,affiliate_code_id,attribution_period_id,category,allocated_weeks,counted_weeks,count_before,count_after,tier_before,tier_after,default_rate,override_rate,effective_rate,basis,commission_amount,policy_version,override_version_id,category_policy_version_id,ledger_transaction_id,recognized_at,available_at,created_at FROM affiliate_commission_events WHERE payment_id=$1`,
        [first.paymentId, second.paymentId, second.obligationId],
      ),
    ).rejects.toThrow("FIRST_PURCHASE_IDENTITY_MISMATCH");
  });
  it("forward 0065 preserves even historical duplicate protected commissions and gates only new recognition", async () => {
    const folder = await mkdtemp(join(tmpdir(), "affiliate-through64-"));
    let oldDb: IsolatedTestDatabase | undefined;
    try {
      const journal = JSON.parse(
        await readFile(join(MIGRATIONS_FOLDER, "meta/_journal.json"), "utf8"),
      ) as { entries: { idx: number; tag: string }[] };
      journal.entries = journal.entries.filter((entry) => entry.idx <= 64);
      await mkdir(join(folder, "meta"));
      await writeFile(join(folder, "meta/_journal.json"), JSON.stringify(journal));
      for (const entry of journal.entries)
        await copyFile(
          join(MIGRATIONS_FOLDER, `${entry.tag}.sql`),
          join(folder, `${entry.tag}.sql`),
        );
      const legacy = await createIsolatedTestDatabase({
        authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
        migrationsFolder: folder,
      });
      oldDb = legacy;
      await setDatabaseRiskClock(legacy, at);
      const affiliate = await seedAffiliate(legacy, at, "UPGRADE65");
      const buyer = await seedUser(legacy, at);
      const period = await withTransaction(legacy.client.pool, (t) =>
        attribution.recordCode(t, { buyerUserId: buyer, code: affiliate.code, source: "CHECKOUT" }),
      );
      const issue = () =>
        seedRollingObligation(legacy, {
          userId: buyer,
          at,
          weeks: 1,
          category: "FIRST_PURCHASE",
          attribution: { periodId: period.period.id, codeId: affiliate.codeId },
        });
      const insert = (o: { paymentId: string; obligationId: string }) =>
        legacy.client.query(
          "INSERT INTO weekly_affiliate_commissions(id,payment_id,obligation_id,affiliate_id,affiliate_code_id,rate,basis,amount,created_at) VALUES(gen_random_uuid(),$1,$2,$3,$4,40,14.99,5.996,$5)",
          [o.paymentId, o.obligationId, affiliate.affiliateId, affiliate.codeId, at],
        );
      const historicalFirst = await issue();
      const historicalSecond = await issue();
      await insert(historicalFirst);
      await insert(historicalSecond);
      for (const prior of [historicalFirst, historicalSecond])
        await legacy.client.query(
          "UPDATE billing_obligations SET state='SETTLED',settlement_identifier=$2,settled_at=$3 WHERE id=$1",
          [prior.obligationId, `PLISIO:historical-${prior.paymentId}`, at],
        );
      const hashes = async () => {
        const result = [];
        for (const table of [
          "weekly_affiliate_commissions",
          "billing_obligations",
          "payments",
          "affiliate_attribution_periods",
        ])
          result.push(
            (
              await legacy.client.query<{ hash: string }>(
                `SELECT md5(jsonb_agg(to_jsonb(t) ORDER BY t.id)::text) AS hash FROM ${table} t`,
                [],
              )
            ).rows[0]?.hash,
          );
        return result;
      };
      const before = await hashes();
      const forwardSql = await readFile(
        join(MIGRATIONS_FOLDER, "0065_affiliate_first_purchase_authority.sql"),
        "utf8",
      );
      await withTransaction(legacy.client.pool, async (t) => {
        for (const statement of forwardSql.split("--> statement-breakpoint"))
          if (statement.trim()) await t.query(statement, []);
      });
      expect(await hashes()).toEqual(before);
      const evidence = await withTransaction(legacy.client.pool, (t) =>
        readFirstPurchaseEligibility(t, { buyerUserId: buyer, affiliateId: affiliate.affiliateId }),
      );
      expect(evidence.status).toBe("CONSUMED");
      expect(new Set(evidence.evidence.map((e) => e.payment_id)).size).toBe(2);
      expect(
        await withTransaction(legacy.client.pool, (t) =>
          rollingCommercialPolicyBlock(t, historicalFirst.obligationId, at.toISOString()),
        ),
      ).toBe("HISTORICAL_FIRST_PURCHASE_RECONCILIATION_REQUIRED");
      await expect(insert(await issue())).rejects.toThrow(
        "FIRST_PURCHASE_RELATIONSHIP_POLICY_REQUIRED",
      );
    } finally {
      if (oldDb) {
        await oldDb.close();
        await oldDb.destroy();
      }
      await rm(folder, { recursive: true, force: true });
    }
  }, 60_000);
  it.each(["FD2", "FD3"] as const)(
    "%s existing provisional receipt is durably held and release stays blocked",
    async (rule) => {
      const buyer = await seedUser(db, at);
      const old = await seedRollingObligation(db, {
        userId: buyer,
        at,
        weeks: rule === "FD3" ? 2 : 1,
        category: rule === "FD3" ? "FIRST_PURCHASE_MULTIWEEK" : "REACTIVATION",
      });
      // A pre-correction invoice fixture, confined to this disposable database. Never rewrite a real invoice.
      await db.client.query("ALTER TABLE billing_obligations DISABLE TRIGGER USER", []);
      await db.client.query("ALTER TABLE weekly_subscriptions DISABLE TRIGGER USER", []);
      await db.client.query("ALTER TABLE payments DISABLE TRIGGER USER", []);
      try {
        await db.client.query(
          "UPDATE billing_obligations SET purpose=$2,invoice_issued_at=$3,invoice_valid_until=$3::timestamptz+interval '1 hour' WHERE id=$1",
          [old.obligationId, rule === "FD3" ? "FUNDED_ACTIVATION" : "SUBSCRIPTION_RENEWAL", at],
        );
        if (rule === "FD2")
          await db.client.query(
            "UPDATE weekly_subscriptions SET paid_through=$2::timestamptz-interval '1 day',activated_at=$2::timestamptz-interval '2 days' WHERE id=$1",
            [old.subscriptionId, at],
          );
        if (rule === "FD3")
          await db.client.query("UPDATE payments SET purpose='FUNDED_ACTIVATION' WHERE id=$1", [
            old.paymentId,
          ]);
      } finally {
        await db.client.query("ALTER TABLE billing_obligations ENABLE TRIGGER USER", []);
        await db.client.query("ALTER TABLE weekly_subscriptions ENABLE TRIGGER USER", []);
        await db.client.query("ALTER TABLE payments ENABLE TRIGGER USER", []);
      }
      const reason =
        rule === "FD2"
          ? "FUNDED_REACTIVATION_POLICY_REQUIRED"
          : "UNATTRIBUTED_MULTIWEEK_POLICY_REQUIRED";
      const unused = new Proxy(
        {},
        {
          get() {
            throw new Error("GRANT_DEPENDENCY_MUST_NOT_BE_CALLED");
          },
        },
      ) as RollingFulfillmentDeps;
      const context = {
        mode: "PAYMENT",
        paymentId: old.paymentId,
        verifiedAt: at,
        invoice: {},
      } as Extract<RollingFulfillmentContext, { mode: "PAYMENT" }>;
      expect(await tx((t) => fulfillRollingCore(t, unused, context))).toEqual({
        outcome: "HELD",
        reason,
      });
      expect(await tx((t) => fulfillRollingCore(t, unused, context))).toEqual({
        outcome: "HELD",
        reason,
      });
      const held = (
        await db.client.query<{ state: string; status: string }>(
          "SELECT o.state,p.status FROM billing_obligations o JOIN payments p ON p.billing_obligation_id=o.id WHERE o.id=$1",
          [old.obligationId],
        )
      ).rows[0];
      expect(held).toEqual({ state: "REVIEW", status: "MANUAL_REVIEW" });
      expect(
        (
          await db.client.query("SELECT 1 FROM billing_periods WHERE obligation_id=$1", [
            old.obligationId,
          ])
        ).rows,
      ).toHaveLength(0);
      expect(
        (
          await db.client.query(
            "SELECT 1 FROM affiliate_commission_events WHERE obligation_id=$1",
            [old.obligationId],
          )
        ).rows,
      ).toHaveLength(0);
      expect(
        (
          await db.client.query<{ ledger_scope: string }>(
            "SELECT e.ledger_scope FROM ledger_entries e JOIN ledger_transactions t ON t.id=e.ledger_transaction_id WHERE t.source_id=$1 ORDER BY e.ledger_scope",
            [old.paymentId],
          )
        ).rows.map((r) => r.ledger_scope),
      ).toEqual(["PROVIDER_CLEARING", "SUBSCRIPTION_RECEIVED_UNALLOCATED"]);
      const release = await tx((t) =>
        decideRollingFulfillment(t, unused, { ...context, mode: "RELEASE" }),
      );
      expect(release).toMatchObject({ kind: "HELD", reason });
    },
  );
});
