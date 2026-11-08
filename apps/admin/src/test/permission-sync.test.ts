import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { adminPermissions } from "../lib/governance-api";

const root = resolve(__dirname, "../../../..");
function arrayLiterals(file: string, name: string): string[] {
  const source = readFileSync(resolve(root, file), "utf8");
  const start = source.indexOf(`export const ${name}`);
  if (start < 0) throw new Error(`${name} not found in ${file}`);
  const body = source.slice(source.indexOf("[", start), source.indexOf("] as const", start));
  return [...body.replace(/\/\/.*$/gm, "").matchAll(/"([A-Z0-9_]+)"/g)].map((match) => match[1]!);
}

describe("Admin permission and reauth scope sync with the backend catalog", () => {
  it("assigns exactly the backend ADMIN_PERMISSIONS", () => {
    const backend = arrayLiterals(
      "apps/api/src/modules/auth/admin/admin-permissions.ts",
      "ADMIN_PERMISSIONS",
    );
    expect(backend.length).toBeGreaterThan(30);
    expect([...adminPermissions].sort()).toEqual([...backend].sort());
    for (const permission of [
      "AFFILIATES_READ",
      "AFFILIATE_COMMISSION_MANAGE",
      "AFFILIATE_DISCOUNT_MANAGE",
      "AFFILIATE_WITHDRAWALS_PROCESS",
      "PAYOUTS_PROCEED",
    ])
      expect(adminPermissions).toContain(permission);
  });
  it("uses only reauth scopes the backend defines", () => {
    const scopes = arrayLiterals(
      "apps/api/src/modules/auth/admin/admin-auth.schemas.ts",
      "ADMIN_REAUTH_SCOPES",
    );
    for (const used of [
      "PAYOUT_PROCEED",
      "RISK_BOUNDARY_DAY_RELEASE",
      "EVALUATION_RECONCILIATION_RESOLVE",
    ])
      expect(scopes).toContain(used);
  });
});
