/**
 * V37 (database half): the versioned evaluation price catalog (design 4.6, 7.1).
 * The ten approved prices equal the SQL seed; a missing PUBLISHED version is a catalog
 * contradiction; publishing version 2 changes only invoices issued afterwards (D14).
 */
import {
  APPROVED_EVALUATION_PRICES,
  ROLLING_ACCOUNT_SIZES,
  ROLLING_PLANS,
} from "@propfirm/shared/challenge-products";
import { grossAmount } from "@propfirm/shared/pricing";
import { setDatabaseRiskClock, type IsolatedTestDatabase } from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  openFactoryDatabase,
  seedAdmin,
  seedRollingObligation,
  seedUser,
  type SeededAdmin,
} from "../affiliates/affiliate-test-fixtures.js";
import { SubscriptionPriceService, publishedPrice } from "./subscription-price-service.js";

const T0 = new Date("2026-11-03T12:00:00.000Z");

describe("subscription price catalog (V37)", () => {
  let db: IsolatedTestDatabase;
  let admin: SeededAdmin;
  let service: SubscriptionPriceService;

  beforeAll(async () => {
    db = await openFactoryDatabase();
    await setDatabaseRiskClock(db, T0);
    admin = await seedAdmin(db, T0);
    service = new SubscriptionPriceService(db.client);
  }, 60_000);
  afterAll(async () => {
    await db.close();
    await db.destroy();
  });

  it("all ten effective prices equal the approved catalog and the SQL seed", async () => {
    const effective = await service.listEffective();
    expect(effective).toHaveLength(10);
    for (const plan of ROLLING_PLANS) {
      for (const size of ROLLING_ACCOUNT_SIZES) {
        const row = effective.find((price) => price.plan === plan && price.accountSize === size);
        expect(row, `${plan}/${size}`).toBeDefined();
        expect(row?.unitPrice).toBe(APPROVED_EVALUATION_PRICES[plan][size]);
        expect(row?.version).toBe(1);
      }
    }
    expect(effective.map((price) => price.unitPrice).sort()).toEqual(
      [
        "14.99000000",
        "29.99000000",
        "49.99000000",
        "69.99000000",
        "119.99000000",
        "11.99000000",
        "23.99000000",
        "39.99000000",
        "55.99000000",
        "95.99000000",
      ].sort(),
    );
    // Two-Step is not 0.8 x One-Step: the approved values are literal (spec 9.1).
    expect(APPROVED_EVALUATION_PRICES.TWO_STEP["10000.00000000"]).toBe("11.99000000");
  });

  it("N-week totals for N = 1..4 equal the exact decimal product, from the database price", async () => {
    for (const price of await service.listEffective()) {
      for (const weeks of [1, 2, 3, 4]) {
        const sql = await db.client.query<{ total: string }>(
          "SELECT ($1::numeric * $2)::numeric(24,8)::text AS total",
          [price.unitPrice, weeks],
        );
        expect(grossAmount(price.unitPrice, weeks)).toBe(sql.rows[0]?.total);
      }
    }
  });

  it("D14: publishing version 2 changes new invoices only; an issued obligation keeps its version and unit price", async () => {
    const buyer = await seedUser(db, T0);
    const issued = await seedRollingObligation(db, {
      userId: buyer,
      at: T0,
      weeks: 2,
      category: "ORDINARY_RENEWAL",
    });
    const before = await db.client.query<{
      price_version_id: string;
      unit_price: string;
      amount: string;
    }>(
      "SELECT price_version_id, unit_price::text, amount::text FROM billing_obligations WHERE id=$1",
      [issued.obligationId],
    );
    const v1 = await publishedPrice(db.client, "ONE_STEP", "10000");
    expect(before.rows[0]).toMatchObject({
      price_version_id: v1.id,
      unit_price: "14.99000000",
      amount: "29.98000000",
    });

    await setDatabaseRiskClock(db, new Date("2026-11-04T09:00:00Z"));
    const v2 = await service.publish(admin.adminId, {
      plan: "ONE_STEP",
      size: "10000",
      unitPrice: "15.49",
      reason: "annual price review",
      expectedVersion: 1,
    });
    expect(v2).toMatchObject({
      version: 2,
      unitPrice: "15.49000000",
      plan: "ONE_STEP",
      accountSize: "10000.00000000",
    });
    expect(v2.effectiveFrom.toISOString()).toBe("2026-11-04T09:00:00.000Z");
    const retired = await db.client.query<{ status: string; retired_at: Date }>(
      "SELECT status, retired_at FROM subscription_price_versions WHERE id=$1",
      [v1.id],
    );
    expect(retired.rows[0]?.status).toBe("RETIRED");
    expect(retired.rows[0]?.retired_at.toISOString()).toBe("2026-11-04T09:00:00.000Z");

    // A renewal issued after the publication uses the new unit; the old obligation is unchanged.
    const current = await publishedPrice(db.client, "ONE_STEP", "10000");
    expect(current).toMatchObject({ id: v2.id, unitPrice: "15.49000000" });
    expect(grossAmount(current.unitPrice, 2)).toBe("30.98000000");
    const after = await db.client.query<{
      price_version_id: string;
      unit_price: string;
      amount: string;
    }>(
      "SELECT price_version_id, unit_price::text, amount::text FROM billing_obligations WHERE id=$1",
      [issued.obligationId],
    );
    expect(after.rows[0]).toEqual(before.rows[0]);
    const subscription = await db.client.query<{ weekly_fee: string; price_version_id: string }>(
      "SELECT weekly_fee::text, price_version_id FROM weekly_subscriptions WHERE id=$1",
      [issued.subscriptionId],
    );
    expect(subscription.rows[0]).toEqual({ weekly_fee: "14.99000000", price_version_id: v1.id });

    // Only the other nine prices are untouched.
    const effective = await service.listEffective();
    expect(effective.filter((price) => price.version === 1)).toHaveLength(9);
    expect(
      (await service.history("ONE_STEP", "10000")).map((row) => [row.version, row.status]),
    ).toEqual([
      [2, "PUBLISHED"],
      [1, "RETIRED"],
    ]);
  });

  it("refuses a stale expected version, bad inputs, and direct edits of a published or retired row", async () => {
    await expect(
      service.publish(admin.adminId, {
        plan: "ONE_STEP",
        size: "10000",
        unitPrice: "16",
        reason: "stale write",
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: "PRICE_VERSION_CONFLICT" });
    for (const unitPrice of [
      "0",
      "-1",
      "0.00000000",
      "NaN",
      "Infinity",
      "1.123456789",
      "abc",
      "",
    ]) {
      await expect(
        service.publish(admin.adminId, {
          plan: "TWO_STEP",
          size: "10000",
          unitPrice,
          reason: "bad inputs",
          expectedVersion: 1,
        }),
        unitPrice,
      ).rejects.toMatchObject({ code: "PRICE_INPUT_INVALID" });
    }
    await expect(
      service.publish(admin.adminId, {
        plan: "TWO_STEP",
        size: "12345",
        unitPrice: "9",
        reason: "bad size",
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: "PRICE_INPUT_INVALID" });
    await expect(
      service.publish(admin.adminId, {
        plan: "THREE_STEP",
        size: "10000",
        unitPrice: "9",
        reason: "bad plan",
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: "PRICE_INPUT_INVALID" });
    await expect(
      service.publish(admin.adminId, {
        plan: "TWO_STEP",
        size: "10000",
        unitPrice: "9",
        reason: "no",
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({ code: "PRICE_INPUT_INVALID" });
    // Nothing edits a row: not the unit price of the published row, not a retired row.
    await expect(
      db.client.query(
        "UPDATE subscription_price_versions SET unit_price=1 WHERE plan='TWO_STEP' AND account_size=10000",
        [],
      ),
    ).rejects.toThrow(/PRICE_VERSION_IMMUTABLE/);
    await expect(
      db.client.query(
        "UPDATE subscription_price_versions SET status='PUBLISHED', retired_at=NULL WHERE plan='ONE_STEP' AND account_size=10000 AND version=1",
        [],
      ),
    ).rejects.toThrow(/PRICE_VERSION_IMMUTABLE|check/);
    await expect(
      db.client.query(
        "DELETE FROM subscription_price_versions WHERE plan='TWO_STEP' AND account_size=10000",
        [],
      ),
    ).rejects.toThrow(/PRICE_VERSION_IMMUTABLE/);
    // One PUBLISHED row per plan and size, and a later version needs an Admin author.
    await expect(
      db.client.query(
        `INSERT INTO subscription_price_versions(id,plan,account_size,version,unit_price,currency,status,effective_from,reason,created_by_admin_id,created_at)
         VALUES (gen_random_uuid(),'TWO_STEP',10000,2,12,'USD','PUBLISHED',$1,'duplicate published',$2,$1)`,
        [T0, admin.adminId],
      ),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      db.client.query(
        `INSERT INTO subscription_price_versions(id,plan,account_size,version,unit_price,currency,status,effective_from,reason,created_by_admin_id,created_at)
         VALUES (gen_random_uuid(),'TWO_STEP',10000,2,12,'USD','RETIRED',$1,'no admin author',NULL,$1)`,
        [T0],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("two concurrent publications of the same expected version: exactly one wins", async () => {
    const publish = (unitPrice: string) =>
      service
        .publish(admin.adminId, {
          plan: "TWO_STEP",
          size: "25000",
          unitPrice,
          reason: "concurrent publish",
          expectedVersion: 1,
        })
        .then(
          () => "ok" as const,
          (error: unknown) => (error as { code?: string }).code ?? "error",
        );
    const results = await Promise.all([publish("24.00"), publish("25.00")]);
    expect(results.sort()).toEqual(["PRICE_VERSION_CONFLICT", "ok"]);
    expect((await publishedPrice(db.client, "TWO_STEP", "25000")).version).toBe(2);
  });

  it("an issuing read (forShare) waits for a publication in flight and then sees the new version (lock wait proven)", async () => {
    const { withTransaction } = await import("@propfirm/database");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held!: () => void;
    const acquired = new Promise<void>((resolve) => {
      held = resolve;
    });
    // A publication in flight holds the per-price advisory lock exclusively and then retires and inserts.
    const publication = withTransaction(db.client.pool, async (t) => {
      await t.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        "subscription-price:TWO_STEP:50000.00000000",
      ]);
      held();
      await gate;
      await t.query(
        "UPDATE subscription_price_versions SET status='RETIRED', retired_at=public.prop_venturas_risk_now() WHERE plan='TWO_STEP' AND account_size=50000 AND status='PUBLISHED'",
        [],
      );
      await t.query(
        `INSERT INTO subscription_price_versions(id,plan,account_size,version,unit_price,currency,status,effective_from,reason,created_by_admin_id,created_at)
         VALUES (gen_random_uuid(),'TWO_STEP',50000,2,40.5,'USD','PUBLISHED',public.prop_venturas_risk_now(),'inflight publication',$1,public.prop_venturas_risk_now())`,
        [admin.adminId],
      );
    });
    await acquired;
    let readerPid = 0;
    const reader = withTransaction(db.client.pool, async (t) => {
      readerPid = Number(
        (await t.query<{ pid: number }>("SELECT pg_backend_pid() AS pid", [])).rows[0]?.pid,
      );
      return publishedPrice(t, "TWO_STEP", "50000", { forShare: true });
    });
    const deadline = Date.now() + 5000;
    let waiting = false;
    while (!waiting && Date.now() < deadline) {
      if (readerPid !== 0) {
        const probe = await db.client.query(
          "SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND wait_event_type='Lock' AND state='active'",
          [readerPid],
        );
        waiting = probe.rowCount === 1;
      }
      if (!waiting) await new Promise((resolve) => setImmediate(resolve));
    }
    expect(waiting).toBe(true);
    release();
    await publication;
    expect(await reader).toMatchObject({ version: 2, unitPrice: "40.50000000" });
  });

  it("a missing PUBLISHED version is a catalog contradiction, and a version-1 mismatch is too", async () => {
    const isolated = await openFactoryDatabase();
    try {
      // Retiring the only row leaves no PUBLISHED version (rows can never be deleted).
      await isolated.client.query(
        "UPDATE subscription_price_versions SET status='RETIRED', retired_at=$1 WHERE plan='ONE_STEP' AND account_size=200000",
        [T0],
      );
      await expect(publishedPrice(isolated.client, "ONE_STEP", "200000")).rejects.toMatchObject({
        code: "PRICE_CATALOG_CONTRADICTION",
      });
      const isolatedService = new SubscriptionPriceService(isolated.client);
      await expect(isolatedService.listEffective()).rejects.toMatchObject({
        code: "PRICE_CATALOG_CONTRADICTION",
      });
      const isolatedAdmin = await seedAdmin(isolated, T0);
      await expect(
        isolatedService.publish(isolatedAdmin.adminId, {
          plan: "ONE_STEP",
          size: "200000",
          unitPrice: "120",
          reason: "cannot publish blind",
          expectedVersion: 1,
        }),
      ).rejects.toMatchObject({ code: "PRICE_CATALOG_CONTRADICTION" });
    } finally {
      await isolated.close();
      await isolated.destroy();
    }
  }, 30_000);
});
