/**
 * PV-ROLLING-MODEL-002 Phase 8 (design 1.1, 5.3): the Admin affiliate CONFIGURATION module is the
 * only affiliate surface that may be registered before Phase 9. This pins that it reaches no
 * withdrawal creation, decision, attempt recording, balance or finance-dispatch route and that the
 * staged finance controllers remain outside it.
 */
import "reflect-metadata";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RequestMethod } from "@nestjs/common";
import { METHOD_METADATA, MODULE_METADATA, PATH_METADATA } from "@nestjs/common/constants.js";
import { describe, expect, it } from "vitest";
import { AuthModule } from "../auth/auth.module.js";
import { ADMIN_PERMISSIONS, ADMIN_REAUTH_SCOPES } from "../auth/admin/index.js";
import { AdminAffiliateConfigController } from "./admin-affiliate-config.controller.js";
import { AdminAffiliateConfigModule } from "./admin-affiliate-config.module.js";
import { AdminAffiliateController } from "./admin-affiliate.controller.js";
import { AffiliateModule } from "./affiliate.module.js";
import { AffiliateWithdrawalController } from "./affiliate-withdrawal.controller.js";
import { AffiliateWithdrawalService } from "./affiliate-withdrawal-service.js";

const COMMISSION_LEDGER_READ = "GET /admin/affiliates/:id/ledger";
const HERE = dirname(fileURLToPath(import.meta.url));
const first = (path: unknown): string =>
  (Array.isArray(path) ? String(path[0] ?? "") : typeof path === "string" ? path : "").replace(
    /^\/+|\/+$/g,
    "",
  );

function routes(controller: abstract new (...args: never[]) => object) {
  const base = first(Reflect.getMetadata(PATH_METADATA, controller));
  const prototype = controller.prototype as Record<string, unknown>;
  const out: string[] = [];
  for (const name of Object.getOwnPropertyNames(prototype)) {
    const method = prototype[name];
    if (name === "constructor" || typeof method !== "function") continue;
    const verb = Reflect.getMetadata(METHOD_METADATA, method) as RequestMethod | undefined;
    if (verb === undefined) continue;
    out.push(
      `${RequestMethod[verb]} /${[base, first(Reflect.getMetadata(PATH_METADATA, method))].filter(Boolean).join("/")}`,
    );
  }
  return out.sort();
}

describe("Admin affiliate configuration module inertness (Phase 8 split)", () => {
  it("composes only the configuration controller and none of the finance controllers", () => {
    expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AdminAffiliateConfigModule)).toEqual([
      AdminAffiliateConfigController,
    ]);
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, AdminAffiliateConfigModule)).toEqual([
      AuthModule,
    ]);
    const providers = Reflect.getMetadata(
      MODULE_METADATA.PROVIDERS,
      AdminAffiliateConfigModule,
    ) as {
      provide?: unknown;
    }[];
    expect(providers.map((provider) => provider.provide)).not.toContain(AffiliateWithdrawalService);
    for (const finance of [AdminAffiliateController, AffiliateWithdrawalController])
      expect(
        Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AdminAffiliateConfigModule),
      ).not.toContain(finance);
  });

  it("exposes no withdrawal, balance, own-account or dispatch route", () => {
    const all = routes(AdminAffiliateConfigController);
    expect(all.length).toBeGreaterThan(20);
    // The immutable commission-event ledger read is the one `ledger` route this controller owns
    // (Phase 8 FIX); it is a GET and every other route must still avoid the finance vocabulary.
    expect(all.filter((route) => /ledger/i.test(route))).toEqual([COMMISSION_LEDGER_READ]);
    for (const route of all) {
      expect(route, route).not.toMatch(
        route === COMMISSION_LEDGER_READ
          ? /withdraw|balance|payout|dispatch|send|attempts/i
          : /withdraw|balance|payout|dispatch|send|attempts|ledger/i,
      );
      expect(route.startsWith("GET /admin/") || /^(POST|PUT|PATCH) \/admin\//.test(route)).toBe(
        true,
      );
    }
    expect(all).toContain("PUT /admin/affiliates/codes/:codeId/commission-settings");
    expect(all).toContain("POST /admin/affiliates/category-policy/:id/activate");
    expect(all).toContain("POST /admin/affiliate-discounts/:id/activate");
  });

  it("the finance controllers keep the withdrawal routes and the config controller keeps none of them", () => {
    expect(routes(AdminAffiliateController)).toEqual([
      "GET /admin/affiliates/withdrawals",
      "GET /admin/affiliates/withdrawals/:id/attempts",
      "POST /admin/affiliates/withdrawals/:id/attempts",
      "POST /admin/affiliates/withdrawals/:id/decision",
    ]);
    const config = new Set(routes(AdminAffiliateConfigController));
    for (const route of routes(AdminAffiliateController)) expect(config.has(route)).toBe(false);
  });

  it("the staged AffiliateModule still owns exactly the finance controllers and imports the config module", () => {
    expect(Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, AffiliateModule)).toEqual([
      AdminAffiliateController,
      AffiliateWithdrawalController,
    ]);
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, AffiliateModule)).toContain(
      AdminAffiliateConfigModule,
    );
  });

  it("the configuration controller source never imports the withdrawal service or finance code", () => {
    const source = readFileSync(join(HERE, "admin-affiliate-config.controller.ts"), "utf8");
    expect(source).not.toMatch(/affiliate-withdrawal/);
    expect(source).not.toMatch(/AffiliateWithdrawal/);
    const module = readFileSync(join(HERE, "admin-affiliate-config.module.ts"), "utf8");
    expect(module.replace(/\/\*[\s\S]*?\*\//g, "")).not.toMatch(
      /affiliate-withdrawal|affiliate\.module|compliance/,
    );
  });

  it("uses only permissions and reauth scopes of the closed catalogs", () => {
    const source = readFileSync(join(HERE, "admin-affiliate-config.controller.ts"), "utf8");
    const permissions = new Set<string>(ADMIN_PERMISSIONS);
    const scopes = new Set<string>(ADMIN_REAUTH_SCOPES);
    for (const match of source.matchAll(/permission:\s*"([A-Z_]+)"|, "([A-Z_]+_(?:READ|MANAGE))"/g))
      expect(permissions.has((match[1] ?? match[2])!)).toBe(true);
    const used = [...source.matchAll(/reauthScope:\s*"([A-Z_]+)"/g)].map((match) => match[1]!);
    expect(new Set(used)).toEqual(
      new Set([
        "AFFILIATE_COMMISSION_CHANGE",
        "AFFILIATE_DISCOUNT_CHANGE",
        "AFFILIATE_CATEGORY_POLICY_ACTIVATE",
      ]),
    );
    for (const scope of used) expect(scopes.has(scope)).toBe(true);
    expect(source).not.toContain("AFFILIATE_WITHDRAWAL_DECISION");
    expect(source).not.toContain("AFFILIATE_WITHDRAWALS_PROCESS");
  });
});
