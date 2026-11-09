/**
 * PV-ROLLING-MODEL-002 Phase 10 (design 6, V36): the retirement scan.
 *
 * Phase 10 deleted the calendar billing model's executable code. This guard keeps it deleted: a
 * forbidden symbol may appear in production source only through an explicit allow-map entry that
 * names the file and the reason, an allow entry that no longer matches fails (a stale allowance is a
 * hole), the retired candidate files must stay absent, and no retired billing route may be declared.
 * Test files are not scanned: they may assert the absence of a symbol or seed history through the
 * legacy-history seam.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SELF = relative(ROOT, fileURLToPath(import.meta.url))
  .split(sep)
  .join("/");

interface Forbidden {
  readonly name: string;
  readonly pattern: RegExp;
}

const FORBIDDEN: readonly Forbidden[] = [
  { name: "WeeklyBillingCalendar", pattern: /\bWeeklyBillingCalendar\b/ },
  { name: "WeeklyBillingService", pattern: /\bWeeklyBillingService\b/ },
  { name: "weeklyProduct", pattern: /\bweeklyProduct\b/ },
  { name: "unlockFee", pattern: /\bunlockFee\b/ },
  { name: "WEEKLY_AFFILIATE_RATES", pattern: /\bWEEKLY_AFFILIATE_RATES\b/ },
  { name: "FUNDED_UNLOCK", pattern: /\bFUNDED_UNLOCK\b/ },
  { name: "expireDueSubscriptions", pattern: /\bexpireDueSubscriptions\b/ },
  { name: "unlockAccount", pattern: /\bunlockAccount\b/ },
  { name: "UNIVERSAL_ROLLING_7_DAY", pattern: /\bUNIVERSAL_ROLLING_7_DAY\b/ },
  { name: "INTERVAL '30 days'", pattern: /\bINTERVAL\s+'30 days'/i },
  { name: "FundedInactivityWorker", pattern: /\bFundedInactivityWorker\b/ },
  { name: "paymentWindowOpen", pattern: /\bpaymentWindowOpen\b/ },
  { name: "cycleOpen", pattern: /\bcycleOpen\b/ },
];

/** symbol -> repository-relative file -> why the remaining mention is not live retired policy. */
const ALLOWED: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  FUNDED_UNLOCK: {
    "apps/api/src/modules/coupons/admin-coupon.controller.ts":
      "KEEP-HISTORY: deactivating a stored calendar campaign filters the retired purpose out before pricing",
    "apps/api/src/modules/commerce/infrastructure/drizzle-payment-persistence.ts":
      "KEEP-HISTORY: a late provider event for an already issued unlock invoice still resolves to its payment",
    "packages/database/src/schema/billing/subscriptions.ts":
      "KEEP-HISTORY: the immutable obligation purpose CHECK keeps validating settled unlock rows",
    "packages/database/src/schema/commerce/coupons.ts":
      "KEEP-HISTORY: old campaign terms stay readable; migration 0068 refuses new unlock purposes",
    "packages/database/src/schema/commerce/payments.ts":
      "KEEP-HISTORY: payments_purpose_check keeps the value; migration 0068 refuses new rows",
  },
  unlockFee: {
    "packages/database/src/schema/billing/subscriptions.ts":
      "KEEP-HISTORY: column mapping of the paid-contract evidence (never dropped, spec 22 OI-5)",
    "packages/contracts/src/rolling-billing/index.ts":
      "comment only: states that no unlockFee key exists in the rolling DTO",
  },
  paymentWindowOpen: {
    "packages/contracts/src/rolling-billing/index.ts":
      "comment only: states that no paymentWindowOpen key exists in the rolling DTO",
  },
  cycleOpen: {
    "packages/contracts/src/rolling-billing/index.ts":
      "comment only: states that no cycleOpen key exists in the rolling DTO",
  },
  weeklyProduct: {
    "packages/database/src/test-utils/rolling-adoption-fixtures.ts":
      "local fixture helper that selects the WEEKLY catalog row; not the removed shared function",
  },
  "INTERVAL '30 days'": {
    "packages/database/src/test-utils/fraud-fixtures.ts":
      "fraud fixture timestamp, unrelated to funded inactivity",
    "tools/test-harness/seed/phases.ts": "coupon campaign start date in the seed, unrelated",
  },
};

/** Whole files the retirement removed; none may come back. */
const RETIRED_FILES: readonly string[] = [
  "packages/shared/src/time/weekly-billing.ts",
  "packages/shared/src/time/weekly-billing.test.ts",
  "apps/api/src/modules/billing/weekly-billing-service.ts",
  "apps/api/src/modules/billing/weekly-billing.integration.test.ts",
  "apps/api/src/modules/billing/billing-api.controller.ts",
  "apps/api/src/modules/billing/billing-http.integration.test.ts",
  "apps/worker/src/funded-inactivity.ts",
  "apps/worker/src/funded-inactivity.integration.test.ts",
  "apps/web/src/test/weekly-billing-ui.test.tsx",
];

const EXTENSION = /\.(ts|tsx|mjs|js)$/;
const TEST_FILE = /\.(test|integration\.test)\.(ts|tsx|mjs|js)$/;
const SKIPPED_DIRECTORIES = new Set(["node_modules", "dist", "build", "coverage", ".turbo"]);

function walk(directory: string, out: string[]): void {
  if (!existsSync(directory)) return;
  for (const name of readdirSync(directory)) {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(name)) walk(path, out);
    } else if (EXTENSION.test(name) && !TEST_FILE.test(name)) {
      out.push(path);
    }
  }
}

function productionFiles(): { readonly path: string; readonly text: string }[] {
  const roots: string[] = [];
  for (const group of ["apps", "packages"]) {
    const base = join(ROOT, group);
    for (const name of readdirSync(base)) roots.push(join(base, name, "src"));
  }
  roots.push(join(ROOT, "tools"), join(ROOT, "security-tests", "lib"), join(ROOT, "tests"));
  const files: string[] = [];
  for (const root of roots) walk(root, files);
  return files
    .map((file) => relative(ROOT, file).split(sep).join("/"))
    .filter((path) => path !== SELF)
    .map((path) => ({ path, text: readFileSync(join(ROOT, path), "utf8") }));
}

const FILES = productionFiles();

describe("Phase 10 legacy billing retirement scan (V36)", () => {
  it("scans the production source of every workspace", () => {
    expect(FILES.length).toBeGreaterThan(500);
    expect(FILES.some((file) => file.path === "apps/api/src/app.module.ts")).toBe(true);
    expect(FILES.some((file) => file.path.startsWith("packages/shared/src/"))).toBe(true);
    expect(FILES.some((file) => file.path.startsWith("apps/web/src/"))).toBe(true);
  });

  it.each(FORBIDDEN.map((symbol) => [symbol.name, symbol] as const))(
    "%s appears only where the allow-map says why",
    (name, symbol) => {
      const allowed = ALLOWED[name] ?? {};
      const strays = FILES.filter((file) => symbol.pattern.test(file.text))
        .map((file) => file.path)
        .filter((path) => allowed[path] === undefined);
      expect(strays).toEqual([]);
    },
  );

  it("every allow-map entry still matches, has a reason and names an existing file", () => {
    for (const [name, entries] of Object.entries(ALLOWED)) {
      const symbol = FORBIDDEN.find((candidate) => candidate.name === name);
      expect(symbol, `allow-map symbol ${name} is not forbidden`).toBeDefined();
      for (const [path, reason] of Object.entries(entries)) {
        expect(reason.length, `${name} ${path}`).toBeGreaterThan(20);
        const file = FILES.find((candidate) => candidate.path === path);
        expect(
          file,
          `stale allow entry (file missing or not scanned): ${name} ${path}`,
        ).toBeDefined();
        expect(
          symbol!.pattern.test(file!.text),
          `stale allow entry (symbol gone): ${name} ${path}`,
        ).toBe(true);
      }
    }
  });

  it("the retired candidate files are absent", () => {
    const back = RETIRED_FILES.filter((path) => existsSync(join(ROOT, path)));
    expect(back).toEqual([]);
  });

  it("declares no retired calendar billing route", () => {
    const controllers = FILES.filter(
      (file) =>
        /modules\/(billing|commerce|coupons)\//.test(file.path) && /@Controller\(/.test(file.text),
    );
    expect(controllers.length).toBeGreaterThan(3);
    const retired = [
      /\bcoupons\/preview\b/,
      /\bsubscriptions\/:id\/obligations\b/,
      /\bsubscriptions\/:id\/eligibility\b/,
    ];
    const declared: string[] = [];
    for (const file of controllers) {
      for (const match of file.text.matchAll(
        /@(?:Get|Post|Patch|Put|Delete)\(\s*["'`]([^"'`]*)["'`]/g,
      )) {
        const path = match[1] ?? "";
        if (retired.some((pattern) => pattern.test(path))) declared.push(`${file.path}:${path}`);
      }
    }
    expect(declared).toEqual([]);
  });

  it("the shared time barrel no longer exports the calendar", () => {
    const barrel = readFileSync(join(ROOT, "packages/shared/src/time/index.ts"), "utf8");
    expect(barrel).not.toMatch(/weekly-billing|WeeklyBillingCalendar|UTC_WEEK/);
    expect(barrel).toMatch(/rolling-subscription/);
  });
});
