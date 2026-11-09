/**
 * R1-U2 M4: legacy (calendar) billing history is read-only. A settled legacy subscription, obligation
 * and payment seeded through the migration 0068 seam are served by the rewritten read path
 * (`LegacyBillingReads` + `BillingReadService.dashboard` / `.admin`) as `historical` records that
 * parse under the strict rolling contracts, carry no unlock fee, renewal deadline or payment window,
 * stay owner scoped, and are never written by a read.
 */
import { randomUUID } from "node:crypto";
import {
  insertChallengeCheckoutFixture,
  withLegacyHistoryFixture,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openFactoryDatabase, seedUser } from "../affiliates/affiliate-test-fixtures.js";
import { BillingReadService } from "./billing-read-service.js";
import { LegacyBillingReads } from "./legacy-billing-reads.js";

const START = new Date("2026-10-26T00:00:00.000Z");
const END = new Date("2026-11-02T00:00:00.000Z");
const AT = new Date("2026-10-26T01:00:00.000Z");

function keysDeep(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((item) => keysDeep(item, out));
  else if (value !== null && typeof value === "object")
    for (const [key, item] of Object.entries(value)) {
      out.add(key);
      keysDeep(item, out);
    }
  return out;
}

describe("legacy billing history reads (PostgreSQL)", () => {
  let db: IsolatedTestDatabase;
  let reads: BillingReadService;
  let legacy: LegacyBillingReads;
  let userId: string;
  let subscriptionId: string;
  let obligationId: string;
  let paymentId: string;

  beforeAll(async () => {
    db = await openFactoryDatabase();
    legacy = new LegacyBillingReads(db.client);
    reads = new BillingReadService(db.client, legacy);
    userId = await seedUser(db, AT);
    const product = (
      await db.client.query<{ id: string }>(
        "SELECT id FROM challenge_products WHERE billing_kind='WEEKLY' AND account_size=10000 AND status='ACTIVE' LIMIT 1",
        [],
      )
    ).rows[0]!.id;
    const checkout = await insertChallengeCheckoutFixture(db, {
      userId,
      challengeProductId: product,
      productSnapshot: { fixture: "legacy-history-read" },
      unitBaseAmount: "9.00000000",
      unitFinalAmount: "9.00000000",
      createdAt: AT,
    });
    subscriptionId = randomUUID();
    obligationId = randomUUID();
    paymentId = randomUUID();
    await withLegacyHistoryFixture(db, async (tx) => {
      await tx.query(
        `INSERT INTO weekly_subscriptions(id,user_id,initial_checkout_id,account_size,weekly_fee,unlock_fee,renewal_anchor,paid_through,billing_state,created_at,updated_at)
         VALUES($1,$2,$3,10000,9,27,$4,$5,'PAID',$6,$6)`,
        [subscriptionId, userId, checkout, START, END, AT],
      );
      await tx.query(
        `INSERT INTO billing_obligations(id,subscription_id,purpose,period_start,period_end,deadline,amount,commission_basis,state,idempotency_key,created_at,updated_at)
         VALUES($1::uuid,$2,'SUBSCRIPTION_PURCHASE',$3,$4,$3,9,9,'DUE',$1::text,$5,$5)`,
        [obligationId, subscriptionId, START, END, AT],
      );
      await tx.query(
        `INSERT INTO payments(id,public_payment_id,idempotency_key,user_id,purpose,challenge_checkout_id,billing_obligation_id,asset,network,status,provider,created_at,updated_at)
         VALUES($1::uuid,$1::text,$1::text,$2,'SUBSCRIPTION_PURCHASE',$3,$4,'CRYPTO','PLISIO_HOSTED','CONFIRMED','PLISIO',$5,$5)`,
        [paymentId, userId, checkout, obligationId, AT],
      );
      await tx.query(
        `INSERT INTO billing_periods(id,subscription_id,obligation_id,payment_id,period_start,period_end,created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [randomUUID(), subscriptionId, obligationId, paymentId, START, END, AT],
      );
      await tx.query(
        "UPDATE billing_obligations SET state='SETTLED',settled_at=$2,settlement_identifier=$1::text WHERE id=$1",
        [obligationId, AT],
      );
    });
  }, 60_000);

  afterAll(async () => {
    if (db) {
      await db.close();
      await db.destroy();
    }
  });

  const digest = async () =>
    (
      await db.client.query(
        `SELECT (SELECT string_agg(md5(s::text),',' ORDER BY s.id) FROM weekly_subscriptions s) AS subs,
                (SELECT string_agg(md5(o::text),',' ORDER BY o.id) FROM billing_obligations o) AS obligations,
                (SELECT count(*)::text FROM outbox_messages) AS outbox`,
        [],
      )
    ).rows[0];

  it("serves the stored facts through LegacyBillingReads, owner scoped", async () => {
    const facts = await legacy.eligibility(userId, subscriptionId);
    expect(facts).toEqual({
      weeklyFee: "9.00000000",
      billingState: "PAID",
      paidThrough: END.toISOString(),
      renewalAnchor: START.toISOString(),
      evaluationChallengeId: null,
      fundedAccountId: null,
    });
    const stranger = await seedUser(db, AT);
    await expect(legacy.eligibility(stranger, subscriptionId)).rejects.toThrow(
      "SUBSCRIPTION_NOT_FOUND",
    );
  });

  it("shows a settled legacy receipt on the trader dashboard as read-only history with no calendar action key", async () => {
    const before = await digest();
    const dashboard = await reads.dashboard(userId);
    expect(await digest()).toEqual(before);
    expect(dashboard.rolling).toEqual({ subscriptions: [], obligations: [] });
    expect(dashboard.historical.legacySubscriptions).toEqual([
      expect.objectContaining({
        historical: true,
        subscriptionId,
        accountSize: "10000.00000000",
        weeklyFee: "9.00000000",
        billingState: "PAID",
        paidThrough: END.toISOString(),
        renewalAnchor: START.toISOString(),
        evaluationChallengeId: null,
        fundedAccountId: null,
      }),
    ]);
    expect(dashboard.historical.legacyPayments).toEqual([
      expect.objectContaining({
        historical: true,
        obligation_id: obligationId,
        subscription_id: subscriptionId,
        purpose: "SUBSCRIPTION_PURCHASE",
        amount: "9.00000000",
        obligation_state: "SETTLED",
        payment_id: paymentId,
        payment_status: "CONFIRMED",
        checkout_link: null,
      }),
    ]);
    const keys = keysDeep(dashboard.historical);
    for (const forbidden of [
      "unlockFee",
      "fundedUnlockFee",
      "nextRenewalDeadline",
      "nextPaymentWindow",
      "paymentWindowOpen",
    ])
      expect(keys.has(forbidden)).toBe(false);
  });

  it("does not show another trader's legacy history", async () => {
    const stranger = await seedUser(db, AT);
    const dashboard = await reads.dashboard(stranger);
    expect(dashboard.historical).toEqual({ legacySubscriptions: [], legacyPayments: [] });
  });

  it("serves the legacy subscription and receipt on the admin read as historical, without writing", async () => {
    const before = await digest();
    const admin = await reads.admin();
    expect(await digest()).toEqual(before);
    expect(admin.historical.legacySubscriptions).toContainEqual(
      expect.objectContaining({ historical: true, id: subscriptionId, billing_state: "PAID" }),
    );
    expect(admin.historical.legacyObligations).toContainEqual(
      expect.objectContaining({
        historical: true,
        id: obligationId,
        state: "SETTLED",
        public_payment_id: paymentId,
        payment_status: "CONFIRMED",
      }),
    );
    expect(admin.rolling.subscriptions.map((s) => s.subscriptionId)).not.toContain(subscriptionId);
  });
});
