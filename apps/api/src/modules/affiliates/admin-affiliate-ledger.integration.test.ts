/**
 * Admin affiliate commission ledger read (Phase 8 FIX, `GET /admin/affiliates/:id/ledger`) on a real
 * PostgreSQL schema: immutable net-basis recognition events with their snapshot rates, newest first,
 * (recognizedAt, id) keyset paging, server totals, read only.
 */
import { withTransaction } from "@propfirm/database";
import { setDatabaseRiskClock, type IsolatedTestDatabase } from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AdminAffiliateReadService,
  decodeLedgerCursor,
  encodeLedgerCursor,
} from "./admin-affiliate-read-service.js";
import { AffiliateAttributionService } from "./affiliate-attribution-service.js";
import { AffiliateCommissionService } from "./affiliate-commission-service.js";
import {
  openFactoryDatabase,
  seedAffiliate,
  seedRollingObligation,
  seedUser,
  type SeededAffiliate,
} from "./affiliate-test-fixtures.js";

const T0 = new Date("2026-11-03T12:00:00.000Z");
const T1 = new Date("2026-11-03T13:00:00.000Z");

describe("Admin affiliate ledger read", () => {
  let db: IsolatedTestDatabase;
  let reads: AdminAffiliateReadService;
  let affiliate: SeededAffiliate;
  let other: SeededAffiliate;
  const ids: { readonly paymentId: string; readonly at: Date }[] = [];

  async function recognize(owner: SeededAffiliate, at: Date, unitPrice: string): Promise<string> {
    const buyer = await seedUser(db, at);
    const period = (
      await withTransaction(db.client.pool, (tx) =>
        new AffiliateAttributionService().recordCode(tx, {
          buyerUserId: buyer,
          code: owner.code,
          source: "CHECKOUT",
        }),
      )
    ).period;
    const obligation = await seedRollingObligation(db, {
      userId: buyer,
      at,
      weeks: 1,
      unitPrice,
      category: "FIRST_PURCHASE",
      attribution: { periodId: period.id, codeId: owner.codeId },
    });
    await withTransaction(db.client.pool, (tx) =>
      new AffiliateCommissionService().recognizeInTransaction(tx, {
        payment: { id: obligation.paymentId },
        obligation: { id: obligation.obligationId },
        now: at,
        ledgerReceiptId: null,
      }),
    );
    ids.push({ paymentId: obligation.paymentId, at });
    return obligation.paymentId;
  }

  beforeAll(async () => {
    db = await openFactoryDatabase();
    await setDatabaseRiskClock(db, T1);
    reads = new AdminAffiliateReadService(db.client);
    affiliate = await seedAffiliate(db, T0, "LEDGERA");
    other = await seedAffiliate(db, T0, "LEDGERB");
    await recognize(affiliate, T0, "100.00000000");
    await recognize(affiliate, T0, "200.00000000");
    await recognize(affiliate, T1, "300.00000000");
    await recognize(other, T1, "999.00000000");
  }, 120_000);
  afterAll(async () => {
    await db.close();
    await db.destroy();
  });

  const events = (affiliateId: string) =>
    db.client
      .query<{ n: string }>(
        "SELECT count(*)::text AS n FROM affiliate_commission_events WHERE affiliate_id=$1",
        [affiliateId],
      )
      .then((result) => Number(result.rows[0]!.n));

  it("returns snapshot rates, net basis, server totals and the as-of instant, newest first", async () => {
    const ledger = (await reads.ledger(affiliate.affiliateId, 50, undefined))!;
    expect(ledger).toMatchObject({
      affiliateId: affiliate.affiliateId,
      currency: "USD",
      asOf: T1.toISOString().replace("Z", "000Z"),
      nextCursor: null,
    });
    expect(ledger.entries).toHaveLength(3);
    expect(ledger.entries[0]).toMatchObject({
      category: "FIRST_PURCHASE",
      netBasis: "300.00000000",
      defaultRate: "5.00000000",
      overrideRate: null,
      effectiveRate: "40.00000000",
      commissionAmount: "120.00000000",
      countedWeeks: 0,
      allocatedWeeks: 1,
      recognizedAt: "2026-11-03T13:00:00.000000Z",
    });
    expect(ledger.entries.map((entry) => entry.netBasis).sort()).toEqual([
      "100.00000000",
      "200.00000000",
      "300.00000000",
    ]);
    expect(ledger.totals).toEqual({
      recognized: "240.00000000",
      available: "240.00000000",
      reserved: "0.00000000",
      paid: "0.00000000",
    });
    expect(ledger.entries.some((entry) => entry.netBasis === "999.00000000")).toBe(false);
  });

  it("pages by recognizedAt and id with no gap or repeat, including two events at the same instant", async () => {
    const first = (await reads.ledger(affiliate.affiliateId, 2, undefined))!;
    expect(first.entries).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    expect(decodeLedgerCursor(first.nextCursor!)).toEqual({
      at: first.entries[1]!.recognizedAt,
      id: first.entries[1]!.id,
    });
    const second = (await reads.ledger(affiliate.affiliateId, 2, first.nextCursor!))!;
    expect(second.entries).toHaveLength(1);
    expect(second.nextCursor).toBeNull();
    const all = (await reads.ledger(affiliate.affiliateId, 50, undefined))!.entries.map(
      (entry) => entry.id,
    );
    expect([...first.entries, ...second.entries].map((entry) => entry.id)).toEqual(all);
    expect(new Set(all).size).toBe(3);
    // The two T0 events share an instant: the id breaks the tie, descending.
    const sameInstant = (await reads.ledger(affiliate.affiliateId, 50, undefined))!.entries.filter(
      (entry) => entry.recognizedAt === "2026-11-03T12:00:00.000000Z",
    );
    expect(sameInstant.map((entry) => entry.id)).toEqual(
      [...sameInstant.map((entry) => entry.id)].sort().reverse(),
    );
    // Totals do not depend on the page.
    expect(second.totals).toEqual(first.totals);
  });

  it("answers null for an unknown affiliate, an empty ledger for one without events, and refuses a foreign cursor", async () => {
    expect(await reads.ledger("00000000-0000-4000-8000-000000000000", 10, undefined)).toBeNull();
    const empty = await seedAffiliate(db, T0, "LEDGERC");
    expect(await reads.ledger(empty.affiliateId, 10, undefined)).toMatchObject({
      entries: [],
      nextCursor: null,
      totals: {
        recognized: "0.00000000",
        available: "0.00000000",
        reserved: "0.00000000",
        paid: "0.00000000",
      },
    });
    expect(decodeLedgerCursor("not-a-cursor")).toBeNull();
    expect(
      decodeLedgerCursor(encodeLedgerCursor({ at: "2026-11-03 12:00:00", id: "x" })),
    ).toBeNull();
    await expect(reads.ledger(affiliate.affiliateId, 10, "not-a-cursor")).rejects.toThrow();
  });

  it("writes nothing", async () => {
    const before = await events(affiliate.affiliateId);
    await reads.ledger(affiliate.affiliateId, 50, undefined);
    expect(await events(affiliate.affiliateId)).toBe(before);
    expect(ids).toHaveLength(4);
  });
});
