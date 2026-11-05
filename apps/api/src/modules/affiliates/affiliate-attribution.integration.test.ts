/**
 * V41: 90-day (2,160 h) attribution periods on a real PostgreSQL schema (design 7.1).
 * The database risk clock is pinned per case; the guard stamps recorded_at/expires_at from it.
 */
import { withTransaction } from "@propfirm/database";
import { setDatabaseRiskClock, type IsolatedTestDatabase } from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AffiliateAttributionError,
  AffiliateAttributionService,
} from "./affiliate-attribution-service.js";
import {
  openFactoryDatabase,
  seedAffiliate,
  seedRollingObligation,
  seedUser,
  type SeededAffiliate,
} from "./affiliate-test-fixtures.js";

const T0 = new Date("2026-11-03T12:00:00.000Z");
const HOUR = 3_600_000;
const at = (hours: number, extraMs = 0) => new Date(T0.getTime() + hours * HOUR + extraMs);

describe("affiliate attribution (V41)", () => {
  let db: IsolatedTestDatabase;
  const service = new AffiliateAttributionService();
  let affiliateA: SeededAffiliate;
  let affiliateB: SeededAffiliate;

  const tx = <T>(operation: Parameters<typeof withTransaction<T>>[1]) =>
    withTransaction(db.client.pool, operation);

  beforeAll(async () => {
    db = await openFactoryDatabase();
    await setDatabaseRiskClock(db, T0);
    affiliateA = await seedAffiliate(db, T0, "ALPHA24");
    affiliateB = await seedAffiliate(db, T0, "BRAVO24");
  }, 60_000);
  afterAll(async () => {
    await db.close();
    await db.destroy();
  });

  it("is valid at recorded_at and exactly 2,160 hours later it is not (half-open)", async () => {
    await setDatabaseRiskClock(db, T0);
    const buyer = await seedUser(db, T0);
    const recorded = await tx((t) =>
      service.recordCode(t, { buyerUserId: buyer, code: " alpha24 ", source: "CODE_ENTRY" }),
    );
    expect(recorded.recorded).toBe(true);
    expect(recorded.period.recordedAt.toISOString()).toBe(T0.toISOString());
    expect(recorded.period.expiresAt.toISOString()).toBe(at(2160).toISOString());
    expect(recorded.period.codeUsed).toBe("ALPHA24");
    const read = (now: Date) => tx((t) => service.currentPeriod(t, buyer, now));
    expect((await read(T0))?.id).toBe(recorded.period.id);
    expect((await read(at(2160, -1)))?.id).toBe(recorded.period.id);
    expect(await read(at(2160))).toBeNull();
    expect(await read(at(2161))).toBeNull();
    expect(await read(at(0, -1))).toBeNull();
  });

  it("a different valid code replaces and restarts, keeping the old period as history", async () => {
    await setDatabaseRiskClock(db, T0);
    const buyer = await seedUser(db, T0);
    const first = await tx((t) =>
      service.recordCode(t, { buyerUserId: buyer, code: "ALPHA24", source: "CHECKOUT" }),
    );
    await setDatabaseRiskClock(db, at(100));
    const second = await tx((t) =>
      service.recordCode(t, { buyerUserId: buyer, code: "BRAVO24", source: "CODE_ENTRY" }),
    );
    expect(second.recorded).toBe(true);
    expect(second.supersededPeriodId).toBe(first.period.id);
    expect(second.period.recordedAt.toISOString()).toBe(at(100).toISOString());
    expect(second.period.expiresAt.toISOString()).toBe(at(100 + 2160).toISOString());
    const current = await tx((t) => service.currentPeriod(t, buyer, at(100)));
    expect(current?.id).toBe(second.period.id);
    expect(current?.affiliateId).toBe(affiliateB.affiliateId);
    const history = await tx((t) => service.history(t, buyer));
    expect(history.map((p) => p.id)).toEqual([second.period.id, first.period.id]);
    const old = await db.client.query<{ superseded_by_id: string; superseded_at: Date }>(
      "SELECT superseded_by_id, superseded_at FROM affiliate_attribution_periods WHERE id=$1",
      [first.period.id],
    );
    expect(old.rows[0]?.superseded_by_id).toBe(second.period.id);
    expect(old.rows[0]?.superseded_at.toISOString()).toBe(at(100).toISOString());
    // The old period's own window is not what applies any more.
    expect((await tx((t) => service.currentPeriod(t, buyer, at(1000))))?.id).toBe(second.period.id);
  });

  it("FD-4 refuses explicit same-code reentry while current, expired or superseded without mutations", async () => {
    await setDatabaseRiskClock(db, T0);
    const buyer = await seedUser(db, T0);
    const first = await tx((t) =>
      service.recordCode(t, { buyerUserId: buyer, code: "ALPHA24", source: "CHECKOUT" }),
    );
    for (const hours of [500, 2200]) {
      await setDatabaseRiskClock(db, at(hours));
      await expect(
        tx((t) =>
          service.recordCode(t, { buyerUserId: buyer, code: " alpha24 ", source: "CODE_ENTRY" }),
        ),
      ).rejects.toMatchObject({ code: "AFFILIATE_CODE_REENTRY_POLICY_REQUIRED" });
      expect(await tx((t) => service.history(t, buyer))).toEqual([first.period]);
    }
    await tx((t) =>
      service.recordCode(t, { buyerUserId: buyer, code: "BRAVO24", source: "CODE_ENTRY" }),
    );
    const history = await tx((t) => service.history(t, buyer));
    await expect(
      tx((t) =>
        service.recordCode(t, { buyerUserId: buyer, code: "ALPHA24", source: "CODE_ENTRY" }),
      ),
    ).rejects.toMatchObject({ code: "AFFILIATE_CODE_REENTRY_POLICY_REQUIRED" });
    expect(await tx((t) => service.history(t, buyer))).toEqual(history);
  });

  it("dormant return, payment and login never restore an expired attribution", async () => {
    await setDatabaseRiskClock(db, T0);
    const buyer = await seedUser(db, T0);
    await tx((t) =>
      service.recordCode(t, { buyerUserId: buyer, code: "ALPHA24", source: "CHECKOUT" }),
    );
    const later = at(2160 + 24);
    await setDatabaseRiskClock(db, later);
    expect(await tx((t) => service.currentPeriod(t, buyer, later))).toBeNull();
    // A legacy customer link, a confirmed payment and a session do not bring it back.
    await db.client.query(
      "INSERT INTO affiliate_customer_links(user_id,affiliate_id,affiliate_code_id,qualifying_purchase_count,updated_at,version) VALUES($1,$2,$3,0,$4,0)",
      [buyer, affiliateA.affiliateId, affiliateA.codeId, later],
    );
    await seedRollingObligation(db, {
      userId: buyer,
      at: later,
      weeks: 1,
      category: "ORDINARY_RENEWAL",
    });
    expect(await tx((t) => service.currentPeriod(t, buyer, later))).toBeNull();
    expect(await tx((t) => service.currentPeriod(t, buyer, at(5000)))).toBeNull();
  });

  it("refuses self referral, an unknown code, an inactive code and an inactive profile", async () => {
    await setDatabaseRiskClock(db, T0);
    const buyer = await seedUser(db, T0);
    const own = await seedAffiliate(db, T0, "SELFREF1");
    const code = (value: string, user: string) =>
      tx((t) => service.recordCode(t, { buyerUserId: user, code: value, source: "CODE_ENTRY" }));
    await expect(code("SELFREF1", own.userId)).rejects.toMatchObject({
      code: "AFFILIATE_SELF_REFERRAL",
    });
    await expect(code("NOSUCHCODE", buyer)).rejects.toMatchObject({
      code: "AFFILIATE_CODE_INVALID",
    });
    await expect(code("NOSUCHCODE", buyer)).rejects.toBeInstanceOf(AffiliateAttributionError);

    const inactiveCode = await seedAffiliate(db, T0, "INACTIVE1");
    await db.client.query("UPDATE affiliate_codes SET status='INACTIVE' WHERE id=$1", [
      inactiveCode.codeId,
    ]);
    await expect(code("INACTIVE1", buyer)).rejects.toMatchObject({
      code: "AFFILIATE_CODE_INVALID",
    });

    const inactiveProfile = await seedAffiliate(db, T0, "SUSPENDED1");
    await db.client.query("UPDATE affiliate_profiles SET status='INACTIVE' WHERE id=$1", [
      inactiveProfile.affiliateId,
    ]);
    await expect(code("SUSPENDED1", buyer)).rejects.toMatchObject({
      code: "AFFILIATE_CODE_INVALID",
    });
    expect(await tx((t) => service.history(t, buyer))).toHaveLength(0);
  });

  it("an attribution whose code or profile later becomes inactive is no longer current", async () => {
    await setDatabaseRiskClock(db, T0);
    const buyer = await seedUser(db, T0);
    const temporary = await seedAffiliate(db, T0, "TEMPCODE1");
    await tx((t) =>
      service.recordCode(t, { buyerUserId: buyer, code: "TEMPCODE1", source: "CODE_ENTRY" }),
    );
    expect(await tx((t) => service.currentPeriod(t, buyer, T0))).not.toBeNull();
    await db.client.query("UPDATE affiliate_codes SET status='INACTIVE' WHERE id=$1", [
      temporary.codeId,
    ]);
    expect(await tx((t) => service.currentPeriod(t, buyer, T0))).toBeNull();
    await db.client.query("UPDATE affiliate_codes SET status='ACTIVE' WHERE id=$1", [
      temporary.codeId,
    ]);
    await db.client.query("UPDATE affiliate_profiles SET status='INACTIVE' WHERE id=$1", [
      temporary.affiliateId,
    ]);
    expect(await tx((t) => service.currentPeriod(t, buyer, T0))).toBeNull();
  });

  it("an issued obligation keeps its attribution_period_id after the buyer replaces the code", async () => {
    await setDatabaseRiskClock(db, T0);
    const buyer = await seedUser(db, T0);
    const first = await tx((t) =>
      service.recordCode(t, { buyerUserId: buyer, code: "ALPHA24", source: "CHECKOUT" }),
    );
    const obligation = await seedRollingObligation(db, {
      userId: buyer,
      at: T0,
      weeks: 1,
      category: "ORDINARY_RENEWAL",
      attribution: { periodId: first.period.id, codeId: first.period.affiliateCodeId },
    });
    await setDatabaseRiskClock(db, at(10));
    const second = await tx((t) =>
      service.recordCode(t, { buyerUserId: buyer, code: "BRAVO24", source: "CODE_ENTRY" }),
    );
    expect(second.period.id).not.toBe(first.period.id);
    const row = await db.client.query<{ attribution_period_id: string; affiliate_code_id: string }>(
      "SELECT attribution_period_id, affiliate_code_id FROM billing_obligations WHERE id=$1",
      [obligation.obligationId],
    );
    expect(row.rows[0]).toEqual({
      attribution_period_id: first.period.id,
      affiliate_code_id: affiliateA.codeId,
    });
  });

  it("the database stamps the instants: a caller-supplied recorded_at or expires_at is ignored", async () => {
    await setDatabaseRiskClock(db, T0);
    const buyer = await seedUser(db, T0);
    await db.client.query(
      `INSERT INTO affiliate_attribution_periods
         (id,affiliate_id,affiliate_code_id,buyer_user_id,code_used,source,recorded_at,expires_at,created_at)
       VALUES (gen_random_uuid(),$1,$2,$3,'ALPHA24','CHECKOUT','2030-01-01T00:00:00Z','2099-01-01T00:00:00Z','2030-01-01T00:00:00Z')`,
      [affiliateA.affiliateId, affiliateA.codeId, buyer],
    );
    const stored = await db.client.query<{ recorded_at: Date; expires_at: Date }>(
      "SELECT recorded_at, expires_at FROM affiliate_attribution_periods WHERE buyer_user_id=$1",
      [buyer],
    );
    expect(stored.rows[0]?.recorded_at.toISOString()).toBe(T0.toISOString());
    expect(stored.rows[0]?.expires_at.toISOString()).toBe(at(2160).toISOString());
  });
});
