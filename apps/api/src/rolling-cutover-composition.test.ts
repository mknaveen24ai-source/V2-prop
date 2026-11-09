/**
 * PV-ROLLING-MODEL-002 Phase 9 cutover composition (design 6, 10 T4).
 *
 * Replaces the Phase 5/8 staging guard (`rolling-inertness.test.ts`): the rolling billing, affiliate
 * withdrawal, account lifecycle sweep, payment and capability controllers are now REGISTERED, the
 * legacy billing controller is not, every route has exactly one handler, no static route is shadowed
 * by an earlier parameter route, and every mutating route is classified for the owner-generation
 * guard. The closed permission and scope catalogs, the audited Admin mutations and the rule that
 * only rolling code issues `FUNDED_ACTIVATION` are carried over from the staging guard.
 */
import "reflect-metadata";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from "@nestjs/common/constants.js";
import { describe, expect, it } from "vitest";
import { AppModule } from "./app.module.js";
import { AccountLifecycleModule } from "./modules/account-lifecycle/account-lifecycle.module.js";
import { InternalAccountLifecycleController } from "./modules/account-lifecycle/internal-account-lifecycle.controller.js";
import { AdminAffiliateConfigController } from "./modules/affiliates/admin-affiliate-config.controller.js";
import { AdminAffiliateConfigModule } from "./modules/affiliates/admin-affiliate-config.module.js";
import { AdminAffiliateController } from "./modules/affiliates/admin-affiliate.controller.js";
import { AffiliateModule } from "./modules/affiliates/affiliate.module.js";
import { AffiliateWithdrawalController } from "./modules/affiliates/affiliate-withdrawal.controller.js";
import { ADMIN_PERMISSIONS, ADMIN_REAUTH_SCOPES } from "./modules/auth/admin/index.js";
import {
  AdminBillingCapabilityController,
  BillingCapabilityController,
} from "./modules/billing/billing-capability.controller.js";
import { BillingPaymentController } from "./modules/billing/billing-payment.controller.js";
import {
  AdminRollingBillingController,
  AdminRollingCouponController,
  RollingBillingController,
} from "./modules/billing/rolling-billing.controller.js";
import { RollingBillingModule } from "./modules/billing/rolling-billing.module.js";
import { RollingBillingService } from "./modules/billing/rolling-billing-service.js";
import { AdminSubscriptionPriceModule } from "./modules/billing/admin-subscription-price.module.js";
import {
  AdminSubscriptionPriceController,
  SUBSCRIPTION_PRICE_PUBLICATION_POLICY,
} from "./modules/billing/presentation/admin-subscription-price.controller.js";
import { CommerceModule } from "./modules/commerce/commerce.module.js";
import { InternalPaymentReconciliationController } from "./modules/commerce/presentation/internal-payment-reconciliation.controller.js";
import {
  ADMIN_AUDIT_EXEMPT_METADATA,
  ADMIN_AUDIT_METADATA,
} from "./platform/audit/admin-audit.decorators.js";
import {
  AUTHORITY_EXEMPT_ROUTES,
  classifyRoute,
  routeKeyOf,
} from "./platform/http/authority-route-classification.js";

const SRC = dirname(fileURLToPath(import.meta.url));
const read = (path: string) => readFileSync(join(SRC, path), "utf8");

type Constructor = abstract new (...args: never[]) => object;

const REACHABLE_ADMIN_CONFIG_CONTROLLERS = [
  AdminAffiliateConfigController,
  AdminSubscriptionPriceController,
] as const;

/** Controllers the Phase 9 cutover registers (previously staged). */
const CUTOVER_CONTROLLERS = [
  AdminAffiliateController,
  AffiliateWithdrawalController,
  RollingBillingController,
  AdminRollingBillingController,
  AdminRollingCouponController,
  BillingPaymentController,
  BillingCapabilityController,
  AdminBillingCapabilityController,
  InternalAccountLifecycleController,
] as const;

/** Merged into `admin-audit-coverage.test.ts` (DEV-5); pinned here too. */
const CUTOVER_ADMIN_MUTATIONS = [
  "POST /admin/affiliates/withdrawals/:id/attempts | AdminAffiliateController.recordWithdrawalAttempt | AUDITED AFFILIATE_WITHDRAWAL_ATTEMPT_RECORD AFFILIATE_WITHDRAWAL",
  "POST /admin/affiliates/withdrawals/:id/decision | AdminAffiliateController.decideWithdrawal | AUDITED AFFILIATE_WITHDRAWAL_DECIDE AFFILIATE_WITHDRAWAL",
  "POST /admin/billing/obligations/:id/release-held-receipt | AdminRollingBillingController.releaseHeldReceipt | AUDITED BILLING_HELD_RECEIPT_RELEASE BILLING_OBLIGATION",
  "PATCH /admin/coupons/rolling/:id | AdminRollingCouponController.edit | AUDITED COUPON_ROLLING_UPDATE COUPON",
  "POST /admin/coupons/rolling | AdminRollingCouponController.create | AUDITED COUPON_ROLLING_CREATE COUPON",
].sort();

/** Every route of the application graph in Nest's registration order (module pre-order, then handler order). */
function allRoutesInRegistrationOrder(): { key: string; handler: string }[] {
  const seen = new Set<unknown>();
  const out: { key: string; handler: string }[] = [];
  const visit = (module: unknown): void => {
    const target = (module as { module?: unknown }).module ?? module;
    if (seen.has(target) || typeof target !== "function") return;
    seen.add(target);
    for (const controller of (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, target) ??
      []) as Constructor[]) {
      const prototype = controller.prototype as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(prototype)) {
        const key = routeKeyOf(controller, prototype[name]);
        if (key !== null) out.push({ key, handler: `${controller.name}.${name}` });
      }
    }
    for (const imported of (Reflect.getMetadata(MODULE_METADATA.IMPORTS, target) ??
      []) as unknown[])
      visit(imported);
  };
  visit(AppModule);
  return out;
}

const normalized = (key: string): string => key.replace(/:[A-Za-z0-9_]+/g, ":p");

/** The pinned exempt list (reasons live in `authority-route-classification.ts`). */
const PINNED_EXEMPT_ROUTES = [
  "DELETE /admin/auth/sessions/:sessionId",
  "DELETE /auth/sessions/:sessionId",
  "DELETE /support-agent/auth/sessions/:sessionId",
  "POST /admin/auth/login",
  "POST /admin/auth/logout",
  "POST /admin/auth/logout-all",
  "POST /admin/auth/reauth",
  "POST /admin/auth/refresh",
  "POST /admin/auth/verify-2fa",
  "POST /auth/forgot-password",
  "POST /auth/login",
  "POST /auth/logout",
  "POST /auth/logout-all",
  "POST /auth/refresh",
  "POST /auth/register",
  "POST /auth/resend-verification",
  "POST /auth/reset-password",
  "POST /auth/verify-email",
  "POST /internal/realtime/tickets/consume",
  "POST /internal/realtime/tickets/validate",
  "POST /kyc/:caseId/submissions",
  "POST /privacy/erasure",
  "POST /privacy/exports",
  "POST /realtime/ticket",
  "POST /support-agent/auth/login",
  "POST /support-agent/auth/logout",
  "POST /support-agent/auth/logout-all",
  "POST /support-agent/auth/refresh",
  "POST /support-agent/tickets/:id/claim",
  "POST /support-agent/tickets/:id/escalate",
  "POST /support-agent/tickets/:id/internal-notes",
  "POST /support-agent/tickets/:id/messages",
  "POST /support-agent/tickets/:id/release",
  "POST /support-agent/tickets/:id/reopen",
  "POST /support-agent/tickets/:id/resolve",
  "POST /support-agent/tickets/:id/transfer",
  "POST /support-agent/tickets/search",
  "POST /support/tickets",
  "POST /support/tickets/:id/messages",
  "POST /support/tickets/:id/reopen",
].sort();

/** Families the brief requires to be GUARDED whatever else changes. */
const MUST_BE_GUARDED = [
  /^POST \/webhooks\//,
  /^POST \/billing\//,
  /^\w+ \/admin\/billing\//,
  /^\w+ \/admin\/coupons/,
  /^POST \/checkout\//,
  /^POST \/challenge-/,
  /^POST \/affiliate\//,
  /^POST \/admin\/affiliates\//,
  /^\w+ \/(admin\/)?payouts/,
  /^POST \/admin\/payouts\//,
  /^POST \/admin\/funded\//,
  /^POST \/admin\/accounts\//,
  /^POST \/admin\/payments\//,
  /^POST \/internal\/payments\//,
  /^POST \/internal\/account-lifecycle\//,
  /^POST \/internal\/payouts\//,
  /^POST \/trading\//,
];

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

/** Complete route set of the Admin config and price controllers (Phase 8 FIX; unchanged by the cutover). */
const REACHABLE_ADMIN_CONFIG_ROUTES = [
  "GET /admin/affiliate-discounts | AdminAffiliateConfigController.globalDiscounts",
  "GET /admin/affiliate-pricing/preview | AdminAffiliateConfigController.pricingPreview",
  "GET /admin/affiliates | AdminAffiliateConfigController.directory",
  "GET /admin/affiliates/:id | AdminAffiliateConfigController.affiliate",
  "GET /admin/affiliates/:id/ledger | AdminAffiliateConfigController.ledger",
  "GET /admin/affiliates/category-policy | AdminAffiliateConfigController.categoryPolicy",
  "GET /admin/affiliates/category-policy/history | AdminAffiliateConfigController.categoryPolicyHistory",
  "GET /admin/affiliates/codes | AdminAffiliateConfigController.codeList",
  "GET /admin/affiliates/codes/:codeId/commission-settings | AdminAffiliateConfigController.commissionSettings",
  "GET /admin/affiliates/codes/:codeId/discount-settings | AdminAffiliateConfigController.codeDiscounts",
  "GET /admin/billing/prices | AdminSubscriptionPriceController.list",
  "GET /admin/billing/prices/:plan/:size/history | AdminSubscriptionPriceController.history",
  "PATCH /admin/affiliate-discounts/drafts/:id | AdminAffiliateConfigController.updateGlobalDiscountDraft",
  "PATCH /admin/affiliates/category-policy/drafts/:id | AdminAffiliateConfigController.updateCategoryPolicyDraft",
  "PATCH /admin/affiliates/codes/:codeId/discount-settings/drafts/:id | AdminAffiliateConfigController.updateCodeDiscountDraft",
  "POST /admin/affiliate-discounts/:id/activate | AdminAffiliateConfigController.activateGlobalDiscount",
  "POST /admin/affiliate-discounts/:id/disable | AdminAffiliateConfigController.disableGlobalDiscount",
  "POST /admin/affiliate-discounts/drafts | AdminAffiliateConfigController.createGlobalDiscountDraft",
  "POST /admin/affiliate-discounts/preview | AdminAffiliateConfigController.previewGlobalDiscount",
  "POST /admin/affiliates/category-policy/:id/activate | AdminAffiliateConfigController.activateCategoryPolicy",
  "POST /admin/affiliates/category-policy/drafts | AdminAffiliateConfigController.createCategoryPolicyDraft",
  "POST /admin/affiliates/category-policy/preview | AdminAffiliateConfigController.previewCategoryPolicy",
  "POST /admin/affiliates/codes/:codeId/discount-settings/:id/activate | AdminAffiliateConfigController.activateCodeDiscount",
  "POST /admin/affiliates/codes/:codeId/discount-settings/:id/disable | AdminAffiliateConfigController.disableCodeDiscount",
  "POST /admin/affiliates/codes/:codeId/discount-settings/drafts | AdminAffiliateConfigController.createCodeDiscountDraft",
  "POST /admin/affiliates/codes/:codeId/discount-settings/preview | AdminAffiliateConfigController.previewCodeDiscount",
  "POST /admin/billing/prices | AdminSubscriptionPriceController.publish",
  "PUT /admin/affiliates/codes/:codeId/commission-settings | AdminAffiliateConfigController.setCommission",
].sort();

describe("Phase 9 cutover composition", () => {
  it("registers the rolling, withdrawal, payment, capability and lifecycle sweep controllers", () => {
    const reachable = reachableControllers(AppModule);
    for (const controller of [...CUTOVER_CONTROLLERS, ...REACHABLE_ADMIN_CONFIG_CONTROLLERS])
      expect(reachable.has(controller), controller.name).toBe(true);
    expect(reachable.has(InternalPaymentReconciliationController)).toBe(true);
  });

  it("registers RollingBillingModule once, through CommerceModule, exporting the single rolling service", () => {
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, CommerceModule)).toContain(
      RollingBillingModule,
    );
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, AppModule)).not.toContain(
      RollingBillingModule,
    );
    expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, RollingBillingModule)).toEqual([
      RollingBillingService,
    ]);
    expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, RollingBillingModule)).toEqual([
      RollingBillingController,
      AdminRollingBillingController,
      AdminRollingCouponController,
      BillingCapabilityController,
      AdminBillingCapabilityController,
    ]);
    expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AffiliateModule)).toEqual([
      AdminAffiliateController,
      AffiliateWithdrawalController,
    ]);
    expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AdminAffiliateConfigModule)).toEqual([
      AdminAffiliateConfigController,
    ]);
    expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AccountLifecycleModule)).toEqual([
      InternalAccountLifecycleController,
    ]);
    const appImports = Reflect.getMetadata(MODULE_METADATA.IMPORTS, AppModule) as unknown[];
    expect(appImports).toContain(AffiliateModule);
    expect(appImports).toContain(AccountLifecycleModule);
    // Route order: the withdrawal queue's static routes are scanned before `GET /admin/affiliates/:id`.
    expect(appImports.indexOf(AffiliateModule)).toBeLessThan(
      appImports.indexOf(AdminAffiliateConfigModule),
    );
  });

  it("the legacy billing controller is unregistered and its issuance routes serve no handler", () => {
    // Phase 10 deleted the controller file itself; the routes must still serve no handler.
    expect(existsSync(join(SRC, "modules/billing/billing-api.controller.ts"))).toBe(false);
    const keys = allRoutesInRegistrationOrder().map((route) => route.key);
    for (const legacy of [
      "POST /billing/subscriptions/:id/obligations",
      "GET /billing/subscriptions/:id/eligibility",
      "POST /billing/coupons/preview",
    ])
      expect(keys, legacy).not.toContain(legacy);
    // The two shared payment routes live in the new controller.
    expect(keys).toContain("POST /billing/obligations/:id/payments");
    expect(keys).toContain("GET /billing/payments/:id");
  });

  it("every route has exactly one handler, including POST /billing/subscriptions", () => {
    const routes = allRoutesInRegistrationOrder();
    const byKey = new Map<string, string[]>();
    for (const route of routes) {
      const key = normalized(route.key);
      byKey.set(key, [...(byKey.get(key) ?? []), route.handler]);
    }
    const duplicated = [...byKey.entries()].filter(([, handlers]) => handlers.length > 1);
    expect(duplicated).toEqual([]);
    expect(byKey.get("POST /billing/subscriptions")).toEqual(["RollingBillingController.purchase"]);
  });

  it("no static route is shadowed by an earlier parameter route of the same method", () => {
    const routes = allRoutesInRegistrationOrder();
    const shadows: string[] = [];
    routes.forEach((later, index) => {
      const [method, path] = later.key.split(" ") as [string, string];
      const segments = path.split("/");
      for (const earlier of routes.slice(0, index)) {
        const [earlierMethod, earlierPath] = earlier.key.split(" ") as [string, string];
        if (earlierMethod !== method) continue;
        const pattern = earlierPath.split("/");
        if (pattern.length !== segments.length) continue;
        const matches = pattern.every((part, at) => part.startsWith(":") || part === segments[at]);
        const sameShape = pattern.every(
          (part, at) => part.startsWith(":") === (segments[at] ?? "").startsWith(":"),
        );
        if (matches && !sameShape)
          shadows.push(`${earlier.key} (${earlier.handler}) shadows ${later.key}`);
      }
    });
    expect(shadows).toEqual([]);
  });

  it("the live billing wiring is BillingRouter(LegacyBillingRetirement, RollingBillingService), never null, with no legacy writer", () => {
    const commerce = read("modules/commerce/commerce.module.ts");
    expect(commerce).toContain("new BillingRouter(legacy, rolling)");
    expect(commerce).not.toMatch(/new BillingRouter\([^)]*null\)/);
    expect(commerce).toContain("inject: [LegacyBillingRetirement, RollingBillingService]");
    for (const forbidden of [
      "WeeklyBillingService",
      "weekly-billing-service",
      "BillingApiController",
      "WeeklyBillingCalendar",
    ])
      expect(commerce, forbidden).not.toContain(forbidden);
    const reconciliation = read(
      "modules/commerce/presentation/internal-payment-reconciliation.controller.ts",
    );
    expect(reconciliation).not.toMatch(/WeeklyBilling|expireDueSubscriptions/);
    expect(reconciliation).toContain("this.coupons.recover(");
    const retirement = read("modules/billing/legacy-billing-retirement.ts");
    expect(retirement.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(
      /weekly-billing-service|WeeklyBillingService/,
    );
    // Phase 10 deleted the legacy service: no source (test fixtures included) imports it.
    const importers = sourceFiles(SRC)
      .filter((file) => /weekly-billing-service\.js/.test(readFileSync(file, "utf8")))
      .map((file) => relative(SRC, file))
      .filter((file) => file !== "rolling-cutover-composition.test.ts")
      .sort();
    expect(importers).toEqual([]);
    expect(existsSync(join(SRC, "modules/billing/weekly-billing-service.ts"))).toBe(false);
  });

  it("S7-R1: the standalone purchase gate guards payment initiation, fulfillment and manual bundles", () => {
    for (const file of [
      "modules/commerce/infrastructure/drizzle-payment-persistence.ts",
      "modules/commerce/infrastructure/drizzle-commerce-persistence.ts",
      "modules/commerce/application/manual-bundle-fulfillment.ts",
    ])
      expect(read(file), file).toContain("assertStandalonePurchaseAllowed(");
    expect(read("modules/commerce/commerce.module.ts")).toContain("retirement,");
  });

  it("classifies every mutating route as GUARDED or EXEMPT and pins the exempt list", () => {
    const mutating = allRoutesInRegistrationOrder().filter(
      (route) => !route.key.startsWith("GET "),
    );
    expect(mutating.length).toBeGreaterThan(100);
    const exempt = mutating
      .filter((route) => classifyRoute(route.key) === "EXEMPT")
      .map((route) => route.key)
      .sort();
    expect(exempt).toEqual(PINNED_EXEMPT_ROUTES);
    // Every exemption names a route that exists and carries a reason; no stale entry.
    expect(Object.keys(AUTHORITY_EXEMPT_ROUTES).sort()).toEqual(PINNED_EXEMPT_ROUTES);
    for (const reason of Object.values(AUTHORITY_EXEMPT_ROUTES))
      expect(reason.length).toBeGreaterThan(20);
    for (const route of mutating) {
      const klass = classifyRoute(route.key);
      expect(["GUARDED", "EXEMPT"], route.key).toContain(klass);
      if (MUST_BE_GUARDED.some((family) => family.test(route.key)))
        expect(klass, route.key).toBe("GUARDED");
    }
    // Reads are never guarded.
    expect(classifyRoute("GET /billing/capabilities")).toBe("EXEMPT");
  });

  it("the capability controllers are read-only and the Admin one requires PAYMENTS_READ", () => {
    for (const controller of [BillingCapabilityController, AdminBillingCapabilityController]) {
      expect(routesOf(controller).map((route) => `${route.method} /${route.path}`)).toEqual(
        controller === BillingCapabilityController
          ? ["GET /billing/capabilities"]
          : ["GET /admin/billing/capabilities"],
      );
    }
    expect(read("modules/billing/billing-capability.controller.ts")).toContain('"PAYMENTS_READ"');
    expect(read("modules/billing/billing-capability-service.ts")).not.toMatch(
      /\b(INSERT|UPDATE|DELETE)\b/,
    );
  });

  it("pins exactly the reachable Admin config and price routes (withdrawal decisions are the cutover's)", () => {
    const routes = REACHABLE_ADMIN_CONFIG_CONTROLLERS.flatMap((controller) =>
      routesOf(controller),
    ).map((route) => `${route.method} /${route.path} | ${route.handler}`);
    expect(routes.sort()).toEqual(REACHABLE_ADMIN_CONFIG_ROUTES);
    for (const route of routes)
      expect(route, route).not.toMatch(
        /withdraw|balance|payout|dispatch|send|attempts|rolling|\/me\b|checkout/i,
      );
    // Static GET paths must be registered before `GET /admin/affiliates/:id` or it would shadow them.
    const source = read("modules/affiliates/admin-affiliate-config.controller.ts");
    const byId = source.indexOf('@Get("affiliates/:id")');
    expect(byId).toBeGreaterThan(0);
    for (const statik of [
      'affiliates/codes")',
      'affiliates/category-policy")',
      'affiliates/category-policy/history")',
    ]) {
      const at = source.indexOf(`@Get("${statik}`);
      expect(at, statik).toBeGreaterThan(0);
      expect(at, statik).toBeLessThan(byId);
    }
  });

  it("price publication stays gated: the module binds publicationAuthorized=false and imports no sale module", () => {
    const moduleSource = readFileSync(
      join(SRC, "modules/billing/admin-subscription-price.module.ts"),
      "utf8",
    ).replace(/\/\*[\s\S]*?\*\//g, "");
    expect(moduleSource).toContain("publicationAuthorized: false");
    expect(moduleSource).not.toMatch(/rolling-billing|RollingBilling/);
    expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AdminSubscriptionPriceModule)).toEqual([
      AdminSubscriptionPriceController,
    ]);
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminSubscriptionPriceModule,
    ) as { provide?: unknown; useValue?: unknown }[];
    expect(
      providers.find((provider) => provider.provide === SUBSCRIPTION_PRICE_PUBLICATION_POLICY)
        ?.useValue,
    ).toEqual({ publicationAuthorized: false });
  });

  it("Phase 6: the Funded purchase kind is issued only by rolling billing code (S4)", () => {
    expect(read("modules/billing/billing-router.ts")).not.toContain("FUNDED_ACTIVATION");
    expect(read("modules/billing/legacy-billing-retirement.ts")).not.toContain("FUNDED_ACTIVATION");
    const mentions = sourceFiles(SRC)
      .filter((file) => readFileSync(file, "utf8").includes('"FUNDED_ACTIVATION"'))
      .map((file) => relative(SRC, file))
      .sort();
    expect(mentions).toEqual([
      // Commit 9f259df (FD-1 first-purchase policy): affiliate code that classifies the kind only.
      "modules/affiliates/affiliate-commission-service.ts",
      "modules/affiliates/affiliate-first-purchase-authority.ts",
      "modules/billing/billing-port.ts",
      "modules/billing/rolling-billing-service.ts",
      // XR1-FIX B1: paid Funded activation route (POST billing/funded-activations).
      "modules/billing/rolling-billing.controller.ts",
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

  it("classifies every cutover Admin mutation as audited (no exemption) and pins the inventory", () => {
    const admin = CUTOVER_CONTROLLERS.flatMap((controller) => routesOf(controller)).filter(
      (route) => MUTATING.has(route.method) && route.path.startsWith("admin/"),
    );
    expect(admin.filter((route) => !route.classification.startsWith("AUDITED"))).toEqual([]);
    expect(
      admin
        .map(
          (route) => `${route.method} /${route.path} | ${route.handler} | ${route.classification}`,
        )
        .sort(),
    ).toEqual(CUTOVER_ADMIN_MUTATIONS);
  });

  it("uses only permissions and reauth scopes that exist in the closed catalogs", () => {
    const permissions = new Set<string>(ADMIN_PERMISSIONS);
    const scopes = new Set<string>(ADMIN_REAUTH_SCOPES);
    const used = new Set<string>();
    for (const file of [
      "modules/affiliates/admin-affiliate.controller.ts",
      "modules/affiliates/admin-affiliate-config.controller.ts",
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
