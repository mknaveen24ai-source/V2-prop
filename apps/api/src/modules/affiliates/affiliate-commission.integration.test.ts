/**
 * V39, V40, V45 (and the serialization half of V46/RACE-7): commission capture and recognition on a
 * real PostgreSQL schema (design 4.3, 7.1). Recognition is upfront at settlement on the net basis.
 */
import { withTransaction } from "@propfirm/database";
import {
  setDatabaseRiskClock,
  withLegacyHistoryFixture,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { moneyFromString, moneyToString } from "@propfirm/shared/pricing";
import { AffiliateAttributionService } from "./affiliate-attribution-service.js";
import { AffiliateDiscountService } from "./affiliate-discount-service.js";
import { AffiliateCategoryPolicyService } from "./affiliate-category-policy-service.js";
import {
  AffiliateCommissionService,
  type CaptureAtIssuanceResult,
} from "./affiliate-commission-service.js";
import { AffiliateOverrideService } from "./affiliate-override-service.js";
import type { CommissionCategory } from "./affiliate-policy.js";
import {
  openFactoryDatabase,
  seedAdmin,
  seedAffiliate,
  seedRollingObligation,
  seedUser,
  type SeededAdmin,
  type SeededAffiliate,
} from "./affiliate-test-fixtures.js";

const T0 = new Date("2026-11-03T12:00:00.000Z");

interface Scenario {
  readonly affiliate: SeededAffiliate;
  readonly buyer: string;
  readonly periodId: string;
}

describe("affiliate commission (V39, V40, V45)", () => {
  let db: IsolatedTestDatabase;
  let admin: SeededAdmin;
  let codeSerial = 0;
  const attribution = new AffiliateAttributionService();
  const commission = new AffiliateCommissionService();

  const tx = <T>(operation: Parameters<typeof withTransaction<T>>[1]) =>
    withTransaction(db.client.pool, operation);

  async function scenario(): Promise<Scenario> {
    codeSerial += 1;
    const affiliate = await seedAffiliate(db, T0, `COMM${codeSerial}X`);
    const buyer = await seedUser(db, T0);
    const recorded = await tx((t) =>
      attribution.recordCode(t, { buyerUserId: buyer, code: affiliate.code, source: "CHECKOUT" }),
    );
    return { affiliate, buyer, periodId: recorded.period.id };
  }

  async function issue(
    s: Scenario,
    input: {
      weeks: number;
      category: CommissionCategory;
      /** Net amount without a discount: the unit price is net / weeks (must divide exactly). */
      net?: string;
      captured?: Partial<CaptureAtIssuanceResult>;
      discount?: { versionId: string; amount: string };
    },
  ) {
    return seedRollingObligation(db, {
      userId: s.buyer,
      at: T0,
      weeks: input.weeks,
      category: input.category,
      ...(input.net === undefined
        ? {}
        : { unitPrice: moneyToString(moneyFromString(input.net).dividedBy(input.weeks)) }),
      attribution: { periodId: s.periodId, codeId: s.affiliate.codeId },
      override:
        input.captured?.overrideVersionId === undefined || input.captured.overrideVersionId === null
          ? null
          : {
              versionId: input.captured.overrideVersionId,
              rate: input.captured.overrideRate as string,
            },
      categoryPolicyVersionId: input.captured?.categoryPolicyVersionId ?? null,
      discount:
        input.discount === undefined
          ? null
          : {
              versionId: input.discount.versionId,
              source: "AFFILIATE_GLOBAL",
              amount: input.discount.amount,
            },
    });
  }

  async function settle(_s: Scenario, seeded: { obligationId: string; paymentId: string }) {
    return tx((t) =>
      commission.recognizeInTransaction(t, {
        payment: { id: seeded.paymentId },
        obligation: { id: seeded.obligationId },
        now: T0,
        ledgerReceiptId: null,
      }),
    );
  }

  async function progress(affiliateId: string) {
    const row = await db.client.query<{
      lifetime_renewals: string;
      achieved_tier: number;
      commission_recognized: string;
    }>(
      "SELECT lifetime_renewals::text, achieved_tier, commission_recognized::text FROM affiliate_renewal_progress WHERE affiliate_id=$1",
      [affiliateId],
    );
    return row.rows[0];
  }

  async function events(paymentId: string) {
    return (
      await db.client.query<{
        allocation_key: string;
        category: string;
        counted_weeks: number;
        count_before: string;
        count_after: string;
        tier_before: number;
        tier_after: number;
        default_rate: string;
        override_rate: string | null;
        effective_rate: string;
        basis: string;
        commission_amount: string;
        ledger_transaction_id: string | null;
      }>(
        `SELECT allocation_key, category, counted_weeks, count_before::text, count_after::text, tier_before, tier_after,
                default_rate::text, override_rate::text, effective_rate::text, basis::text, commission_amount::text, ledger_transaction_id
           FROM affiliate_commission_events WHERE payment_id=$1 ORDER BY allocation_key`,
        [paymentId],
      )
    ).rows;
  }

  async function activateGlobalFixed(value: string) {
    const service = new AffiliateDiscountService(db.client);
    const versions = await service.list("GLOBAL", null);
    const active = versions.find((version) => version.status === "ACTIVE");
    const draft = await service.createDraft(
      { adminId: admin.adminId },
      {
        scope: "GLOBAL",
        affiliateCodeId: null,
        fields: {
          discountType: "FIXED",
          value,
          capKind: "NONE",
          validFrom: new Date("2026-01-01T00:00:00Z"),
          eligiblePlans: ["ONE_STEP"],
          eligibleSizes: ["10000"],
          eligiblePurposes: ["PURCHASE", "RENEWAL", "REACTIVATION"],
        },
        reason: "commission test discount",
        expectedLatestVersion: versions[0]?.versionNumber ?? 0,
      },
    );
    return service.activate(
      { adminId: admin.adminId, auditEventId: await admin.audit("discount.activate") },
      draft.id,
      { expectedActiveVersion: active?.versionNumber ?? null },
    );
  }

  async function activatePolicy(
    values: Parameters<AffiliateCategoryPolicyService["createDraft"]>[1]["values"],
  ) {
    const service = new AffiliateCategoryPolicyService(db.client);
    const active = await service.active();
    const history = await service.history();
    const draft = await service.createDraft(
      { adminId: admin.adminId },
      { values, reason: "test policy", expectedLatestVersion: history[0]?.versionNumber ?? 0 },
    );
    return service.activate(
      { adminId: admin.adminId, auditEventId: await admin.audit("policy.activate") },
      draft.id,
      { expectedActiveVersion: active?.versionNumber ?? null },
    );
  }

  beforeAll(async () => {
    db = await openFactoryDatabase();
    await setDatabaseRiskClock(db, T0);
    admin = await seedAdmin(db, T0);
  }, 60_000);
  afterAll(async () => {
    await db.close();
    await db.destroy();
  });

  it("V39: 49 + 4 weeks earns 5% on the whole basis, count 53, Silver; the next renewal earns 10%", async () => {
    const s = await scenario();
    const first = await issue(s, { weeks: 49, category: "ORDINARY_RENEWAL", net: "98.00000000" });
    const r1 = await settle(s, first);
    expect(r1).toMatchObject({ commissionTotal: "4.90000000", replayed: false });
    expect((await progress(s.affiliate.affiliateId))?.lifetime_renewals).toBe("49");

    const four = await issue(s, { weeks: 4, category: "ORDINARY_RENEWAL", net: "200.00000000" });
    const r2 = await settle(s, four);
    expect(r2).toMatchObject({ commissionTotal: "10.00000000" });
    const [event] = await events(four.paymentId);
    expect(event).toMatchObject({
      category: "ORDINARY_RENEWAL",
      counted_weeks: 4,
      count_before: "49",
      count_after: "53",
      tier_before: 0,
      tier_after: 1,
      default_rate: "5.00000000",
      effective_rate: "5.00000000",
      basis: "200.00000000",
    });
    expect(await progress(s.affiliate.affiliateId)).toMatchObject({
      lifetime_renewals: "53",
      achieved_tier: 1,
      commission_recognized: "14.90000000",
    });

    const next = await issue(s, { weeks: 1, category: "ORDINARY_RENEWAL", net: "100.00000000" });
    await settle(s, next);
    const [nextEvent] = await events(next.paymentId);
    expect(nextEvent).toMatchObject({
      tier_before: 1,
      effective_rate: "10.00000000",
      commission_amount: "10.00000000",
    });
  });

  it("V45: the commission is round half up (x.xxxxxxxx5) of the net basis, discount deducted once", async () => {
    const s = await scenario();
    const setter = new AffiliateOverrideService(db.client);
    await setter.set(
      { adminId: admin.adminId, auditEventId: await admin.audit("override.set") },
      {
        affiliateCodeId: s.affiliate.codeId,
        ratePct: "12.5",
        reason: "half up case",
        expectedVersion: 0,
      },
    );
    const captured = await tx((t) =>
      commission.captureAtIssuance(t, {
        attribution: {
          id: s.periodId,
          affiliateId: s.affiliate.affiliateId,
          affiliateCodeId: s.affiliate.codeId,
        },
        scope: "EVALUATION",
        category: "ORDINARY_RENEWAL",
        weeks: 1,
        now: T0,
      }),
    );
    expect(captured).toMatchObject({ overrideState: "APPLIED", overrideRate: "12.50000000" });
    // 0.00000004 x 12.5% = 0.000000005 -> 0.00000001 half up (not 0).
    const nearlyFree = await activateGlobalFixed("14.98999996");
    const tiny = await issue(s, {
      weeks: 1,
      category: "ORDINARY_RENEWAL",
      captured,
      discount: { versionId: nearlyFree.id, amount: "14.98999996" },
    });
    const result = await settle(s, tiny);
    expect(result).toMatchObject({ commissionTotal: "0.00000001" });
    expect((await events(tiny.paymentId))[0]).toMatchObject({
      override_rate: "12.50000000",
      effective_rate: "12.50000000",
      commission_amount: "0.00000001",
    });

    // A 3-week invoice with a 4.97 discount: gross 44.97, net 40.00; commission is on the 40.00 once.
    const s2 = await scenario();
    const fixed = await activateGlobalFixed("4.97000000");
    const discounted = await issue(s2, {
      weeks: 3,
      category: "ORDINARY_RENEWAL",
      discount: { versionId: fixed.id, amount: "4.97000000" },
    });
    const row = await db.client.query<{
      base_amount: string;
      discount_amount: string;
      commission_basis: string;
    }>(
      "SELECT base_amount::text, discount_amount::text, commission_basis::text FROM billing_obligations WHERE id=$1",
      [discounted.obligationId],
    );
    expect(row.rows[0]).toEqual({
      base_amount: "44.97000000",
      discount_amount: "4.97000000",
      commission_basis: "40.00000000",
    });
    await settle(s2, discounted);
    expect((await events(discounted.paymentId))[0]).toMatchObject({
      basis: "40.00000000",
      commission_amount: "2.00000000",
    });
  });

  it("V40: first purchase 40% and reactivation 10% at every tier, counting nothing for the first purchase", async () => {
    await activatePolicy({ reactivationCountsTowardRenewals: false });
    const policyId = (await new AffiliateCategoryPolicyService(db.client).active())?.id ?? null;
    for (const start of [0, 50, 5000]) {
      const s = await scenario();
      if (start > 0)
        await settle(
          s,
          await issue(s, {
            weeks: start,
            category: "ORDINARY_RENEWAL",
            net: moneyToString(moneyFromString(String(start))),
          }),
        );
      const before = await progress(s.affiliate.affiliateId);
      const first = await issue(s, { weeks: 1, category: "FIRST_PURCHASE", net: "100.00000000" });
      await settle(s, first);
      const [fp] = await events(first.paymentId);
      expect(fp).toMatchObject({
        category: "FIRST_PURCHASE",
        effective_rate: "40.00000000",
        override_rate: null,
        counted_weeks: 0,
        commission_amount: "40.00000000",
      });
      const reactivation = await issue(s, {
        weeks: 1,
        category: "REACTIVATION",
        net: "100.00000000",
        captured: { categoryPolicyVersionId: policyId },
      });
      await settle(s, reactivation);
      const [re] = await events(reactivation.paymentId);
      expect(re).toMatchObject({
        category: "REACTIVATION",
        effective_rate: "10.00000000",
        override_rate: null,
        counted_weeks: 0,
        commission_amount: "10.00000000",
      });
      const after = await progress(s.affiliate.affiliateId);
      expect(after?.lifetime_renewals).toBe(before?.lifetime_renewals ?? "0");
    }
  });

  it("V40: reactivation counts its weeks when the policy says so", async () => {
    await activatePolicy({ reactivationCountsTowardRenewals: true });
    const policyId = (await new AffiliateCategoryPolicyService(db.client).active())?.id ?? null;
    const s = await scenario();
    const reactivation = await issue(s, {
      weeks: 2,
      category: "REACTIVATION",
      net: "100.00000000",
      captured: { categoryPolicyVersionId: policyId },
    });
    await settle(s, reactivation);
    expect((await events(reactivation.paymentId))[0]).toMatchObject({
      counted_weeks: 2,
      count_after: "2",
    });
    expect((await progress(s.affiliate.affiliateId))?.lifetime_renewals).toBe("2");
  });

  it("V40: a captured override can change neither protected rate (service and CHECK)", async () => {
    const s = await scenario();
    const setter = new AffiliateOverrideService(db.client);
    const override = await setter.set(
      { adminId: admin.adminId, auditEventId: await admin.audit("override.set") },
      {
        affiliateCodeId: s.affiliate.codeId,
        ratePct: "50",
        reason: "must not touch protected",
        expectedVersion: 0,
      },
    );
    const first = await issue(s, {
      weeks: 1,
      category: "FIRST_PURCHASE",
      net: "100.00000000",
      captured: {
        overrideState: "APPLIED",
        overrideVersionId: override.id,
        overrideRate: "50.00000000",
      },
    });
    await settle(s, first);
    expect((await events(first.paymentId))[0]).toMatchObject({
      effective_rate: "40.00000000",
      override_rate: null,
      commission_amount: "40.00000000",
    });
    // The CHECK is the backstop: an event of a protected category cannot carry an override.
    const other = await issue(s, { weeks: 1, category: "FIRST_PURCHASE", net: "100.00000000" });
    await expect(
      db.client.query(
        `INSERT INTO affiliate_commission_events
           (id,payment_id,obligation_id,allocation_key,event_kind,affiliate_id,affiliate_code_id,attribution_period_id,category,
            allocated_weeks,counted_weeks,count_before,count_after,tier_before,tier_after,default_rate,override_rate,effective_rate,
            basis,commission_amount,policy_version,override_version_id,ledger_transaction_id,recognized_at,available_at,created_at)
         VALUES (gen_random_uuid(),$1,$2,'MAIN','RECOGNITION',$3,$4,$5,'FIRST_PURCHASE',1,0,0,0,0,0,5,50,50,100,50,1,$6,NULL,$7,$7,$7)`,
        [
          other.paymentId,
          other.obligationId,
          s.affiliate.affiliateId,
          s.affiliate.codeId,
          s.periodId,
          override.id,
          T0,
        ],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("V40: gates G2, G3 and G4 refuse attributed invoices while the category policy is unset", async () => {
    // Fresh database policy state for this case: no ACTIVE policy yet in a new factory database.
    const isolated = await openFactoryDatabase();
    try {
      await setDatabaseRiskClock(isolated, T0);
      const twin = await seedAffiliate(isolated, T0, "GATE1X");
      const buyer = await seedUser(isolated, T0);
      const period = await withTransaction(isolated.client.pool, (t) =>
        attribution.recordCode(t, { buyerUserId: buyer, code: twin.code, source: "CHECKOUT" }),
      );
      const gate = (
        category: CommissionCategory,
        weeks: number,
        scope: "EVALUATION" | "FUNDED" = "EVALUATION",
        withAttribution = true,
      ) =>
        withTransaction(isolated.client.pool, (t) =>
          commission.captureAtIssuance(t, {
            attribution: withAttribution
              ? {
                  id: period.period.id,
                  affiliateId: twin.affiliateId,
                  affiliateCodeId: twin.codeId,
                }
              : null,
            scope,
            category,
            weeks,
            now: T0,
          }),
        );
      await expect(gate("FIRST_PURCHASE_MULTIWEEK", 2)).rejects.toMatchObject({
        code: "CATEGORY_POLICY_REQUIRED",
      });
      await expect(gate("REACTIVATION", 1, "FUNDED")).rejects.toMatchObject({
        code: "CATEGORY_POLICY_REQUIRED",
      });
      await expect(gate("FIRST_PURCHASE", 1, "FUNDED")).rejects.toMatchObject({
        code: "CATEGORY_POLICY_REQUIRED",
      });
      // FD-3: unattributed multiweek first purchases stay blocked.
      await expect(gate("FIRST_PURCHASE_MULTIWEEK", 2, "EVALUATION", false)).rejects.toMatchObject({
        code: "CATEGORY_POLICY_REQUIRED",
      });
      await expect(gate("FIRST_PURCHASE", 1)).resolves.toMatchObject({
        overrideState: "NONE",
        categoryPolicyVersionId: null,
      });
      await expect(gate("ORDINARY_RENEWAL", 1)).resolves.toMatchObject({ overrideState: "NONE" });

      // A partially configured ACTIVE policy opens only what it configures.
      const policies = new AffiliateCategoryPolicyService(isolated.client);
      const adminTwin = await seedAdmin(isolated, T0);
      const draft = await policies.createDraft(
        { adminId: adminTwin.adminId },
        {
          values: {
            multiweekFirstPurchaseAllocation: {
              "2": [
                { category: "FIRST_PURCHASE", weeks: 1 },
                { category: "ORDINARY_RENEWAL", weeks: 1 },
              ],
            },
            reactivationCountsTowardRenewals: false,
          },
          reason: "partial policy",
          expectedLatestVersion: 0,
        },
      );
      const active = await policies.activate(
        { adminId: adminTwin.adminId, auditEventId: await adminTwin.audit("policy.activate") },
        draft.id,
        { expectedActiveVersion: null },
      );
      await expect(gate("FIRST_PURCHASE_MULTIWEEK", 2)).resolves.toMatchObject({
        categoryPolicyVersionId: active.id,
      });
      await expect(gate("FIRST_PURCHASE_MULTIWEEK", 3)).rejects.toMatchObject({
        code: "CATEGORY_POLICY_REQUIRED",
      });
      await expect(gate("REACTIVATION", 1, "FUNDED")).resolves.toMatchObject({
        categoryPolicyVersionId: active.id,
      });
      await expect(gate("FIRST_PURCHASE", 1, "FUNDED")).rejects.toMatchObject({
        code: "CATEGORY_POLICY_REQUIRED",
      });
    } finally {
      await isolated.close();
      await isolated.destroy();
    }
  }, 30_000);

  it("D18 multiweek first purchase is split by the active allocation, each part from the previous count", async () => {
    const policy = await activatePolicy({
      multiweekFirstPurchaseAllocation: {
        "2": [
          { category: "FIRST_PURCHASE", weeks: 1 },
          { category: "ORDINARY_RENEWAL", weeks: 1 },
        ],
      },
      reactivationCountsTowardRenewals: false,
    });
    const s = await scenario();
    const multi = await issue(s, {
      weeks: 2,
      category: "FIRST_PURCHASE_MULTIWEEK",
      net: "29.98000000",
      captured: { categoryPolicyVersionId: policy.id },
    });
    const result = await settle(s, multi);
    expect(result).toMatchObject({ commissionTotal: "6.74550000" });
    const rows = await events(multi.paymentId);
    expect(rows.map((row) => row.allocation_key)).toEqual(["P1", "P2"]);
    expect(rows[0]).toMatchObject({
      category: "FIRST_PURCHASE",
      basis: "14.99000000",
      commission_amount: "5.99600000",
      counted_weeks: 0,
      count_after: "0",
    });
    expect(rows[1]).toMatchObject({
      category: "ORDINARY_RENEWAL",
      basis: "14.99000000",
      commission_amount: "0.74950000",
      counted_weeks: 1,
      count_before: "0",
      count_after: "1",
    });
    expect((await progress(s.affiliate.affiliateId))?.lifetime_renewals).toBe("1");
  });

  it("replay and rollback leave exactly one count and one liability; a zero commission posts no journal", async () => {
    const s = await scenario();
    const seeded = await issue(s, { weeks: 2, category: "ORDINARY_RENEWAL", net: "50.00000000" });
    const first = await settle(s, seeded);
    const replay = await settle(s, seeded);
    expect(first).toMatchObject({ replayed: false, commissionTotal: "2.50000000" });
    expect(replay).toMatchObject({ replayed: true, commissionTotal: "2.50000000" });
    expect(await events(seeded.paymentId)).toHaveLength(1);
    expect(await progress(s.affiliate.affiliateId)).toMatchObject({
      lifetime_renewals: "2",
      commission_recognized: "2.50000000",
    });
    const journal = await db.client.query<{
      n: string;
      scope: string;
      direction: string;
      amount: string;
      user_id: string;
    }>(
      `SELECT count(*) OVER ()::text AS n, e.ledger_scope AS scope, e.direction, e.amount::text, e.user_id
         FROM ledger_entries e JOIN ledger_transactions l ON l.id=e.ledger_transaction_id
        WHERE l.idempotency_key=$1 ORDER BY e.ledger_scope`,
      [`affiliate-commission:${seeded.paymentId}`],
    );
    expect(journal.rows).toEqual([
      {
        n: "2",
        scope: "AFFILIATE_COMMISSION_EXPENSE",
        direction: "DEBIT",
        amount: "2.50000000",
        user_id: s.affiliate.userId,
      },
      {
        n: "2",
        scope: "AFFILIATE_PAYABLE",
        direction: "CREDIT",
        amount: "2.50000000",
        user_id: s.affiliate.userId,
      },
    ]);

    // Rollback: a failure after recognition leaves no event, journal or count.
    const other = await issue(s, { weeks: 1, category: "ORDINARY_RENEWAL", net: "10.00000000" });
    await expect(
      tx(async (t) => {
        await commission.recognizeInTransaction(t, {
          payment: { id: other.paymentId },
          obligation: { id: other.obligationId },
          now: T0,
          ledgerReceiptId: null,
        });
        throw new Error("ROLLBACK_PROBE");
      }),
    ).rejects.toThrow("ROLLBACK_PROBE");
    expect(await events(other.paymentId)).toHaveLength(0);
    expect(await progress(s.affiliate.affiliateId)).toMatchObject({
      lifetime_renewals: "2",
      commission_recognized: "2.50000000",
    });
    await settle(s, other);
    expect(await progress(s.affiliate.affiliateId)).toMatchObject({
      lifetime_renewals: "3",
      commission_recognized: "3.00000000",
    });

    // A captured 0% override: the event exists, counts the week, and posts nothing.
    const zero = await scenario();
    const setter = new AffiliateOverrideService(db.client);
    const version = await setter.set(
      { adminId: admin.adminId, auditEventId: await admin.audit("override.zero") },
      {
        affiliateCodeId: zero.affiliate.codeId,
        ratePct: "0",
        reason: "zero percent",
        expectedVersion: 0,
      },
    );
    const free = await issue(zero, {
      weeks: 1,
      category: "ORDINARY_RENEWAL",
      net: "20.00000000",
      captured: {
        overrideState: "APPLIED",
        overrideVersionId: version.id,
        overrideRate: "0.00000000",
      },
    });
    expect(await settle(zero, free)).toMatchObject({
      commissionTotal: "0.00000000",
      replayed: false,
    });
    expect((await events(free.paymentId))[0]).toMatchObject({
      commission_amount: "0.00000000",
      ledger_transaction_id: null,
      counted_weeks: 1,
    });
    const none = await db.client.query(
      "SELECT 1 FROM ledger_transactions WHERE idempotency_key=$1",
      [`affiliate-commission:${free.paymentId}`],
    );
    expect(none.rowCount).toBe(0);
  });

  it("refuses an unknown obligation and skips an unattributed one", async () => {
    const s = await scenario();
    await expect(
      tx((t) =>
        commission.recognizeInTransaction(t, {
          payment: { id: "00000000-0000-4000-8000-000000000001" },
          obligation: { id: "00000000-0000-4000-8000-000000000002" },
          now: T0,
          ledgerReceiptId: null,
        }),
      ),
    ).rejects.toMatchObject({ code: "COMMISSION_OBLIGATION_NOT_FOUND" });
    const buyer = await seedUser(db, T0);
    const unattributed = await seedRollingObligation(db, {
      userId: buyer,
      at: T0,
      weeks: 1,
      category: "ORDINARY_RENEWAL",
    });
    expect(await settle(s, unattributed)).toEqual({ skipped: "NO_ATTRIBUTION" });
    expect(await events(unattributed.paymentId)).toHaveLength(0);
  });

  it("one recognition owner per payment: the legacy table and the rolling table exclude each other", async () => {
    const s = await scenario();
    const rolling = await issue(s, { weeks: 1, category: "ORDINARY_RENEWAL", net: "10.00000000" });
    // 0068 seals the legacy table; the single-owner guard is exercised through the test-only seam.
    await withLegacyHistoryFixture(db, (t) =>
      t.query(
        `INSERT INTO weekly_affiliate_commissions(id,payment_id,obligation_id,affiliate_id,affiliate_code_id,rate,basis,amount,created_at)
         VALUES (gen_random_uuid(),$1,$2,$3,$4,10,10,1,$5)`,
        [rolling.paymentId, rolling.obligationId, s.affiliate.affiliateId, s.affiliate.codeId, T0],
      ),
    );
    await expect(settle(s, rolling)).rejects.toThrow(/COMMISSION_SINGLE_OWNER/);

    const second = await issue(s, { weeks: 1, category: "ORDINARY_RENEWAL", net: "10.00000000" });
    await settle(s, second);
    await expect(
      withLegacyHistoryFixture(db, (t) =>
        t.query(
          `INSERT INTO weekly_affiliate_commissions(id,payment_id,obligation_id,affiliate_id,affiliate_code_id,rate,basis,amount,created_at)
           VALUES (gen_random_uuid(),$1,$2,$3,$4,10,10,1,$5)`,
          [second.paymentId, second.obligationId, s.affiliate.affiliateId, s.affiliate.codeId, T0],
        ),
      ),
    ).rejects.toThrow(/COMMISSION_SINGLE_OWNER/);
  });

  it("RACE-7: two settlements crossing a threshold serialize on the progress row (lock wait proven)", async () => {
    const s = await scenario();
    await settle(
      s,
      await issue(s, { weeks: 49, category: "ORDINARY_RENEWAL", net: "98.00000000" }),
    );
    const a = await issue(s, { weeks: 1, category: "ORDINARY_RENEWAL", net: "100.00000000" });
    const b = await issue(s, { weeks: 1, category: "ORDINARY_RENEWAL", net: "100.00000000" });

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let firstRecognized!: () => void;
    const recognized = new Promise<void>((resolve) => {
      firstRecognized = resolve;
    });
    const first = tx(async (t) => {
      await commission.recognizeInTransaction(t, {
        payment: { id: a.paymentId },
        obligation: { id: a.obligationId },
        now: T0,
        ledgerReceiptId: null,
      });
      firstRecognized();
      await gate;
    });
    await recognized;
    let secondPid = 0;
    const second = tx(async (t) => {
      secondPid = Number(
        (await t.query<{ pid: number }>("SELECT pg_backend_pid() AS pid", [])).rows[0]?.pid,
      );
      await commission.recognizeInTransaction(t, {
        payment: { id: b.paymentId },
        obligation: { id: b.obligationId },
        now: T0,
        ledgerReceiptId: null,
      });
    });
    const deadline = Date.now() + 5000;
    let waiting = false;
    while (!waiting && Date.now() < deadline) {
      if (secondPid !== 0) {
        const probe = await db.client.query(
          "SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND wait_event_type='Lock' AND state='active'",
          [secondPid],
        );
        waiting = probe.rowCount === 1;
      }
      if (!waiting) await new Promise((resolve) => setImmediate(resolve));
    }
    expect(waiting).toBe(true);
    release();
    await Promise.all([first, second]);
    const [ea] = await events(a.paymentId);
    const [eb] = await events(b.paymentId);
    // The first settles at count 49 / 5%; the second then starts from 50 / Bronze 10%.
    expect(ea).toMatchObject({ count_before: "49", tier_before: 0, effective_rate: "5.00000000" });
    expect(eb).toMatchObject({
      count_before: "50",
      tier_before: 1,
      effective_rate: "10.00000000",
      count_after: "51",
    });
    expect((await progress(s.affiliate.affiliateId))?.lifetime_renewals).toBe("51");
  });
});
