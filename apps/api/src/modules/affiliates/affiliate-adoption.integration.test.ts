/**
 * V47 (service half): profile overrides, counters and links of a populated 0062 database after the
 * 0063 upgrade, as the Phase 5 services see them (design 3.5 bookkeeping step 3, 7.1 V47).
 *
 * The migration-level proof (row hashes, ledger sums, adoption row counts) lives in U1's
 * `rolling-billing-schema.integration.test.ts`; this file proves the service behavior on top of it:
 * adopted overrides are ordinary versions the override service edits, nothing infers a lifetime
 * count from `qualifying_purchase_count_projection` or a legacy link, and no event is fabricated.
 * The 0059 applied/unapplied branches are Phase 9 rehearsal scope (recorded, not run here).
 */
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { withTransaction } from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AffiliateAttributionService } from "./affiliate-attribution-service.js";
import { AffiliateCommissionService } from "./affiliate-commission-service.js";
import { AffiliateOverrideService } from "./affiliate-override-service.js";
import {
  MIGRATIONS_FOLDER,
  seedAdmin,
  seedRollingObligation,
  seedUser,
} from "./affiliate-test-fixtures.js";

const T0 = new Date("2026-11-03T12:00:00.000Z");

interface LegacyAffiliate {
  readonly userId: string;
  readonly affiliateId: string;
  readonly codeId: string;
  readonly code: string;
}

describe("affiliate adoption on a populated 0062 database (V47)", () => {
  let folder: string;
  let db: IsolatedTestDatabase;
  const legacy: Record<"in" | "zero" | "full" | "out" | "none", LegacyAffiliate> = {} as never;
  let linkedBuyer = "";
  let linkedCodeId = "";
  let displayNumber = 760000;

  async function legacyAffiliate(
    code: string,
    overridePct: string | null,
    projection: number,
  ): Promise<LegacyAffiliate> {
    const userId = randomUUID();
    displayNumber += 1;
    await db.client.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,$2,$3,$3,'ACTIVE',$4,$4)",
      [userId, displayNumber, `${userId}@example.test`, T0],
    );
    const affiliateId = randomUUID();
    const codeId = randomUUID();
    await db.client.query(
      `INSERT INTO affiliate_profiles(id,user_id,status,commission_override_pct,qualifying_purchase_count_projection,created_at,updated_at)
       VALUES($1,$2,'ACTIVE',$3::numeric,$4,$5,$5)`,
      [affiliateId, userId, overridePct, projection, T0],
    );
    await db.client.query(
      `INSERT INTO affiliate_codes(id,affiliate_id,code_normalized,code_display,code_source,status,created_at,updated_at)
       VALUES($1,$2,$3,$3,'CUSTOM','ACTIVE',$4,$4)`,
      [codeId, affiliateId, code, T0],
    );
    return { userId, affiliateId, codeId, code };
  }

  beforeAll(async () => {
    // Build the 0000-0062 chain, populate it through the real triggers, then apply 0063's own text.
    folder = await mkdtemp(join(tmpdir(), "affiliate-adoption-through62-"));
    await mkdir(join(folder, "meta"));
    const journal = JSON.parse(
      await readFile(join(MIGRATIONS_FOLDER, "meta/_journal.json"), "utf8"),
    ) as {
      entries: { idx: number; tag: string }[];
    };
    const entries = journal.entries.filter(({ idx }) => idx <= 62);
    await writeFile(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
    await Promise.all(
      entries.map(({ tag }) =>
        copyFile(join(MIGRATIONS_FOLDER, `${tag}.sql`), join(folder, `${tag}.sql`)),
      ),
    );
    db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: folder,
    });
    legacy.in = await legacyAffiliate("ADOPT125", "12.5", 40);
    legacy.zero = await legacyAffiliate("ADOPT000", "0", 7);
    legacy.full = await legacyAffiliate("ADOPT100", "100", 7);
    legacy.out = await legacyAffiliate("ADOPT150", "150", 7);
    legacy.none = await legacyAffiliate("ADOPTNIL", null, 7);
    // A legacy customer link that points a buyer at an affiliate (history only after the cutover).
    linkedBuyer = randomUUID();
    displayNumber += 1;
    await db.client.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,$2,$3,$3,'ACTIVE',$4,$4)",
      [linkedBuyer, displayNumber, `${linkedBuyer}@example.test`, T0],
    );
    linkedCodeId = legacy.in.codeId;
    await db.client.query(
      "INSERT INTO affiliate_customer_links(user_id,affiliate_id,affiliate_code_id,qualifying_purchase_count,updated_at,version) VALUES($1,$2,$3,5,$4,0)",
      [linkedBuyer, legacy.in.affiliateId, linkedCodeId, T0],
    );
    const sql = await readFile(
      join(MIGRATIONS_FOLDER, "0063_rolling_billing_foundation.sql"),
      "utf8",
    );
    for (const statement of sql.split("--> statement-breakpoint")) {
      if (statement.trim().length > 0) await db.client.query(statement, []);
    }
    await setDatabaseRiskClock(db, T0);
  }, 120_000);
  afterAll(async () => {
    await db.close();
    await db.destroy();
    await rm(folder, { recursive: true, force: true });
  });

  const tx = <T>(operation: Parameters<typeof withTransaction<T>>[1]) =>
    withTransaction(db.client.pool, operation);

  it("adopts only profile overrides within 0-100, as ordinary versions the override service reads", async () => {
    const service = new AffiliateOverrideService(db.client);
    const rates = new Map<string, string | null>();
    for (const [name, affiliate] of Object.entries(legacy))
      rates.set(name, (await service.current(affiliate.codeId))?.ratePct ?? null);
    expect(Object.fromEntries(rates)).toEqual({
      in: "12.50000000",
      zero: "0.00000000",
      full: "100.00000000",
      out: null,
      none: null,
    });
    const adopted = await service.current(legacy.in.codeId);
    expect(adopted).toMatchObject({
      versionNumber: 1,
      active: true,
      source: "PROFILE_ADOPTION",
      reason: "ADOPTED_FROM_PROFILE_OVERRIDE_0063",
      createdByAdminId: null,
      auditEventId: null,
    });
    // The legacy source column itself is untouched.
    const profile = await db.client.query<{ commission_override_pct: string }>(
      "SELECT commission_override_pct::text FROM affiliate_profiles WHERE id=$1",
      [legacy.out.affiliateId],
    );
    expect(profile.rows[0]?.commission_override_pct).toBe("150.00000000");
  });

  it("an adopted override is captured at issuance; an edit makes version 2 and keeps the adoption as history", async () => {
    const buyer = await seedUser(db, T0);
    const attribution = new AffiliateAttributionService();
    const period = (
      await tx((t) =>
        attribution.recordCode(t, {
          buyerUserId: buyer,
          code: legacy.in.code,
          source: "CODE_ENTRY",
        }),
      )
    ).period;
    const commission = new AffiliateCommissionService();
    const capture = () =>
      tx((t) =>
        commission.captureAtIssuance(t, {
          attribution: {
            id: period.id,
            affiliateId: period.affiliateId,
            affiliateCodeId: period.affiliateCodeId,
          },
          scope: "EVALUATION",
          category: "ORDINARY_RENEWAL",
          weeks: 1,
          now: T0,
        }),
      );
    const before = await capture();
    expect(before).toMatchObject({ overrideState: "APPLIED", overrideRate: "12.50000000" });

    const admin = await seedAdmin(db, T0);
    const service = new AffiliateOverrideService(db.client);
    const edited = await service.set(
      { adminId: admin.adminId, auditEventId: await admin.audit("override.edit") },
      {
        affiliateCodeId: legacy.in.codeId,
        ratePct: "20",
        reason: "post adoption edit",
        expectedVersion: 1,
      },
    );
    expect(edited).toMatchObject({ versionNumber: 2, ratePct: "20.00000000", source: "ADMIN" });
    const history = await service.history(legacy.in.codeId);
    expect(
      history.map((row) => [row.versionNumber, row.source, row.supersededAt === null]),
    ).toEqual([
      [2, "ADMIN", true],
      [1, "PROFILE_ADOPTION", false],
    ]);
    expect(await capture()).toMatchObject({
      overrideRate: "20.00000000",
      overrideVersionId: edited.id,
    });
    // The obligation issued before the edit would keep version 1: its captured id is the adoption row.
    expect(before.overrideVersionId).toBe((history[1] as { id: string }).id);
  });

  it("the lifetime count is never inferred from the profile projection or a legacy link; nothing is fabricated", async () => {
    const events = await db.client.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM affiliate_commission_events",
      [],
    );
    const progress = await db.client.query<{ n: string }>(
      "SELECT count(*)::text AS n FROM affiliate_renewal_progress",
      [],
    );
    expect(events.rows[0]?.n).toBe("0");
    expect(progress.rows[0]?.n).toBe("0");

    // The projection says 40 and the legacy link says 5, yet the first rolling settlement starts at 0.
    const buyer = await seedUser(db, T0);
    const attribution = new AffiliateAttributionService();
    const period = (
      await tx((t) =>
        attribution.recordCode(t, {
          buyerUserId: buyer,
          code: legacy.none.code,
          source: "CHECKOUT",
        }),
      )
    ).period;
    const seeded = await seedRollingObligation(db, {
      userId: buyer,
      at: T0,
      weeks: 1,
      unitPrice: "100.00000000",
      category: "ORDINARY_RENEWAL",
      attribution: { periodId: period.id, codeId: period.affiliateCodeId },
    });
    await tx((t) =>
      new AffiliateCommissionService().recognizeInTransaction(t, {
        payment: { id: seeded.paymentId },
        obligation: { id: seeded.obligationId },
        now: T0,
        ledgerReceiptId: null,
      }),
    );
    const event = await db.client.query<{ count_before: string; effective_rate: string }>(
      "SELECT count_before::text, effective_rate::text FROM affiliate_commission_events WHERE payment_id=$1",
      [seeded.paymentId],
    );
    expect(event.rows[0]).toEqual({ count_before: "0", effective_rate: "5.00000000" });

    // A buyer who only has a legacy customer link has no attribution (no fallback).
    expect(
      await tx((t) => new AffiliateAttributionService().currentPeriod(t, linkedBuyer, T0)),
    ).toBeNull();
    const link = await db.client.query<{ qualifying_purchase_count: string }>(
      "SELECT qualifying_purchase_count::text FROM affiliate_customer_links WHERE user_id=$1",
      [linkedBuyer],
    );
    expect(link.rows[0]?.qualifying_purchase_count).toBe("5");
    const projection = await db.client.query<{ qualifying_purchase_count_projection: string }>(
      "SELECT qualifying_purchase_count_projection::text FROM affiliate_profiles WHERE id=$1",
      [legacy.in.affiliateId],
    );
    expect(projection.rows[0]?.qualifying_purchase_count_projection).toBe("40");
  });
});
