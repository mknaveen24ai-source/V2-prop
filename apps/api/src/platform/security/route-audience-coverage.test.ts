import "reflect-metadata";
import { MODULE_METADATA, PATH_METADATA, METHOD_METADATA } from "@nestjs/common/constants.js";
import { RequestMethod } from "@nestjs/common";
import { MetadataScanner } from "@nestjs/core";
import { describe, expect, it } from "vitest";
import { AppModule } from "../../app.module.js";
import { InternalServiceGuard } from "./internal-service.guard.js";
import { readRouteAudience, type RouteAudienceKind } from "./route-audience.js";

type Constructor = abstract new (...args: never[]) => object;

interface DynamicModuleLike {
  readonly module?: unknown;
  readonly controllers?: readonly Constructor[];
  readonly imports?: readonly unknown[];
}

/** Every controller reachable from the root: module classes, dynamic-module objects
 * (`{ module, controllers, imports }`) and `forwardRef(() => Module)` imports. */
function collectControllers(root: Constructor): Constructor[] {
  const seen = new Set<unknown>();
  const controllers = new Set<Constructor>();
  const visit = (entry: unknown): void => {
    if (entry === null || entry === undefined) return;
    const forward = (entry as { forwardRef?: unknown }).forwardRef;
    const target: unknown = typeof forward === "function" ? (forward as () => unknown)() : entry;
    if (seen.has(target)) return;
    seen.add(target);
    if (typeof target === "function") {
      for (const controller of (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, target) ??
        []) as Constructor[])
        controllers.add(controller);
      for (const imported of (Reflect.getMetadata(MODULE_METADATA.IMPORTS, target) ??
        []) as unknown[])
        visit(imported);
      return;
    }
    if (typeof target !== "object") return;
    const dynamic = target as DynamicModuleLike;
    visit(dynamic.module);
    for (const controller of dynamic.controllers ?? []) controllers.add(controller);
    for (const imported of dynamic.imports ?? []) visit(imported);
  };
  visit(root);
  return [...controllers];
}

/** Every path a controller or handler declares (Nest accepts a string or an array). */
function paths(value: unknown): string[] {
  const list = Array.isArray(value) ? (value as unknown[]) : [value];
  return list.map((entry) => (typeof entry === "string" ? entry : "").replace(/^\/+|\/+$/g, ""));
}

interface Route {
  readonly route: string;
  readonly path: string;
  readonly handler: string;
  readonly kind: RouteAudienceKind | "UNDECLARED";
  readonly reason: string | undefined;
}

function routes(): Route[] {
  const scanner = new MetadataScanner();
  const found: Route[] = [];
  for (const controller of collectControllers(AppModule)) {
    const prototype = controller.prototype as Record<string, unknown>;
    // The same walk as Nest's router explorer: inherited handlers are routes too.
    for (const name of scanner.getAllMethodNames(prototype)) {
      const method = prototype[name];
      if (typeof method !== "function") continue;
      const verb = Reflect.getMetadata(METHOD_METADATA, method) as RequestMethod | undefined;
      const own = Reflect.getMetadata(PATH_METADATA, method) as unknown;
      if (verb === undefined || own === undefined) continue;
      const audience = readRouteAudience(method, controller);
      for (const base of paths(Reflect.getMetadata(PATH_METADATA, controller)))
        for (const tail of paths(own)) {
          const path = [base, tail].filter((part) => part !== "").join("/");
          found.push({
            route: `${RequestMethod[verb]} /${path}`,
            path,
            handler: `${controller.name}.${name}`,
            kind: audience?.kind ?? "UNDECLARED",
            reason: audience?.reason,
          });
        }
    }
  }
  return found.sort((a, b) => a.route.localeCompare(b.route) || a.handler.localeCompare(b.handler));
}

/** The audiences a path may carry. `/admin` and `/support-agent` also allow a pinned public route
 * (the login, refresh and invitation steps run before any session exists). */
function allowedKinds(path: string): readonly RouteAudienceKind[] {
  if (/^internal(\/|$)/i.test(path)) return ["INTERNAL"];
  if (/^admin(\/|$)/i.test(path)) return ["ADMIN", "PUBLIC"];
  if (/^support-agent(\/|$)/i.test(path)) return ["SUPPORT", "PUBLIC"];
  if (/^(webhooks|health)(\/|$)/i.test(path)) return ["PUBLIC"];
  return ["TRADER", "PUBLIC"];
}

// A-01: every anonymous entry point of the API, with the reason it needs no session. A new public
// route fails this test until it is added here in the same change and reviewed.
const PINNED_PUBLIC_ROUTES = [
  "GET /challenge-products | CommerceApiController.products | Visitors browse the challenge product catalog before they sign up.",
  "GET /challenge-products/:id | CommerceApiController.product | Visitors browse the challenge product catalog before they sign up.",
  "GET /health/live | HealthController.live | Load balancer and uptime probes call the health checks without any credential.",
  "GET /health/ready | HealthController.ready | Load balancer and uptime probes call the health checks without any credential.",
  "GET /policies/:type | PublicPolicyApiController.page | Published legal policies are readable by visitors before they sign up.",
  "GET /policies/:type/versions/:version | PublicPolicyApiController.version | Published legal policies are readable by visitors before they sign up.",
  "POST /admin/auth/login | AdminAuthController.login | Admin password login: the handler checks the credentials and issues the pre-auth cookie.",
  "POST /admin/auth/refresh | AdminAuthController.refresh | Runs after the admin access session expired: the handler checks the refresh cookie and CSRF.",
  "POST /admin/auth/verify-2fa | AdminAuthController.verifySecondFactor | Second-factor step of admin login: the handler checks the pre-auth cookie, CSRF and the code.",
  "POST /admin/invitations/complete | AdminGovernanceController.completeInvitation | An invited admin has no account yet: the handler checks the invitation token and the origin.",
  "POST /admin/invitations/setup | AdminGovernanceController.setupInvitation | An invited admin has no account yet: the handler checks the invitation token and the origin.",
  "POST /auth/forgot-password | TraderAuthController.forgotPassword | A trader who cannot log in asks for a password reset email; no session exists.",
  "POST /auth/login | TraderAuthController.login | Trader password login: the handler checks the credentials and issues the session.",
  "POST /auth/refresh | TraderAuthController.refresh | Runs after the trader access session expired: the handler checks the refresh cookie and CSRF.",
  "POST /auth/register | TraderAuthController.register | Visitors create a trader account here; no session exists yet.",
  "POST /auth/resend-verification | TraderAuthController.resendVerification | A trader whose email is not verified asks for a new link; no session exists yet.",
  "POST /auth/reset-password | TraderAuthController.resetPassword | The emailed one-time reset token proves the request; no session exists.",
  "POST /auth/verify-email | TraderAuthController.verifyEmail | The emailed one-time verification token proves the request; no session exists yet.",
  "POST /support-agent/auth/login | SupportAuthController.login | Support agent password login: the handler checks the credentials and issues the session.",
  "POST /support-agent/auth/refresh | SupportAuthController.refresh | Runs after the support access session expired: the handler checks the refresh cookie and CSRF.",
  "POST /webhooks/payments/nowpayments | NowPaymentsIpnController.receive | NOWPayments calls this webhook without a session; the handler verifies the HMAC-SHA512 signature.",
].sort();

describe("route audience coverage (A-01)", () => {
  const all = routes();

  it("finds the routes of every controller in AppModule", () => {
    expect(all.length).toBe(292);
  });

  it("declares an audience on every route", () => {
    expect(
      all.filter((r) => r.kind === "UNDECLARED").map((r) => `${r.route} | ${r.handler}`),
    ).toEqual([]);
  });

  it("keeps internal, admin, support, webhook and health paths on their own audience", () => {
    expect(
      all
        .filter((r) => r.kind !== "UNDECLARED" && !allowedKinds(r.path).includes(r.kind))
        .map((r) => `${r.route} | ${r.handler} | ${r.kind}`),
    ).toEqual([]);
  });

  it("pins every public route with its reason", () => {
    expect(
      all
        .filter((r) => r.kind === "PUBLIC")
        .map((r) => `${r.route} | ${r.handler} | ${r.reason ?? ""}`)
        .sort(),
    ).toEqual(PINNED_PUBLIC_ROUTES);
  });

  it("pins the number of routes per audience", () => {
    const counts: Record<string, number> = {};
    for (const r of all) counts[r.kind] = (counts[r.kind] ?? 0) + 1;
    expect(counts).toEqual({ ADMIN: 165, TRADER: 79, PUBLIC: 21, SUPPORT: 18, INTERNAL: 9 });
  });

  it("guards every controller with an internal route by InternalServiceGuard (S-13)", () => {
    const scanner = new MetadataScanner();
    const unguarded: string[] = [];
    let internalControllers = 0;
    for (const controller of collectControllers(AppModule)) {
      const prototype = controller.prototype as Record<string, unknown>;
      const hasInternalRoute = scanner.getAllMethodNames(prototype).some((name) => {
        const method = prototype[name];
        return (
          typeof method === "function" &&
          Reflect.getMetadata(METHOD_METADATA, method) !== undefined &&
          readRouteAudience(method, controller)?.kind === "INTERNAL"
        );
      });
      if (!hasInternalRoute) continue;
      internalControllers += 1;
      const guards = Reflect.getMetadata("__guards__", controller) as unknown[] | undefined;
      if (!Array.isArray(guards) || !guards.includes(InternalServiceGuard))
        unguarded.push(controller.name);
    }
    expect(internalControllers).toBeGreaterThan(0);
    expect(unguarded).toEqual([]);
  });
});
