/**
 * V42, V43, V44 (integration half) and the version-coherence half of V46: versioned overrides, the
 * D18 category policy, D10 discounts, issuance resolution and the read-only quote preview, on a real
 * PostgreSQL schema (design 4.3, 6, 7.1). Nothing here has a default value: every configuration is
 * supplied by the test, exactly as an Admin would.
 */
import { withTransaction } from "@propfirm/database";
import { setDatabaseRiskClock, type IsolatedTestDatabase } from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AffiliateAttributionService } from "./affiliate-attribution-service.js";
import { AffiliateCategoryPolicyService } from "./affiliate-category-policy-service.js";
import { AffiliateCommissionService } from "./affiliate-commission-service.js";
import {
  AffiliateDiscountService,
  type DiscountFields,
  type DiscountVersionView,
} from "./affiliate-discount-service.js";
import { AffiliateOverrideService } from "./affiliate-override-service.js";
import { AffiliatePricingService } from "./affiliate-pricing-service.js";
import { SubscriptionPriceService } from "../billing/subscription-price-service.js";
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
const FROM = new Date("2026-01-01T00:00:00.000Z");

const baseFields = (overrides: DiscountFields = {}): DiscountFields => ({
  discountType: "PERCENTAGE",
  value: "10",
  capKind: "NONE",
  validFrom: FROM,
  eligiblePlans: ["ONE_STEP"],
  eligibleSizes: ["10000"],
  eligiblePurposes: ["PURCHASE", "RENEWAL", "REACTIVATION"],
  ...overrides,
});

describe("affiliate configuration (V42, V43, V44)", () => {
  let db: IsolatedTestDatabase;
  let admin: SeededAdmin;
  let overrides: AffiliateOverrideService;
  let policies: AffiliateCategoryPolicyService;
  let discounts: AffiliateDiscountService;
  let pricing: AffiliatePricingService;
  let prices: SubscriptionPriceService;
  let affiliate: SeededAffiliate;
  const attribution = new AffiliateAttributionService();
  const commission = new AffiliateCommissionService();
  let serial = 0;

  const tx = <T>(operation: Parameters<typeof withTransaction<T>>[1]) =>
    withTransaction(db.client.pool, operation);
  const audited = async (action: string) => ({
    adminId: admin.adminId,
    auditEventId: await admin.audit(action),
  });

  async function freshCode(): Promise<SeededAffiliate> {
    serial += 1;
    return seedAffiliate(db, T0, `CONF${serial}X`);
  }

  /** Disables whatever is ACTIVE in the scope, then drafts and activates `fields` (the Admin flow). */
  async function activateDiscount(
    scope: "GLOBAL" | "CODE",
    codeId: string | null,
    fields: DiscountFields,
  ): Promise<DiscountVersionView> {
    const versions = await discounts.list(scope, codeId);
    const active = versions.find((version) => version.status === "ACTIVE");
    if (active !== undefined) await discounts.disable(await audited("discount.disable"), active.id);
    const draft = await discounts.createDraft(
      { adminId: admin.adminId },
      {
        scope,
        affiliateCodeId: codeId,
        fields,
        reason: "configuration test",
        expectedLatestVersion: versions[0]?.versionNumber ?? 0,
      },
    );
    return discounts.activate(await audited("discount.activate"), draft.id, {
      expectedActiveVersion: null,
    });
  }

  const resolve = (
    input: Partial<{
      code: string | null;
      plan: string;
      size: string;
      purpose: "PURCHASE" | "RENEWAL" | "REACTIVATION";
      gross: string;
      now: Date;
    }> = {},
  ) =>
    tx((t) =>
      discounts.resolveForIssuance(t, {
        affiliateCodeId: input.code === undefined ? affiliate.codeId : input.code,
        plan: input.plan ?? "ONE_STEP",
        size: input.size ?? "10000",
        purpose: input.purpose ?? "PURCHASE",
        gross: input.gross ?? "14.99000000",
        now: input.now ?? T0,
      }),
    );

  beforeAll(async () => {
    db = await openFactoryDatabase();
    await setDatabaseRiskClock(db, T0);
    admin = await seedAdmin(db, T0);
    overrides = new AffiliateOverrideService(db.client);
    policies = new AffiliateCategoryPolicyService(db.client);
    discounts = new AffiliateDiscountService(db.client);
    pricing = new AffiliatePricingService(db.client);
    prices = new SubscriptionPriceService(db.client);
    affiliate = await seedAffiliate(db, T0, "CONFIG1X");
  }, 60_000);
  afterAll(async () => {
    await db.close();
    await db.destroy();
  });

  // ------------------------------------------------------------------ overrides (V42)

  describe("commission overrides", () => {
    it("accepts 0 and 100 inclusive and refuses 100.00000001, -0.00000001 and malformed rates", async () => {
      const a = await freshCode();
      const set = async (ratePct: string | null, expectedVersion: number) =>
        overrides.set(await audited("override.set"), {
          affiliateCodeId: a.codeId,
          ratePct,
          reason: "boundary rates",
          expectedVersion,
        });
      expect(await set("0", 0)).toMatchObject({
        versionNumber: 1,
        ratePct: "0.00000000",
        active: true,
      });
      expect(await set("100", 1)).toMatchObject({ versionNumber: 2, ratePct: "100.00000000" });
      expect(await set("0.00000001", 2)).toMatchObject({ versionNumber: 3, ratePct: "0.00000001" });
      expect(await set("99.99999999", 3)).toMatchObject({ versionNumber: 4 });
      for (const bad of [
        "100.00000001",
        "-0.00000001",
        "-1",
        "101",
        "0.123456789",
        "abc",
        "",
        "NaN",
        "1e2",
      ]) {
        await expect(set(bad, 4), bad).rejects.toMatchObject({ code: "OVERRIDE_RATE_INVALID" });
      }
      expect((await overrides.history(a.codeId)).map((row) => row.versionNumber)).toEqual([
        4, 3, 2, 1,
      ]);
    });

    it("set, edit, disable and restore are versions; stale versions, unknown codes and short reasons are refused", async () => {
      const a = await freshCode();
      const run = async (
        ratePct: string | null,
        expectedVersion: number,
        reason = "version flow",
      ) =>
        overrides.set(await audited("override.flow"), {
          affiliateCodeId: a.codeId,
          ratePct,
          reason,
          expectedVersion,
        });
      const v1 = await run("12.5", 0);
      const v2 = await run("15", 1);
      const v3 = await run(null, 2);
      expect(v3).toMatchObject({ versionNumber: 3, active: false, ratePct: null });
      const v4 = await run("15", 3);
      expect([v1.versionNumber, v2.versionNumber, v4.versionNumber]).toEqual([1, 2, 4]);
      expect(await overrides.current(a.codeId)).toMatchObject({ id: v4.id, active: true });
      const history = await overrides.history(a.codeId);
      expect(history.filter((row) => row.supersededAt === null)).toHaveLength(1);
      expect(history.every((row) => row.source === "ADMIN" && row.auditEventId !== null)).toBe(
        true,
      );

      await expect(run("20", 3)).rejects.toMatchObject({ code: "OVERRIDE_VERSION_CONFLICT" });
      await expect(run("20", 0)).rejects.toMatchObject({ code: "OVERRIDE_VERSION_CONFLICT" });
      await expect(run("20", 4, "no")).rejects.toMatchObject({ code: "OVERRIDE_REASON_INVALID" });
      await expect(
        overrides.set(await audited("override.unknown"), {
          affiliateCodeId: "00000000-0000-4000-8000-0000000000aa",
          ratePct: "5",
          reason: "unknown code",
          expectedVersion: 0,
        }),
      ).rejects.toMatchObject({ code: "OVERRIDE_CODE_NOT_FOUND" });
      expect((await overrides.history(a.codeId)).length).toBe(4);
    });

    it("a later edit never touches an issued obligation: the captured version (or NONE) stays", async () => {
      const a = await freshCode();
      const buyer = await seedUser(db, T0);
      const period = (
        await tx((t) =>
          attribution.recordCode(t, { buyerUserId: buyer, code: a.code, source: "CHECKOUT" }),
        )
      ).period;
      const capture = () =>
        tx((t) =>
          commission.captureAtIssuance(t, {
            attribution: { id: period.id, affiliateId: a.affiliateId, affiliateCodeId: a.codeId },
            scope: "EVALUATION",
            category: "ORDINARY_RENEWAL",
            weeks: 1,
            now: T0,
          }),
        );
      const noneYet = await capture();
      expect(noneYet).toMatchObject({
        overrideState: "NONE",
        overrideVersionId: null,
        overrideRate: null,
      });
      const issuedNone = await seedRollingObligation(db, {
        userId: buyer,
        at: T0,
        weeks: 1,
        category: "ORDINARY_RENEWAL",
        attribution: { periodId: period.id, codeId: a.codeId },
      });

      const v1 = await overrides.set(await audited("override.set"), {
        affiliateCodeId: a.codeId,
        ratePct: "20",
        reason: "first override",
        expectedVersion: 0,
      });
      const captured = await capture();
      expect(captured).toMatchObject({
        overrideState: "APPLIED",
        overrideVersionId: v1.id,
        overrideRate: "20.00000000",
      });
      const issuedV1 = await seedRollingObligation(db, {
        userId: buyer,
        at: T0,
        weeks: 1,
        category: "ORDINARY_RENEWAL",
        attribution: { periodId: period.id, codeId: a.codeId },
        override: { versionId: v1.id, rate: "20.00000000" },
      });

      await overrides.set(await audited("override.edit"), {
        affiliateCodeId: a.codeId,
        ratePct: "30",
        reason: "edit after issue",
        expectedVersion: 1,
      });
      await overrides.set(await audited("override.disable"), {
        affiliateCodeId: a.codeId,
        ratePct: null,
        reason: "disable after issue",
        expectedVersion: 2,
      });
      expect(await capture()).toMatchObject({ overrideState: "NONE" });
      const rows = await db.client.query<{
        id: string;
        override_state: string;
        override_version_id: string | null;
        override_rate: string | null;
      }>(
        "SELECT id, override_state, override_version_id, override_rate::text FROM billing_obligations WHERE id = ANY($1::uuid[])",
        [[issuedNone.obligationId, issuedV1.obligationId]],
      );
      const byId = new Map(rows.rows.map((row) => [row.id, row]));
      expect(byId.get(issuedNone.obligationId)).toMatchObject({
        override_state: "NONE",
        override_version_id: null,
        override_rate: null,
      });
      expect(byId.get(issuedV1.obligationId)).toMatchObject({
        override_state: "APPLIED",
        override_version_id: v1.id,
        override_rate: "20.00000000",
      });

      // Protected categories are not addressable: a first purchase captures no override at all.
      expect(
        await tx((t) =>
          commission.captureAtIssuance(t, {
            attribution: { id: period.id, affiliateId: a.affiliateId, affiliateCodeId: a.codeId },
            scope: "EVALUATION",
            category: "FIRST_PURCHASE",
            weeks: 1,
            now: T0,
          }),
        ),
      ).toMatchObject({ overrideState: "NONE" });
      const categoryCheck = await db.client
        .query(
          `INSERT INTO affiliate_commission_overrides(id,affiliate_code_id,category,version_number,active,rate_pct,effective_from,reason,source,created_by_admin_id,audit_event_id,created_at)
         VALUES (gen_random_uuid(),$1,'FIRST_PURCHASE',1,true,10,$2,'protected category','ADMIN',$3,$4,$2)`,
          [a.codeId, T0, admin.adminId, await admin.audit("override.protected")],
        )
        .then(
          () => null,
          (error: { code?: string }) => error.code,
        );
      expect(categoryCheck).toBe("23514");
    });

    it("RACE-8: an override edit and an issuance serialize on the code row and the issuance sees one coherent version", async () => {
      const a = await freshCode();
      const buyer = await seedUser(db, T0);
      const period = (
        await tx((t) =>
          attribution.recordCode(t, { buyerUserId: buyer, code: a.code, source: "CHECKOUT" }),
        )
      ).period;
      const v1 = await overrides.set(await audited("override.set"), {
        affiliateCodeId: a.codeId,
        ratePct: "10",
        reason: "before the race",
        expectedVersion: 0,
      });
      // An edit is in flight: it holds the code row exclusively, then supersedes and inserts version 2.
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let held!: () => void;
      const acquired = new Promise<void>((resolve) => {
        held = resolve;
      });
      const auditId = await admin.audit("override.inflight");
      const edit = tx(async (t) => {
        await t.query("SELECT id FROM affiliate_codes WHERE id=$1 FOR UPDATE", [a.codeId]);
        held();
        await gate;
        await t.query(
          "UPDATE affiliate_commission_overrides SET superseded_at=public.prop_venturas_risk_now() WHERE id=$1",
          [v1.id],
        );
        await t.query(
          `INSERT INTO affiliate_commission_overrides(id,affiliate_code_id,category,version_number,active,rate_pct,effective_from,reason,source,created_by_admin_id,audit_event_id,created_at)
           VALUES (gen_random_uuid(),$1,'ORDINARY_RENEWAL',2,true,25,public.prop_venturas_risk_now(),'in flight edit','ADMIN',$2,$3,public.prop_venturas_risk_now())`,
          [a.codeId, admin.adminId, auditId],
        );
      });
      await acquired;
      let issuerPid = 0;
      const issuance = tx(async (t) => {
        issuerPid = Number(
          (await t.query<{ pid: number }>("SELECT pg_backend_pid() AS pid", [])).rows[0]?.pid,
        );
        return commission.captureAtIssuance(t, {
          attribution: { id: period.id, affiliateId: a.affiliateId, affiliateCodeId: a.codeId },
          scope: "EVALUATION",
          category: "ORDINARY_RENEWAL",
          weeks: 1,
          now: T0,
        });
      });
      const deadline = Date.now() + 5000;
      let waiting = false;
      while (!waiting && Date.now() < deadline) {
        if (issuerPid !== 0) {
          waiting =
            (
              await db.client.query(
                "SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND wait_event_type='Lock' AND state='active'",
                [issuerPid],
              )
            ).rowCount === 1;
        }
        if (!waiting) await new Promise((resolve) => setImmediate(resolve));
      }
      expect(waiting).toBe(true);
      release();
      await edit;
      // The issuance that waited sees the committed version 2, never the superseded version 1 or NONE.
      expect(await issuance).toMatchObject({
        overrideState: "APPLIED",
        overrideRate: "25.00000000",
      });
    });
  });

  // ------------------------------------------------------------------ category policy (V42, D18)

  describe("D18 category policy", () => {
    it("draft, preview, activate, supersede and history; every value may stay unset", async () => {
      expect(await policies.active()).toBeNull();
      const empty = await policies.createDraft(
        { adminId: admin.adminId },
        { values: {}, reason: "nothing decided yet", expectedLatestVersion: 0 },
      );
      expect(empty).toMatchObject({
        versionNumber: 1,
        status: "DRAFT",
        reactivationCountsTowardRenewals: null,
      });
      const preview = await policies.preview(empty.id);
      expect(preview.closedGates).toEqual(["G2:2w", "G2:3w", "G2:4w", "G3", "G4"]);
      const first = await policies.activate(await audited("policy.activate"), empty.id, {
        expectedActiveVersion: null,
      });
      expect(first).toMatchObject({ status: "ACTIVE", activatedByAdminId: admin.adminId });
      expect(first.activationAuditEventId).not.toBeNull();

      const second = await policies.createDraft(
        { adminId: admin.adminId },
        {
          values: {
            multiweekFirstPurchaseAllocation: {
              "2": [
                { category: "FIRST_PURCHASE", weeks: 1 },
                { category: "ORDINARY_RENEWAL", weeks: 1 },
              ],
              "3": [{ category: "FIRST_PURCHASE", weeks: 3 }],
            },
            reactivationCountsTowardRenewals: true,
            firstFundedActivationCategory: "FIRST_PURCHASE",
          },
          reason: "founder decision recorded",
          expectedLatestVersion: 1,
        },
      );
      expect((await policies.preview(second.id)).closedGates).toEqual(["G2:4w"]);
      await expect(
        policies.createDraft(
          { adminId: admin.adminId },
          { values: {}, reason: "stale numbering", expectedLatestVersion: 1 },
        ),
      ).rejects.toMatchObject({ code: "CATEGORY_POLICY_VERSION_CONFLICT" });
      await expect(
        policies.activate(await audited("policy.activate"), second.id, {
          expectedActiveVersion: 7,
        }),
      ).rejects.toMatchObject({ code: "CATEGORY_POLICY_VERSION_CONFLICT" });
      const activated = await policies.activate(await audited("policy.activate"), second.id, {
        expectedActiveVersion: 1,
      });
      expect(activated.status).toBe("ACTIVE");
      const history = await policies.history();
      expect(history.map((row) => [row.versionNumber, row.status])).toEqual([
        [2, "ACTIVE"],
        [1, "SUPERSEDED"],
      ]);
      expect((await policies.active())?.id).toBe(second.id);

      // ACTIVE and SUPERSEDED content is immutable (service and database guard).
      await expect(
        policies.updateDraft({ adminId: admin.adminId }, second.id, {
          values: { reactivationCountsTowardRenewals: false },
        }),
      ).rejects.toMatchObject({ code: "CATEGORY_POLICY_NOT_DRAFT" });
      await expect(
        db.client.query(
          "UPDATE affiliate_category_policy_versions SET reactivation_counts_toward_renewals=false WHERE id=$1",
          [second.id],
        ),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        policies.activate(await audited("policy.reactivate"), first.id, {
          expectedActiveVersion: 2,
        }),
      ).rejects.toMatchObject({ code: "CATEGORY_POLICY_NOT_DRAFT" });
    });

    it("a draft is editable; invalid allocations are refused; an existing capture keeps its version", async () => {
      const latest = (await policies.history())[0]?.versionNumber ?? 0;
      const draft = await policies.createDraft(
        { adminId: admin.adminId },
        {
          values: { reactivationCountsTowardRenewals: false },
          reason: "editable draft",
          expectedLatestVersion: latest,
        },
      );
      const edited = await policies.updateDraft({ adminId: admin.adminId }, draft.id, {
        values: {
          reactivationCountsTowardRenewals: null,
          firstFundedActivationCategory: "ORDINARY_RENEWAL",
        },
        reason: "edited draft",
      });
      expect(edited).toMatchObject({
        reactivationCountsTowardRenewals: null,
        firstFundedActivationCategory: "ORDINARY_RENEWAL",
        status: "DRAFT",
      });
      const parts = (...weeks: number[]) =>
        weeks.map((w) => ({ category: "ORDINARY_RENEWAL", weeks: w }));
      const invalid: Record<string, unknown>[] = [
        { "1": parts(1) },
        { "2": parts(1) },
        { "2": [{ category: "REACTIVATION", weeks: 2 }] },
        { "2": [{ category: "FIRST_PURCHASE", weeks: 2, extra: true }] },
        { "2": [] },
        { two: parts(2) },
        {
          "2": [
            { category: "FIRST_PURCHASE", weeks: 0.5 },
            { category: "ORDINARY_RENEWAL", weeks: 1.5 },
          ],
        },
      ];
      for (const allocation of invalid) {
        await expect(
          policies.updateDraft({ adminId: admin.adminId }, draft.id, {
            values: { multiweekFirstPurchaseAllocation: allocation },
          }),
          JSON.stringify(allocation),
        ).rejects.toMatchObject({ code: "CATEGORY_POLICY_INPUT_INVALID" });
      }
      await expect(
        policies.updateDraft({ adminId: admin.adminId }, draft.id, {
          values: { firstFundedActivationCategory: "FIRST_PURCHASE_MULTIWEEK" as never },
        }),
      ).rejects.toMatchObject({ code: "CATEGORY_POLICY_INPUT_INVALID" });

      // Activating a later version never reclassifies what an issued obligation already captured.
      const activeBefore = await policies.active();
      const buyer = await seedUser(db, T0);
      const a = await freshCode();
      const period = (
        await tx((t) =>
          attribution.recordCode(t, { buyerUserId: buyer, code: a.code, source: "CHECKOUT" }),
        )
      ).period;
      const issued = await seedRollingObligation(db, {
        userId: buyer,
        at: T0,
        weeks: 1,
        category: "REACTIVATION",
        attribution: { periodId: period.id, codeId: a.codeId },
        categoryPolicyVersionId: activeBefore?.id ?? null,
      });
      await policies.activate(await audited("policy.activate"), draft.id, {
        expectedActiveVersion: activeBefore?.versionNumber ?? null,
      });
      const row = await db.client.query<{ category_policy_version_id: string }>(
        "SELECT category_policy_version_id FROM billing_obligations WHERE id=$1",
        [issued.obligationId],
      );
      expect(row.rows[0]?.category_policy_version_id).toBe(activeBefore?.id);
    });
  });

  // ------------------------------------------------------------------ discounts (V43, V44)

  describe("D10 discounts", () => {
    it("a draft with a missing field can never activate, and the refusal names the field (every field)", async () => {
      const required: [keyof DiscountFields, string][] = [
        ["discountType", "discountType"],
        ["value", "value"],
        ["capKind", "capKind"],
        ["validFrom", "validFrom"],
        ["eligiblePlans", "eligiblePlans"],
        ["eligibleSizes", "eligibleSizes"],
        ["eligiblePurposes", "eligiblePurposes"],
      ];
      for (const [field, expected] of required) {
        const fields = { ...baseFields() } as Record<string, unknown>;
        delete fields[field];
        const code = await freshCode();
        const draft = await discounts.createDraft(
          { adminId: admin.adminId },
          {
            scope: "CODE",
            affiliateCodeId: code.codeId,
            fields,
            reason: `missing ${field}`,
            expectedLatestVersion: 0,
          },
        );
        await expect(
          discounts.activate(await audited("discount.activate"), draft.id, {
            expectedActiveVersion: null,
          }),
          field,
        ).rejects.toMatchObject({ code: "DISCOUNT_DRAFT_INCOMPLETE", missing: [expected] });
        expect((await discounts.get(draft.id))?.status).toBe("DRAFT");
      }
      // USD_MAX without its cap is incomplete too.
      const code = await freshCode();
      const capless = await discounts.createDraft(
        { adminId: admin.adminId },
        {
          scope: "CODE",
          affiliateCodeId: code.codeId,
          fields: baseFields({ capKind: "USD_MAX" }),
          reason: "cap missing",
          expectedLatestVersion: 0,
        },
      );
      await expect(
        discounts.activate(await audited("discount.activate"), capless.id, {
          expectedActiveVersion: null,
        }),
      ).rejects.toMatchObject({ code: "DISCOUNT_DRAFT_INCOMPLETE", missing: ["capUsd"] });
      // An incomplete draft is never a candidate at issuance (G1).
      expect(await resolve({ code: code.codeId })).toMatchObject({
        source: "NONE",
        discount: "0.00000000",
        net: "14.99000000",
      });
    });

    it("refuses contradictory values and any discount that reaches the price (no free product)", async () => {
      const attempt = async (fields: DiscountFields) => {
        const code = await freshCode();
        const draft = await discounts.createDraft(
          { adminId: admin.adminId },
          {
            scope: "CODE",
            affiliateCodeId: code.codeId,
            fields,
            reason: "validation case",
            expectedLatestVersion: 0,
          },
        );
        return discounts.activate(await audited("discount.activate"), draft.id, {
          expectedActiveVersion: null,
        });
      };
      await expect(attempt(baseFields({ value: "101" }))).rejects.toMatchObject({
        code: "DISCOUNT_INPUT_INVALID",
      });
      await expect(
        attempt(baseFields({ discountType: "FIXED", value: "2", capKind: "USD_MAX", capUsd: "1" })),
      ).rejects.toMatchObject({ code: "DISCOUNT_INPUT_INVALID" });
      await expect(attempt(baseFields({ validUntil: FROM }))).rejects.toMatchObject({
        code: "DISCOUNT_INPUT_INVALID",
      });
      await expect(attempt(baseFields({ capKind: "NONE", capUsd: "5" }))).rejects.toMatchObject({
        code: "DISCOUNT_INPUT_INVALID",
      });
      // 100% and a fixed amount equal to or above the One-Step 10K unit price (14.99) make it free: unsafe.
      await expect(attempt(baseFields({ value: "100" }))).rejects.toMatchObject({
        code: "DISCOUNT_CONFIG_UNSAFE",
      });
      await expect(
        attempt(baseFields({ discountType: "FIXED", value: "14.99" })),
      ).rejects.toMatchObject({ code: "DISCOUNT_CONFIG_UNSAFE" });
      await expect(
        attempt(baseFields({ discountType: "FIXED", value: "20" })),
      ).rejects.toMatchObject({ code: "DISCOUNT_CONFIG_UNSAFE" });
      // Safe on every eligible size: 14.98 is below the lowest eligible unit price (14.99).
      expect(
        await attempt(
          baseFields({ discountType: "FIXED", value: "14.98", eligibleSizes: ["10000", "25000"] }),
        ),
      ).toMatchObject({ status: "ACTIVE" });
      // A cap makes 100% safe: the actual USD reduction is 5, below the price.
      expect(
        await attempt(baseFields({ value: "100", capKind: "USD_MAX", capUsd: "5" })),
      ).toMatchObject({ status: "ACTIVE" });
    });

    it("GLOBAL versions: draft, edit, preview, activate, supersede, disable and history; stale numbers conflict", async () => {
      const versions = await discounts.list("GLOBAL", null);
      expect(versions).toHaveLength(0);
      const draft = await discounts.createDraft(
        { adminId: admin.adminId },
        {
          scope: "GLOBAL",
          affiliateCodeId: null,
          fields: baseFields({ value: "5" }),
          reason: "global v1",
          expectedLatestVersion: 0,
        },
      );
      expect(draft).toMatchObject({
        versionNumber: 1,
        status: "DRAFT",
        scope: "GLOBAL",
        affiliateCodeId: null,
      });
      const edited = await discounts.updateDraft({ adminId: admin.adminId }, draft.id, {
        fields: { value: "20", capKind: "USD_MAX", capUsd: "2" },
      });
      expect(edited).toMatchObject({
        value: "20.00000000",
        capKind: "USD_MAX",
        capUsd: "2.00000000",
      });
      const preview = await discounts.preview(draft.id, T0);
      expect(preview).toMatchObject({ complete: true });
      if (preview.complete) {
        expect(preview.unsafe).toHaveLength(0);
        expect(preview.lines).toHaveLength(3);
        // 20% of 14.99 = 2.998 -> capped at 2.00; net and commission basis follow.
        expect(preview.lines[0]).toMatchObject({
          listPrice: "14.99000000",
          candidateDiscount: "2.00000000",
          winningSource: "AFFILIATE_GLOBAL",
          net: "12.99000000",
          commissionBasis: "12.99000000",
        });
      }
      await expect(
        discounts.createDraft(
          { adminId: admin.adminId },
          {
            scope: "GLOBAL",
            affiliateCodeId: null,
            fields: {},
            reason: "stale numbering",
            expectedLatestVersion: 0,
          },
        ),
      ).rejects.toMatchObject({ code: "DISCOUNT_VERSION_CONFLICT" });
      await expect(
        discounts.activate(await audited("discount.activate"), draft.id, {
          expectedActiveVersion: 3,
        }),
      ).rejects.toMatchObject({ code: "DISCOUNT_VERSION_CONFLICT" });
      const v1 = await discounts.activate(await audited("discount.activate"), draft.id, {
        expectedActiveVersion: null,
      });
      expect(v1).toMatchObject({ status: "ACTIVE", activatedByAdminId: admin.adminId });
      expect(v1.activationAuditEventId).not.toBeNull();
      await expect(
        discounts.updateDraft({ adminId: admin.adminId }, v1.id, { fields: { value: "30" } }),
      ).rejects.toMatchObject({ code: "DISCOUNT_NOT_DRAFT" });

      const next = await discounts.createDraft(
        { adminId: admin.adminId },
        {
          scope: "GLOBAL",
          affiliateCodeId: null,
          fields: baseFields({ value: "8" }),
          reason: "global v2",
          expectedLatestVersion: 1,
        },
      );
      const v2 = await discounts.activate(await audited("discount.activate"), next.id, {
        expectedActiveVersion: 1,
      });
      expect(v2.versionNumber).toBe(2);
      expect((await discounts.get(v1.id))?.status).toBe("SUPERSEDED");
      const disabled = await discounts.disable(await audited("discount.disable"), v2.id);
      expect(disabled.status).toBe("DISABLED");
      await expect(
        discounts.disable(await audited("discount.disable"), v2.id),
      ).rejects.toMatchObject({ code: "DISCOUNT_NOT_ACTIVE" });
      expect(
        (await discounts.list("GLOBAL", null)).map((row) => [row.versionNumber, row.status]),
      ).toEqual([
        [2, "DISABLED"],
        [1, "SUPERSEDED"],
      ]);
      expect(await resolve({ code: null })).toMatchObject({ source: "NONE" });
      // The database guard: ACTIVE-or-later content cannot be edited behind the service.
      await expect(
        db.client.query("UPDATE affiliate_discount_versions SET value=99 WHERE id=$1", [v1.id]),
      ).rejects.toMatchObject({ code: "23514" });
    });

    it("V44 issuance: no active version means no discount; the higher USD wins; ties go to the code; no stacking", async () => {
      const code = await freshCode();
      const clean = async () => {
        const global = (await discounts.list("GLOBAL", null)).find(
          (row) => row.status === "ACTIVE",
        );
        if (global) await discounts.disable(await audited("discount.disable"), global.id);
      };
      await clean();
      expect(await resolve({ code: code.codeId })).toEqual({
        source: "NONE",
        versionId: null,
        discount: "0.00000000",
        net: "14.99000000",
      });

      const global = await activateDiscount("GLOBAL", null, baseFields({ value: "10" })); // 1.499
      expect(await resolve({ code: code.codeId })).toMatchObject({
        source: "AFFILIATE_GLOBAL",
        versionId: global.id,
        discount: "1.49900000",
        net: "13.49100000",
      });
      const fixedCode = await activateDiscount(
        "CODE",
        code.codeId,
        baseFields({ discountType: "FIXED", value: "2" }),
      );
      expect(await resolve({ code: code.codeId })).toMatchObject({
        source: "AFFILIATE_CODE",
        versionId: fixedCode.id,
        discount: "2.00000000",
        net: "12.99000000",
      });
      // §18.5 (ruling R5-1): a buyer without an attributed code gets no affiliate discount.
      expect(await resolve({ code: null })).toMatchObject({ source: "NONE" });
      // A FIXED code discount below the global percentage loses.
      await activateDiscount(
        "CODE",
        code.codeId,
        baseFields({ discountType: "FIXED", value: "1" }),
      );
      expect(await resolve({ code: code.codeId })).toMatchObject({
        source: "AFFILIATE_GLOBAL",
        discount: "1.49900000",
      });
      // Equal USD outcome: the code version wins the documented tie-break (OI-6).
      const tie = await activateDiscount(
        "CODE",
        code.codeId,
        baseFields({ discountType: "FIXED", value: "1.499" }),
      );
      expect(await resolve({ code: code.codeId })).toMatchObject({
        source: "AFFILIATE_CODE",
        versionId: tie.id,
        discount: "1.49900000",
      });
      // The cap applies before the comparison: 50% capped at 1.00 loses to the 1.499 code discount, never stacks.
      await activateDiscount(
        "GLOBAL",
        null,
        baseFields({ value: "50", capKind: "USD_MAX", capUsd: "1" }),
      );
      expect(await resolve({ code: code.codeId })).toMatchObject({
        source: "AFFILIATE_CODE",
        discount: "1.49900000",
        net: "13.49100000",
      });
      await clean();
    });

    it("eligibility: plan, size, purpose and the valid window decide the candidate", async () => {
      const code = await freshCode();
      await activateDiscount(
        "CODE",
        code.codeId,
        baseFields({
          eligiblePlans: ["ONE_STEP"],
          eligibleSizes: ["10000"],
          eligiblePurposes: ["RENEWAL"],
          validFrom: new Date("2026-11-01T00:00:00Z"),
          validUntil: new Date("2026-12-01T00:00:00Z"),
        }),
      );
      const at = (overrides: Parameters<typeof resolve>[0]) =>
        resolve({ code: code.codeId, purpose: "RENEWAL", ...overrides });
      expect((await at({})).source).toBe("AFFILIATE_CODE");
      expect((await at({ purpose: "PURCHASE" })).source).toBe("NONE");
      expect((await at({ plan: "TWO_STEP", gross: "11.99000000" })).source).toBe("NONE");
      expect((await at({ size: "25000", gross: "29.99000000" })).source).toBe("NONE");
      expect((await at({ now: new Date("2026-10-31T23:59:59Z") })).source).toBe("NONE");
      expect((await at({ now: new Date("2026-12-01T00:00:00Z") })).source).toBe("NONE");
      expect((await at({ now: new Date("2026-11-30T23:59:59Z") })).source).toBe("AFFILIATE_CODE");
    });

    it("an ACTIVE version that becomes invalid refuses issuance (DISCOUNT_CONFIG_INVALID) and never falls back", async () => {
      const code = await freshCode();
      await activateDiscount(
        "CODE",
        code.codeId,
        baseFields({
          discountType: "FIXED",
          value: "5",
          eligiblePlans: ["TWO_STEP"],
          eligibleSizes: ["200000"],
          eligiblePurposes: ["PURCHASE"],
        }),
      );
      const ok = await resolve({
        code: code.codeId,
        plan: "TWO_STEP",
        size: "200000",
        gross: "95.99000000",
      });
      expect(ok).toMatchObject({ source: "AFFILIATE_CODE", discount: "5.00000000" });
      // A later price publication below the discount makes the active version unsafe at issuance.
      await prices.publish(admin.adminId, {
        plan: "TWO_STEP",
        size: "200000",
        unitPrice: "4",
        reason: "price cut test",
        expectedVersion: 1,
      });
      await expect(
        resolve({ code: code.codeId, plan: "TWO_STEP", size: "200000", gross: "4.00000000" }),
      ).rejects.toMatchObject({ code: "DISCOUNT_CONFIG_INVALID" });
    });

    it("RACE-9: a discount activation and an issuance serialize; the issuing read waits (lock wait proven) and sees the activation", async () => {
      const code = await freshCode();
      const draft = await discounts.createDraft(
        { adminId: admin.adminId },
        {
          scope: "CODE",
          affiliateCodeId: code.codeId,
          fields: baseFields({ value: "10" }),
          reason: "race nine",
          expectedLatestVersion: 0,
        },
      );
      // The activation transaction is in flight: it holds the code row exclusively.
      let release!: () => void;
      const gate = new Promise<void>((resolveGate) => {
        release = resolveGate;
      });
      let held!: () => void;
      const acquired = new Promise<void>((resolveHeld) => {
        held = resolveHeld;
      });
      const auditId = await admin.audit("discount.inflight");
      const activation = tx(async (t) => {
        await t.query("SELECT id FROM affiliate_codes WHERE id=$1 FOR UPDATE", [code.codeId]);
        held();
        await gate;
        await t.query(
          `UPDATE affiliate_discount_versions SET status='ACTIVE', activated_at=public.prop_venturas_risk_now(), activated_by_admin_id=$2, activation_audit_event_id=$3 WHERE id=$1`,
          [draft.id, admin.adminId, auditId],
        );
      });
      await acquired;
      let pid = 0;
      const issuance = tx(async (t) => {
        pid = Number(
          (await t.query<{ pid: number }>("SELECT pg_backend_pid() AS pid", [])).rows[0]?.pid,
        );
        return discounts.resolveForIssuance(t, {
          affiliateCodeId: code.codeId,
          plan: "ONE_STEP",
          size: "10000",
          purpose: "PURCHASE",
          gross: "14.99000000",
          now: T0,
        });
      });
      const deadline = Date.now() + 5000;
      let waiting = false;
      while (!waiting && Date.now() < deadline) {
        if (pid !== 0)
          waiting =
            (
              await db.client.query(
                "SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND wait_event_type='Lock' AND state='active'",
                [pid],
              )
            ).rowCount === 1;
        if (!waiting) await new Promise((resolveTick) => setImmediate(resolveTick));
      }
      expect(waiting).toBe(true);
      release();
      await activation;
      expect(await issuance).toMatchObject({
        source: "AFFILIATE_CODE",
        versionId: draft.id,
        discount: "1.49900000",
      });
    });

    it("redemptions: RESERVED to COMMITTED with the payment (idempotent), or RELEASED; never both", async () => {
      const code = await freshCode();
      const version = await activateDiscount(
        "CODE",
        code.codeId,
        baseFields({ discountType: "FIXED", value: "2" }),
      );
      const buyer = await seedUser(db, T0);
      const first = await seedRollingObligation(db, {
        userId: buyer,
        at: T0,
        weeks: 1,
        category: "ORDINARY_RENEWAL",
        discount: { versionId: version.id, source: "AFFILIATE_CODE", amount: "2.00000000" },
      });
      const second = await seedRollingObligation(db, {
        userId: buyer,
        at: T0,
        weeks: 1,
        category: "ORDINARY_RENEWAL",
        discount: { versionId: version.id, source: "AFFILIATE_CODE", amount: "2.00000000" },
      });
      const committed = await tx((t) =>
        discounts.commitRedemption(t, {
          obligationId: first.obligationId,
          paymentId: first.paymentId,
          now: T0,
        }),
      );
      expect(committed).toEqual({ state: "COMMITTED", replayed: false });
      expect(
        await tx((t) =>
          discounts.commitRedemption(t, {
            obligationId: first.obligationId,
            paymentId: first.paymentId,
            now: T0,
          }),
        ),
      ).toEqual({ state: "COMMITTED", replayed: true });
      await expect(
        tx((t) =>
          discounts.commitRedemption(t, {
            obligationId: first.obligationId,
            paymentId: second.paymentId,
            now: T0,
          }),
        ),
      ).rejects.toMatchObject({ code: "DISCOUNT_REDEMPTION_CONFLICT" });
      expect(
        await tx((t) =>
          discounts.releaseRedemption(t, { obligationId: first.obligationId, now: T0 }),
        ),
      ).toEqual({ released: false });
      expect(
        await tx((t) =>
          discounts.releaseRedemption(t, { obligationId: second.obligationId, now: T0 }),
        ),
      ).toEqual({ released: true });
      await expect(
        tx((t) =>
          discounts.commitRedemption(t, {
            obligationId: second.obligationId,
            paymentId: second.paymentId,
            now: T0,
          }),
        ),
      ).rejects.toMatchObject({ code: "DISCOUNT_REDEMPTION_CONFLICT" });
      const states = await db.client.query<{ state: string; amount: string }>(
        "SELECT state, amount::text FROM affiliate_discount_redemptions WHERE obligation_id = ANY($1::uuid[]) ORDER BY state",
        [[first.obligationId, second.obligationId]],
      );
      expect(states.rows).toEqual([
        { state: "COMMITTED", amount: "2.00000000" },
        { state: "RELEASED", amount: "2.00000000" },
      ]);
    });
  });

  // ------------------------------------------------------------------ quote preview

  describe("quote preview", () => {
    it("quotes the published price x weeks, the bound discount, the net and the commission basis", async () => {
      const code = await freshCode();
      const none = await pricing.preview({
        plan: "ONE_STEP",
        size: "50000",
        weeks: 3,
        purpose: "RENEWAL",
        affiliateCodeId: null,
        now: T0,
      });
      expect(none).toMatchObject({
        unitPrice: "49.99000000",
        gross: "149.97000000",
        net: "149.97000000",
        commissionBasis: "149.97000000",
        priceVersion: 1,
      });
      expect(none.discount.source).toBe("NONE");
      await activateDiscount(
        "CODE",
        code.codeId,
        baseFields({ discountType: "FIXED", value: "10", eligibleSizes: ["50000"] }),
      );
      const quote = await pricing.preview({
        plan: "ONE_STEP",
        size: "50000",
        weeks: 3,
        purpose: "RENEWAL",
        affiliateCodeId: code.codeId,
        now: T0,
      });
      expect(quote).toMatchObject({
        gross: "149.97000000",
        net: "139.97000000",
        commissionBasis: "139.97000000",
      });
      expect(quote.discount).toMatchObject({ source: "AFFILIATE_CODE", discount: "10.00000000" });
      await expect(
        pricing.preview({
          plan: "ONE_STEP",
          size: "50000",
          weeks: 0,
          purpose: "RENEWAL",
          affiliateCodeId: null,
          now: T0,
        }),
      ).rejects.toBeDefined();
    });
  });
});
