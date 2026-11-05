/**
 * PV-ROLLING-MODEL-002 Phase 5 staging guard (`RBS-INERT-1`, design 1.2, 7.2, OI-10).
 *
 * `RollingBillingModule` and `AffiliateModule` (with every controller in them) exist and are tested
 * through their own hosts, but nothing live registers them: `WeeklyBillingService` stays the only
 * financial writer and `CommerceModule` wires `BillingRouter(WeeklyBillingService, null)`. Phase 9
 * deletes the first two cases in the same change that registers the modules and merges the pinned
 * staged routes below into `admin-audit-coverage.test.ts`.
 */
import "reflect-metadata";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from "@nestjs/common/constants.js";
import { describe, expect, it } from "vitest";
import { AppModule } from "./app.module.js";
import { AdminAffiliateController } from "./modules/affiliates/admin-affiliate.controller.js";
import { AffiliateModule } from "./modules/affiliates/affiliate.module.js";
import { AffiliateWithdrawalController } from "./modules/affiliates/affiliate-withdrawal.controller.js";
import { ADMIN_PERMISSIONS, ADMIN_REAUTH_SCOPES } from "./modules/auth/admin/index.js";
import {
  AdminRollingBillingController,
  AdminRollingCouponController,
  RollingBillingController,
} from "./modules/billing/rolling-billing.controller.js";
import { RollingBillingModule } from "./modules/billing/rolling-billing.module.js";
import {
  ADMIN_AUDIT_EXEMPT_METADATA,
  ADMIN_AUDIT_METADATA,
} from "./platform/audit/admin-audit.decorators.js";

const SRC = dirname(fileURLToPath(import.meta.url));
const read = (path: string) => readFileSync(join(SRC, path), "utf8");

type Constructor = abstract new (...args: never[]) => object;

const STAGED_CONTROLLERS = [
  AdminAffiliateController,
  AffiliateWithdrawalController,
  RollingBillingController,
  AdminRollingBillingController,
  AdminRollingCouponController,
] as const;

function sourceFiles(directory: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) {
      if (name !== "node_modules" && name !== "dist") out.push(...sourceFiles(path));
    } else if (name.endsWith(".ts") && !/\.(test|integration\.test)\.ts$/.test(name)) {
      out.push(path);
    }
  }
  return out;
}

function reachableControllers(root: Constructor): Set<unknown> {
  const seen = new Set<unknown>();
  const controllers = new Set<unknown>();
  const visit = (module: unknown): void => {
    const target = (module as { module?: unknown }).module ?? module;
    if (seen.has(target) || typeof target !== "function") return;
    seen.add(target);
    for (const controller of (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, target) ??
      []) as unknown[])
      controllers.add(controller);
    for (const imported of (Reflect.getMetadata(MODULE_METADATA.IMPORTS, target) ??
      []) as unknown[])
      visit(imported);
  };
  visit(root);
  return controllers;
}

const first = (path: unknown): string =>
  (Array.isArray(path) ? String(path[0] ?? "") : typeof path === "string" ? path : "").replace(
    /^\/+|\/+$/g,
    "",
  );

interface Route {
  readonly method: string;
  readonly path: string;
  readonly handler: string;
  readonly classification: string;
}

function routesOf(controller: Constructor): Route[] {
  const base = first(Reflect.getMetadata(PATH_METADATA, controller));
  const prototype = controller.prototype as Record<string, unknown>;
  const routes: Route[] = [];
  for (const name of Object.getOwnPropertyNames(prototype)) {
    const method = prototype[name];
    if (name === "constructor" || typeof method !== "function") continue;
    const verb = Reflect.getMetadata(METHOD_METADATA, method) as RequestMethod | undefined;
    if (verb === undefined) continue;
    const audit = Reflect.getMetadata(ADMIN_AUDIT_METADATA, method) as
      { action: string; targetType: string } | undefined;
    const exempt = Reflect.getMetadata(ADMIN_AUDIT_EXEMPT_METADATA, method) as string | undefined;
    routes.push({
      method: RequestMethod[verb] ?? "?",
      path: [base, first(Reflect.getMetadata(PATH_METADATA, method))]
        .filter((part) => part !== "")
        .join("/"),
      handler: `${controller.name}.${name}`,
      classification:
        audit !== undefined && exempt !== undefined
          ? "CONFLICT"
          : audit !== undefined
            ? `AUDITED ${audit.action} ${audit.targetType}`
            : exempt !== undefined
              ? "EXEMPT"
              : "NONE",
    });
  }
  return routes;
}

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** Inventory to merge into `admin-audit-coverage.test.ts` when Phase 9 registers the modules. */
const STAGED_ADMIN_MUTATIONS = [
  "PATCH /admin/affiliate-discounts/drafts/:id | AdminAffiliateController.updateGlobalDiscountDraft | AUDITED AFFILIATE_DISCOUNT_DRAFT_UPDATE AFFILIATE_DISCOUNT",
  "PATCH /admin/affiliates/category-policy/drafts/:id | AdminAffiliateController.updateCategoryPolicyDraft | AUDITED AFFILIATE_CATEGORY_POLICY_DRAFT_UPDATE CATEGORY_POLICY",
  "PATCH /admin/affiliates/codes/:codeId/discount-settings/drafts/:id | AdminAffiliateController.updateCodeDiscountDraft | AUDITED AFFILIATE_CODE_DISCOUNT_DRAFT_UPDATE AFFILIATE_DISCOUNT",
  "POST /admin/affiliate-discounts/:id/activate | AdminAffiliateController.activateGlobalDiscount | AUDITED AFFILIATE_DISCOUNT_ACTIVATE AFFILIATE_DISCOUNT",
  "POST /admin/affiliate-discounts/:id/disable | AdminAffiliateController.disableGlobalDiscount | AUDITED AFFILIATE_DISCOUNT_DISABLE AFFILIATE_DISCOUNT",
  "POST /admin/affiliate-discounts/drafts | AdminAffiliateController.createGlobalDiscountDraft | AUDITED AFFILIATE_DISCOUNT_DRAFT_CREATE AFFILIATE_DISCOUNT",
  "POST /admin/affiliate-discounts/preview | AdminAffiliateController.previewGlobalDiscount | AUDITED AFFILIATE_DISCOUNT_PREVIEW AFFILIATE_DISCOUNT",
  "POST /admin/affiliates/category-policy/:id/activate | AdminAffiliateController.activateCategoryPolicy | AUDITED AFFILIATE_CATEGORY_POLICY_ACTIVATE CATEGORY_POLICY",
  "POST /admin/affiliates/category-policy/drafts | AdminAffiliateController.createCategoryPolicyDraft | AUDITED AFFILIATE_CATEGORY_POLICY_DRAFT_CREATE CATEGORY_POLICY",
  "POST /admin/affiliates/category-policy/preview | AdminAffiliateController.previewCategoryPolicy | AUDITED AFFILIATE_CATEGORY_POLICY_PREVIEW CATEGORY_POLICY",
  "POST /admin/affiliates/codes/:codeId/discount-settings/:id/activate | AdminAffiliateController.activateCodeDiscount | AUDITED AFFILIATE_CODE_DISCOUNT_ACTIVATE AFFILIATE_DISCOUNT",
  "POST /admin/affiliates/codes/:codeId/discount-settings/:id/disable | AdminAffiliateController.disableCodeDiscount | AUDITED AFFILIATE_CODE_DISCOUNT_DISABLE AFFILIATE_DISCOUNT",
  "POST /admin/affiliates/codes/:codeId/discount-settings/drafts | AdminAffiliateController.createCodeDiscountDraft | AUDITED AFFILIATE_CODE_DISCOUNT_DRAFT_CREATE AFFILIATE_DISCOUNT",
  "POST /admin/affiliates/codes/:codeId/discount-settings/preview | AdminAffiliateController.previewCodeDiscount | AUDITED AFFILIATE_CODE_DISCOUNT_PREVIEW AFFILIATE_DISCOUNT",
  "POST /admin/affiliates/withdrawals/:id/attempts | AdminAffiliateController.recordWithdrawalAttempt | AUDITED AFFILIATE_WITHDRAWAL_ATTEMPT_RECORD AFFILIATE_WITHDRAWAL",
  "POST /admin/affiliates/withdrawals/:id/decision | AdminAffiliateController.decideWithdrawal | AUDITED AFFILIATE_WITHDRAWAL_DECIDE AFFILIATE_WITHDRAWAL",
  "POST /admin/billing/obligations/:id/release-held-receipt | AdminRollingBillingController.releaseHeldReceipt | AUDITED BILLING_HELD_RECEIPT_RELEASE BILLING_OBLIGATION",
  "POST /admin/coupons/rolling | AdminRollingCouponController.create | AUDITED COUPON_ROLLING_CREATE COUPON",
  "PUT /admin/affiliates/codes/:codeId/commission-settings | AdminAffiliateController.setCommission | AUDITED AFFILIATE_COMMISSION_OVERRIDE_SET AFFILIATE_CODE",
].sort();

describe("staged rolling billing and affiliate modules (RBS-INERT-1; Phase 9 deletes the first cases)", () => {
  it("RBS-INERT-1: app.module.ts and commerce.module.ts reference none of them", () => {
    for (const file of ["app.module.ts", "modules/commerce/commerce.module.ts"]) {
      const text = read(file);
      for (const forbidden of [
        "RollingBilling",
        "rolling-billing",
        "AffiliateModule",
        "affiliates/",
        "AdminAffiliateController",
        "AffiliateWithdrawalController",
      ])
        expect(text, `${file} must not contain ${forbidden}`).not.toContain(forbidden);
    }
  });

  it("RBS-INERT-1: no production source imports either module", () => {
    const importers = sourceFiles(SRC)
      .filter(
        (file) =>
          !file.endsWith("rolling-billing.module.ts") && !file.endsWith("affiliate.module.ts"),
      )
      .filter((file) =>
        /affiliate\.module\.js|rolling-billing\.module\.js/.test(readFileSync(file, "utf8")),
      )
      .map((file) => relative(SRC, file));
    expect(importers).toEqual([]);
  });

  it("the application's module graph reaches none of the staged controllers", () => {
    const reachable = reachableControllers(AppModule);
    for (const controller of STAGED_CONTROLLERS) expect(reachable.has(controller)).toBe(false);
  });

  it("the live billing wiring stays BillingRouter(legacy, null)", () => {
    const commerce = read("modules/commerce/commerce.module.ts");
    expect(commerce).toMatch(/new BillingRouter\(billing, null\)/);
    expect(commerce).not.toMatch(/RollingBillingService/);
  });

  it("Phase 6: the Funded purchase kind is issued only by the staged rolling billing code (S4)", () => {
    expect(read("modules/billing/weekly-billing-service.ts")).not.toContain("FUNDED_ACTIVATION");
    expect(read("modules/billing/billing-router.ts")).not.toContain("FUNDED_ACTIVATION");
    const mentions = sourceFiles(SRC)
      .filter((file) => readFileSync(file, "utf8").includes('"FUNDED_ACTIVATION"'))
      .map((file) => relative(SRC, file))
      .sort();
    expect(mentions).toEqual([
      "modules/billing/billing-port.ts",
      "modules/billing/rolling-billing-service.ts",
      "modules/billing/rolling-fulfillment.ts",
      "modules/funded/infrastructure/funded-activation-eligibility.ts",
    ]);
    const wired = sourceFiles(SRC)
      .filter((file) => /\bFundedActivationEligibility\b/.test(readFileSync(file, "utf8")))
      .map((file) => relative(SRC, file))
      .sort();
    expect(wired).toEqual([
      "modules/billing/rolling-billing.module.ts",
      "modules/funded/infrastructure/funded-activation-eligibility.ts",
    ]);
  });

  it("stages both modules with exactly their controllers", () => {
    expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AffiliateModule)).toEqual([
      AdminAffiliateController,
      AffiliateWithdrawalController,
    ]);
    expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, RollingBillingModule)).toEqual([
      RollingBillingController,
      AdminRollingBillingController,
      AdminRollingCouponController,
    ]);
  });

  it("classifies every staged Admin mutation as audited (no exemption) and pins the inventory", () => {
    const admin = STAGED_CONTROLLERS.flatMap((controller) => routesOf(controller)).filter(
      (route) => MUTATING.has(route.method) && route.path.startsWith("admin/"),
    );
    expect(admin.filter((route) => route.classification === "NONE")).toEqual([]);
    expect(admin.filter((route) => !route.classification.startsWith("AUDITED"))).toEqual([]);
    expect(
      admin
        .map(
          (route) => `${route.method} /${route.path} | ${route.handler} | ${route.classification}`,
        )
        .sort(),
    ).toEqual(STAGED_ADMIN_MUTATIONS);
  });

  it("uses only permissions and reauth scopes that exist in the closed catalogs", () => {
    const permissions = new Set<string>(ADMIN_PERMISSIONS);
    const scopes = new Set<string>(ADMIN_REAUTH_SCOPES);
    const used = new Set<string>();
    for (const file of [
      "modules/affiliates/admin-affiliate.controller.ts",
      "modules/billing/rolling-billing.controller.ts",
    ]) {
      const text = read(file);
      for (const match of text.matchAll(/(?:permission:|authorize\(principal,)\s*"([A-Z_]+)"/g))
        expect(permissions.has(match[1]!), `permission ${match[1]}`).toBe(true);
      for (const match of text.matchAll(
        /(?:reauthScope:|consumeReauthProof\(proof, principal,)\s*"([A-Z_]+)"/g,
      )) {
        expect(scopes.has(match[1]!), `scope ${match[1]}`).toBe(true);
        used.add(match[1]!);
      }
    }
    expect([...used].sort()).toEqual(
      [
        "AFFILIATE_CATEGORY_POLICY_ACTIVATE",
        "AFFILIATE_COMMISSION_CHANGE",
        "AFFILIATE_DISCOUNT_CHANGE",
        "AFFILIATE_WITHDRAWAL_DECISION",
        "BILLING_RECEIPT_RELEASE",
        "COUPON_FREE_GRANT",
      ].sort(),
    );
  });
});
