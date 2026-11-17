/**
 * Phase 8 (V34/V50 read side): rolling billing and affiliate own reads on a real PostgreSQL schema.
 * The reads are contract-parsed by the producer; these tests pin the values, the absence of calendar
 * keys, exact money strings, owner scoping and that a read never writes.
 */
import { randomUUID } from "node:crypto";
import { adminRollingBillingReadSchema } from "@propfirm/contracts/rolling-billing";
import { withTransaction } from "@propfirm/database";
import { setDatabaseRiskClock, type IsolatedTestDatabase } from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AffiliateAttributionService } from "../affiliates/affiliate-attribution-service.js";
import { AffiliateCommissionService } from "../affiliates/affiliate-commission-service.js";
import { AffiliateWithdrawalService } from "../affiliates/affiliate-withdrawal-service.js";
import {
  openFactoryDatabase,
  seedAffiliate,
  seedRollingObligation,
  seedUser,
} from "../affiliates/affiliate-test-fixtures.js";
import { seedRollingPayoutFixture } from "../payouts/infrastructure/payout-rolling-test-fixtures.js";
import { BillingReadService } from "./billing-read-service.js";
import type { LegacyBillingReadPort } from "./legacy-billing-reads.js";

const CALENDAR_KEYS = [
  "renewalAnchor",
  "nextRenewalDeadline",
  "nextPaymentWindow",
  "fundedUnlockFee",
  "weeklyFee",
  "paymentWindowOpen",
  "nextEligibleWeek",
];

function keysDeep(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((item) => keysDeep(item, out));
  else if (value !== null && typeof value === "object")
    for (const [key, item] of Object.entries(value)) {
      out.add(key);
      keysDeep(item, out);
    }
  return out;
}

describe("rolling billing and affiliate own reads (PostgreSQL)", () => {
  let db: IsolatedTestDatabase;
  let reads: BillingReadService;
  let fixture: Awaited<ReturnType<typeof seedRollingPayoutFixture>>;

  beforeAll(async () => {
    db = await openFactoryDatabase();
    // Rolling rows never touch the legacy history reader: a throwing double proves it.
    const legacyOnly: LegacyBillingReadPort = {
      eligibility: () => {
        throw new Error("legacy history reader must not be used for a rolling row");
      },
    };
    reads = new BillingReadService(db.client, legacyOnly);
  }, 60_000);
  beforeEach(async () => {
    fixture = await seedRollingPayoutFixture(db);
  }, 30_000);
  afterAll(async () => {
    if (db) {
      await db.close();
      await db.destroy();
    }
  });

  async function writes() {
    return (
      await db.client.query(
        `SELECT (SELECT count(*)::text FROM weekly_subscriptions) AS subs,
                (SELECT string_agg(version::text,',' ORDER BY id) FROM weekly_subscriptions) AS sub_versions,
                (SELECT count(*)::text FROM billing_obligations) AS obligations,
                (SELECT count(*)::text FROM billing_periods) AS grants,
                (SELECT count(*)::text FROM outbox_messages) AS outbox,
                (SELECT count(*)::text FROM account_lifecycle_holds) AS holds,
                (SELECT count(*)::text FROM affiliate_commission_events) AS events`,
        [],
      )
    ).rows[0];
  }

  it("NP-FIX M2 exposes a stored checkout link only when https on the provider's own host", async () => {
    const linkOf = async (provider: string, link: string | null) => {
      await db.client.query(
        `UPDATE payments SET provider=$2, provider_metadata=COALESCE(provider_metadata,'{}'::jsonb) || $3::jsonb
          WHERE billing_obligation_id IN (
            SELECT o.id FROM billing_obligations o JOIN weekly_subscriptions s ON s.id=o.subscription_id WHERE s.user_id=$1)`,
        [fixture.userId, provider, JSON.stringify(link === null ? {} : { checkoutLink: link })],
      );
      const dashboard = await reads.dashboard(fixture.userId);
      return dashboard.rolling.obligations[0]!.payment!.checkoutLink;
    };
    const good = "https://nowpayments.io/payment/?iid=1";
    expect(await linkOf("NOWPAYMENTS", good)).toBe(good);
    expect(await linkOf("NOWPAYMENTS", "https://sandbox.nowpayments.io/payment/?iid=1")).toBe(
      "https://sandbox.nowpayments.io/payment/?iid=1",
    );
    for (const bad of [
      "https://evil.example/payment/?iid=1",
      "https://nowpayments.io.evil.example/x",
      "http://nowpayments.io/payment/?iid=1",
      "javascript:alert(1)",
    ]) {
      expect(await linkOf("NOWPAYMENTS", bad)).toBeNull();
    }
  });

  it("serves the rolling subscription, invoice, payment and committed grant with no calendar key and no write", async () => {
    const before = await writes();
    const dashboard = await reads.dashboard(fixture.userId);
    expect(await writes()).toEqual(before);
    expect(dashboard.historical).toEqual({ legacySubscriptions: [], legacyPayments: [] });
    expect(dashboard.rolling.subscriptions).toHaveLength(1);
    const [subscription] = dashboard.rolling.subscriptions;
    expect(subscription).toMatchObject({
      model: "ROLLING",
      scope: "FUNDED",
      plan: "ONE_STEP",
      accountSize: "10000.00000000",
      unitPrice: "9.00000000",
      priceVersion: "1",
      coverage: "ACTIVE",
      lifecycleState: "OPEN",
      canRenew: false,
      purchasableWeeks: [],
      target: {
        lifecycleId: fixture.lifecycleId,
        fundedAccountId: fixture.fundedAccountId,
        tradingAccountId: fixture.tradingAccountId,
      },
    });
    expect(subscription!.blockers).toContain("ACCOUNT_LIFECYCLE_UNAVAILABLE");
    const hours240 = (
      await db.client.query<{ ok: boolean }>(
        `SELECT $1::timestamptz = $2::timestamptz + interval '240 hours' AS ok`,
        [subscription!.unpaidTerminationAt, subscription!.paidThrough],
      )
    ).rows[0]!.ok;
    expect(hours240).toBe(true);
    expect(dashboard.rolling.obligations).toHaveLength(1);
    const [obligation] = dashboard.rolling.obligations;
    expect(obligation).toMatchObject({
      purpose: "FUNDED_ACTIVATION",
      state: "DUE",
      purchasedWeeks: 1,
      durationSeconds: "604800",
      unitPrice: "9.00000000",
      baseAmount: "9.00000000",
      discountAmount: "0.00000000",
      amount: "9.00000000",
      currency: "USD",
      payment: { status: "CONFIRMED" },
      coverageGrant: { kind: "INITIAL", purchasedWeeks: 1, durationSeconds: "604800" },
      estimatedEndAt: null,
    });
    // The committed end is the grant's end, and it is the subscription's paid-through instant.
    expect(obligation!.coverageGrant!.endsAt).toBe(subscription!.paidThrough);
    const keys = keysDeep(dashboard.rolling);
    for (const forbidden of CALENDAR_KEYS) expect(keys.has(forbidden)).toBe(false);
  });

  it("estimates the end of an unpaid-grant invoice separately from any committed end", async () => {
    const seeded = await seedRollingObligation(db, {
      userId: fixture.userId,
      at: new Date("2026-11-03T12:00:00.000Z"),
      weeks: 2,
      category: "ORDINARY_RENEWAL",
    });
    const dashboard = await reads.dashboard(fixture.userId);
    const unmapped = dashboard.rolling.subscriptions.find(
      (s) => s.subscriptionId === seeded.subscriptionId,
    );
    expect(unmapped).toMatchObject({
      coverage: "PENDING",
      lifecycleState: null,
      paidThrough: null,
      target: { lifecycleId: null, tradingAccountId: null },
    });
    expect(unmapped!.currentObligation).toMatchObject({
      obligationId: seeded.obligationId,
      purchasedWeeks: 2,
      durationSeconds: "1209600",
      amount: "18.00000000",
      coverageGrant: null,
    });
    expect(unmapped!.currentObligation!.estimatedEndAt).not.toBeNull();
  });

  it("scopes every read to the owner and never returns another trader's rows", async () => {
    const other = await seedUser(db, new Date("2026-11-03T12:00:00.000Z"));
    const dashboard = await reads.dashboard(other);
    expect(dashboard.rolling).toEqual({ subscriptions: [], obligations: [] });
    expect(dashboard.nextPage).toBeNull();
    expect(JSON.stringify(await reads.affiliate(other))).not.toContain(fixture.userId);
  });

  it("adds the rolling and historical discriminator to the Admin read without dropping operations data", async () => {
    const admin = await reads.admin();
    expect(
      adminRollingBillingReadSchema.safeParse({
        asOf: admin.asOf,
        rolling: admin.rolling,
        historical: admin.historical,
        page: admin.page,
        nextPage: admin.nextPage,
      }).success,
    ).toBe(true);
    expect(admin.rolling.subscriptions[0]).toMatchObject({
      userId: fixture.userId,
      model: "ROLLING",
    });
    expect(admin.subscriptions).toEqual([]);
    expect(admin.obligations).toEqual([]);
    expect(admin.workers).toBeInstanceOf(Array);
    expect(admin.financial).toHaveProperty("subscription_revenue");
  });

  describe("affiliate own read", () => {
    const T0 = new Date("2026-11-03T12:00:00.000Z");
    const attribution = new AffiliateAttributionService();
    const commission = new AffiliateCommissionService();

    async function affiliateWithCommission(unitPrice: string) {
      await setDatabaseRiskClock(db, T0);
      const affiliate = await seedAffiliate(db, T0, `READ${randomUUID().slice(0, 6)}`);
      const buyer = await seedUser(db, T0);
      const period = (
        await withTransaction(db.client.pool, (t) =>
          attribution.recordCode(t, {
            buyerUserId: buyer,
            code: affiliate.code,
            source: "CHECKOUT",
          }),
        )
      ).period;
      const seeded = await seedRollingObligation(db, {
        userId: buyer,
        at: T0,
        weeks: 1,
        unitPrice,
        category: "FIRST_PURCHASE",
        attribution: { periodId: period.id, codeId: affiliate.codeId },
      });
      await withTransaction(db.client.pool, (t) =>
        commission.recognizeInTransaction(t, {
          payment: { id: seeded.paymentId },
          obligation: { id: seeded.obligationId },
          now: T0,
          ledgerReceiptId: null,
        }),
      );
      return { affiliate, buyer };
    }

    it("returns exact tier, rates, net-basis events and the recognized/available/reserved/paid split", async () => {
      const { affiliate, buyer } = await affiliateWithCommission("300.00000000"); // 40% = 120
      const before = await writes();
      const read = await reads.affiliate(affiliate.userId);
      expect(await writes()).toEqual(before);
      expect(read).toMatchObject({
        currency: "USD",
        codes: [{ code: affiliate.code, status: "ACTIVE" }],
        tier: {
          achievedTier: 0,
          lifetimeRenewals: "0",
          nextThreshold: "50",
          currentOrdinaryRate: "5.00000000",
        },
        protectedRates: { firstPurchase: "40.00000000", reactivation: "10.00000000" },
        balance: {
          recognized: "120.00000000",
          available: "120.00000000",
          reserved: "0.00000000",
          paid: "0.00000000",
        },
        withdrawalMinimum: "100.00000000",
        withdrawals: [],
      });
      expect(read.commissions).toHaveLength(1);
      expect(read.commissions[0]).toMatchObject({
        category: "FIRST_PURCHASE",
        effectiveRate: "40.00000000",
        overrideRate: null,
        netBasis: "300.00000000",
        commissionAmount: "120.00000000",
      });
      const keys = keysDeep(read);
      for (const retired of ["subsequentRate", "unlockBasis", "firstPurchaseRate"])
        expect(keys.has(retired)).toBe(false);
      // The buyer sees the attribution period but none of the affiliate's money.
      const buyerRead = await reads.affiliate(buyer);
      expect(buyerRead.attribution).toMatchObject({ code: affiliate.code });
      expect(buyerRead.balance.recognized).toBe("0.00000000");
      expect(buyerRead.commissions).toEqual([]);
    });

    it("reserves a withdrawal without sending funds and keeps available exact", async () => {
      const { affiliate } = await affiliateWithCommission("1000.00000000"); // 400
      const withdrawals = new AffiliateWithdrawalService(db.client);
      const created = await withdrawals.request(affiliate.userId, {
        amount: "100.00000000",
        destination: {
          asset: "USDT",
          network: "TRC20",
          wallet: "TFEkR6zNmD3JzRTSuRPDDjWx8QnfxG6Egv",
          confirmWallet: "TFEkR6zNmD3JzRTSuRPDDjWx8QnfxG6Egv",
        },
        idempotencyKey: "read-test-withdrawal-1",
      });
      const read = await reads.affiliate(affiliate.userId);
      expect(read.balance).toEqual({
        recognized: "400.00000000",
        available: "300.00000000",
        reserved: "100.00000000",
        paid: "0.00000000",
      });
      expect(read.withdrawals).toHaveLength(1);
      expect(read.withdrawals[0]).toMatchObject({
        id: created.withdrawal.id,
        status: "REQUESTED",
        amount: "100.00000000",
      });
      expect(JSON.stringify(read)).not.toMatch(/wallet_address|TFEkR6zNmD3JzRTSuRPDDjWx8QnfxG6Egv/);
    });
  });
});
