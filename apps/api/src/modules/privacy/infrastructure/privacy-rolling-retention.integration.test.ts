import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadApiConfig } from "@propfirm/config/server";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { processDueLifecycle, withTransaction } from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AffiliateAttributionService } from "../../affiliates/affiliate-attribution-service.js";
import { AffiliateCommissionService } from "../../affiliates/affiliate-commission-service.js";
import {
  seedAffiliate,
  seedRollingObligation,
  seedUser,
} from "../../affiliates/affiliate-test-fixtures.js";
import { FieldCipher } from "../../../platform/security/field-encryption.js";
import { seedRollingPayoutFixture } from "../../payouts/infrastructure/payout-rolling-test-fixtures.js";
import { buildExportEntries } from "./data-export-builder.js";

describe("rolling retained evidence export and SQL erasure preservation", () => {
  let db: IsolatedTestDatabase;
  let fixture: Awaited<ReturnType<typeof seedRollingPayoutFixture>>;
  beforeAll(async () => {
    db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: fileURLToPath(
        new URL("../../../../../../packages/database/src/migrations", import.meta.url),
      ),
    });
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
  async function exported(userId: string) {
    const config = loadApiConfig();
    const entries = await withTransaction(db.client.pool, async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY", []);
      return buildExportEntries(
        tx,
        userId,
        {
          kyc: new FieldCipher(config.dataProtection.kyc.keyring, "base64"),
          payoutDestination: new FieldCipher(
            config.dataProtection.payoutDestination.keyring,
            "base64url",
          ),
        },
        new Date(),
      );
    });
    const entry = entries.find((e) => e.name === "lifecycle-evidence.json");
    if (!entry) throw new Error("missing retained export");
    return {
      text: entry.data.toString("utf8"),
      data: JSON.parse(entry.data.toString("utf8")) as Record<string, Record<string, unknown>[]>,
    };
  }
  async function expire() {
    const at = (
      await db.client.query<{ at: Date }>(
        "SELECT paid_through+interval '1 second' AS at FROM weekly_subscriptions WHERE funded_account_id=$1",
        [fixture.fundedAccountId],
      )
    ).rows[0]!.at;
    await setDatabaseRiskClock(db, at);
    await processDueLifecycle(db.client.pool, fixture.lifecycleId);
  }
  it("includes owned durable clocks, holds, liquidation and exact rolling financial values", async () => {
    await expire();
    const { data, text } = await exported(fixture.userId);
    expect(data["lifecycles"]).toEqual([
      expect.objectContaining({ id: fixture.lifecycleId, version: expect.any(String) as string }),
    ]);
    expect(data["mappings"]).toContainEqual(
      expect.objectContaining({ trading_account_id: fixture.tradingAccountId }),
    );
    expect(data["holds"]).toContainEqual(
      expect.objectContaining({ reason: "SUBSCRIPTION_EXPIRY", status: "ACTIVE" }),
    );
    expect(data["liquidations"]).toContainEqual(
      expect.objectContaining({ cause: "SUBSCRIPTION_EXPIRY" }),
    );
    expect(data["obligations"]).toContainEqual(
      expect.objectContaining({ amount: "9.00000000", unit_price: "9.00000000" }),
    );
    expect(data["coverageGrants"]).toContainEqual(
      expect.objectContaining({ kind: "INITIAL", duration_seconds: "604800" }),
    );
    for (const forbidden of [
      "provider_metadata",
      "wallet_address_encrypted",
      "request_fingerprint",
      "lease_token",
      "attribution_evidence",
      "audit_event_id",
      "safe_note",
    ])
      expect(text).not.toContain(`"${forbidden}"`);
  });
  it("omits another subject's lifecycle and financial evidence", async () => {
    const other = randomUUID();
    await db.client.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,550009,'control@example.test','control@example.test','ACTIVE',clock_timestamp(),clock_timestamp())",
      [other],
    );
    const { data, text } = await exported(other);
    expect(Object.values(data).every((rows) => rows.length === 0)).toBe(true);
    expect(text).not.toContain(fixture.lifecycleId);
    expect(text).not.toContain(fixture.tradingAccountId);
  });
  it("an approved SQL erasure anonymizes the person while preserving populated rolling foreign keys", async () => {
    await expire();
    const before = (await exported(fixture.userId)).text;
    const request = randomUUID();
    // Bounded database FK regression: the existing approved-request guard remains in force.
    await db.client.query(
      `INSERT INTO data_erasure_requests(id,user_id,requested_by,status,requested_at,reviewed_by_admin_id,review_reason,reviewed_at,updated_at)
      VALUES($1,$2,'TRADER','APPROVED',clock_timestamp(),$3,'Identity reviewed for retained-data FK regression',clock_timestamp(),clock_timestamp())`,
      [request, fixture.userId, fixture.reviewerId],
    );
    await db.client.query("SELECT public.erase_data_subject($1,$2,$3)", [
      fixture.userId,
      request,
      fixture.approverId,
    ]);
    expect(
      (
        await db.client.query<{ status: string }>("SELECT status FROM users WHERE id=$1", [
          fixture.userId,
        ])
      ).rows[0]!.status,
    ).toBe("ERASED");
    expect((await exported(fixture.userId)).text).toBe(before);
    expect(
      (
        await db.client.query("SELECT id FROM trading_accounts WHERE id=$1", [
          fixture.tradingAccountId,
        ])
      ).rowCount,
    ).toBe(1);
  });
  it("erasing an affiliate preserves immutable commission evidence and exports it identically", async () => {
    const at = new Date("2026-11-03T12:00:00.000Z");
    await setDatabaseRiskClock(db, at);
    const affiliate = await seedAffiliate(db, at, `ERASE${randomUUID().slice(0, 6)}`);
    const buyer = await seedUser(db, at);
    const period = (
      await withTransaction(db.client.pool, (t) =>
        new AffiliateAttributionService().recordCode(t, {
          buyerUserId: buyer,
          code: affiliate.code,
          source: "CHECKOUT",
        }),
      )
    ).period;
    const seeded = await seedRollingObligation(db, {
      userId: buyer,
      at,
      weeks: 1,
      unitPrice: "200.00000000",
      category: "FIRST_PURCHASE",
      attribution: { periodId: period.id, codeId: affiliate.codeId },
    });
    await withTransaction(db.client.pool, (t) =>
      new AffiliateCommissionService().recognizeInTransaction(t, {
        payment: { id: seeded.paymentId },
        obligation: { id: seeded.obligationId },
        now: at,
        ledgerReceiptId: null,
      }),
    );
    const before = await exported(affiliate.userId);
    expect(before.data["commissions"]).toEqual([
      expect.objectContaining({
        basis: "200.00000000",
        commission_amount: "80.00000000",
        effective_rate: "40.00000000",
      }),
    ]);
    expect(before.data["affiliateProgress"]).toHaveLength(1);
    const request = randomUUID();
    await db.client.query(
      `INSERT INTO data_erasure_requests(id,user_id,requested_by,status,requested_at,reviewed_by_admin_id,review_reason,reviewed_at,updated_at)
      VALUES($1,$2,'TRADER','APPROVED',clock_timestamp(),$3,'Identity reviewed for affiliate retained-data regression',clock_timestamp(),clock_timestamp())`,
      [request, affiliate.userId, fixture.reviewerId],
    );
    await db.client.query("SELECT public.erase_data_subject($1,$2,$3)", [
      affiliate.userId,
      request,
      fixture.approverId,
    ]);
    expect(
      (
        await db.client.query<{ status: string }>("SELECT status FROM users WHERE id=$1", [
          affiliate.userId,
        ])
      ).rows[0]!.status,
    ).toBe("ERASED");
    expect(
      (
        await db.client.query("SELECT id FROM affiliate_commission_events WHERE affiliate_id=$1", [
          affiliate.affiliateId,
        ])
      ).rowCount,
    ).toBe(1);
    expect(
      (
        await db.client.query<{ recognized: string }>(
          "SELECT commission_recognized::text AS recognized FROM affiliate_renewal_progress WHERE affiliate_id=$1",
          [affiliate.affiliateId],
        )
      ).rows[0]!.recognized,
    ).toBe("80.00000000");
    expect((await exported(affiliate.userId)).text).toBe(before.text);
  });
});
