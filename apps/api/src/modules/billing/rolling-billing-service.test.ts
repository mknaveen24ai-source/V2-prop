/**
 * Unit tests of the rolling billing service that need no database: input refusals happen before any
 * transaction, the decision core never writes for a replay or a repeated observation, and nothing
 * on the settlement path is allowed to use a savepoint or an external call.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseClient, DatabaseTransaction } from "@propfirm/database";
import { describe, expect, it, vi } from "vitest";
import {
  ALLOW_ALL_ELIGIBILITY,
  RollingBillingError,
  type RollingEligibilityPort,
} from "./billing-port.js";
import { decideRollingFulfillment, type RollingFulfillmentDeps } from "./rolling-fulfillment.js";
import { OFFERED_WEEKS, RollingBillingService } from "./rolling-billing-service.js";

const forbidden = () => {
  throw new Error("NO_DATABASE_ACCESS_EXPECTED");
};
const service = new RollingBillingService({
  database: { pool: { connect: forbidden }, query: forbidden } as unknown as DatabaseClient,
  clock: { now: () => new Date("2026-11-03T12:00:00.000Z") },
  orders: {} as never,
  fulfillment: {} as never,
});
const user = "11111111-1111-4111-8111-111111111111";

describe("RollingBillingService input refusals (before any transaction)", () => {
  const base = {
    userId: user,
    kind: "PURCHASE" as const,
    productId: "p",
    weeks: 1,
    idempotencyKey: "k",
  };

  it("offers exactly weeks 1 to 4 (no upper cap in the database, spec 4.1)", () => {
    expect([...OFFERED_WEEKS]).toEqual([1, 2, 3, 4]);
  });

  it.each([
    ["empty idempotency key", { ...base, idempotencyKey: "  " }, "IDEMPOTENCY_KEY_REQUIRED"],
    [
      "overlong idempotency key",
      { ...base, idempotencyKey: "k".repeat(201) },
      "IDEMPOTENCY_KEY_REQUIRED",
    ],
    [
      "purchase without a product",
      { userId: user, kind: "PURCHASE" as const, weeks: 1, idempotencyKey: "k" },
      "WEEKLY_PRODUCT_NOT_SALEABLE",
    ],
    [
      "renewal without a subscription",
      { userId: user, kind: "RENEWAL" as const, weeks: 1, idempotencyKey: "k" },
      "SUBSCRIPTION_NOT_FOUND",
    ],
    [
      "coupon with an explicit affiliate code",
      { ...base, couponCode: "SAVE", affiliateCode: "FRIEND" },
      "COUPON_AFFILIATE_MUTUALLY_EXCLUSIVE",
    ],
  ])("%s", async (_name, input, code) => {
    await expect(service.issue(input)).rejects.toMatchObject({ code });
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])("refuses %s weeks", async (weeks) => {
    await expect(service.issue({ ...base, weeks })).rejects.toMatchObject({
      code: "QUOTE_INPUT_INVALID",
    });
  });

  it("an Admin release validates identity and reason before any transaction", async () => {
    const audit = "22222222-2222-4222-8222-222222222222";
    await expect(
      service.releaseHeldReceipt("not-a-uuid", "o", {
        reason: "valid reason",
        auditEventId: audit,
      }),
    ).rejects.toMatchObject({ code: "BILLING_RELEASE_INPUT_INVALID" });
    await expect(
      service.releaseHeldReceipt(user, "o", { reason: "ab", auditEventId: audit }),
    ).rejects.toMatchObject({ code: "BILLING_RELEASE_INPUT_INVALID" });
    await expect(
      service.releaseHeldReceipt(user, "o", { reason: "valid reason", auditEventId: "x" }),
    ).rejects.toMatchObject({ code: "BILLING_RELEASE_INPUT_INVALID" });
  });

  it("a rolling invoice has no payment window and no external call is made by the clock helpers", () => {
    expect(() => service.assertInvoiceCreatable()).not.toThrow();
    expect(service.now().toISOString()).toBe("2026-11-03T12:00:00.000Z");
  });
});

describe("decideRollingFulfillment writes nothing for a replay or an already held obligation", () => {
  const deps: RollingFulfillmentDeps = {
    orders: {} as never,
    coupons: {} as never,
    discounts: {} as never,
    commissions: {} as never,
    eligibility: ALLOW_ALL_ELIGIBILITY,
  };
  const row = (state: string) => ({
    id: "o1",
    subscription_id: "s1",
    purpose: "SUBSCRIPTION_RENEWAL",
    idempotency_key: "k",
    amount: "14.99000000",
    commission_basis: "14.99000000",
    state,
    purchased_weeks: 1,
    discount_source: "NONE",
    attribution_period_id: null,
    invoice_issued_at: null,
    invoice_valid_until: null,
    review_reason: "INVOICE_VALIDITY_UNPROVEN",
  });
  function tx(state: string) {
    const statements: string[] = [];
    const transaction = {
      query: vi.fn((sql: string) => {
        statements.push(sql);
        return Promise.resolve({ rows: [row(state)], rowCount: 1 });
      }),
    } as unknown as DatabaseTransaction;
    return { transaction, statements };
  }
  const payment = {
    mode: "PAYMENT" as const,
    paymentId: "p1",
    invoice: { id: "i" } as never,
    verifiedAt: new Date(),
    fulfillment: {} as never,
    prepared: {} as never,
  };

  it.each(["SETTLED", "PROMOTED"])("%s is a replay: one read, no lock, no write", async (state) => {
    const { transaction, statements } = tx(state);
    await expect(decideRollingFulfillment(transaction, deps, payment)).resolves.toEqual({
      kind: "REPLAYED",
    });
    expect(statements).toHaveLength(1);
    expect(statements[0]).toMatch(/^\s*SELECT\b/);
  });

  it("REVIEW observed again keeps its reason and takes no lock", async () => {
    const { transaction, statements } = tx("REVIEW");
    const decision = await decideRollingFulfillment(transaction, deps, payment);
    expect(decision).toMatchObject({
      kind: "HELD",
      reason: "INVOICE_VALIDITY_UNPROVEN",
      authority: null,
      now: null,
    });
    expect(statements).toHaveLength(1);
  });

  it("a release needs REVIEW and a payment needs DUE (anything else is invalid)", async () => {
    const due = tx("DUE");
    await expect(
      decideRollingFulfillment(due.transaction, deps, {
        mode: "RELEASE",
        paymentId: "p1",
        fulfillment: {} as never,
        prepared: {} as never,
      }),
    ).rejects.toBeInstanceOf(RollingBillingError);
    const waived = tx("WAIVED");
    await expect(decideRollingFulfillment(waived.transaction, deps, payment)).rejects.toMatchObject(
      {
        code: "BILLING_OBLIGATION_STATE_INVALID",
      },
    );
  });

  it("the eligibility default allows and a deny port is a plain port", async () => {
    await expect(
      ALLOW_ALL_ELIGIBILITY.assertConfirmable({} as DatabaseTransaction, {} as never),
    ).resolves.toEqual({ ok: true });
    const deny: RollingEligibilityPort = {
      assertConfirmable: () => Promise.resolve({ ok: false, reason: "D17_TEST" }),
    };
    await expect(deny.assertConfirmable({} as DatabaseTransaction, {} as never)).resolves.toEqual({
      ok: false,
      reason: "D17_TEST",
    });
  });
});

describe("static guards of the settlement path", () => {
  /** The source without comments (the rules mention the words they forbid). */
  const read = (name: string) =>
    readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
  const files = ["./rolling-billing-service.ts", "./rolling-fulfillment.ts", "./billing-router.ts"];

  it("uses no savepoint (the database proves a grant by the top-level transaction id)", () => {
    for (const file of files) expect(read(file)).not.toMatch(/SAVEPOINT|withLifecycleSavepoint/i);
  });

  it("calls no payment provider, no HTTP client and sends no funds", () => {
    for (const file of files) {
      const text = read(file);
      expect(text).not.toMatch(
        /createInvoice|findInvoiceByOrderNumber|fetch\(|axios|undici|node:https?/,
      );
      expect(text).not.toMatch(/sendFunds|broadcastTransaction|transferFunds/);
    }
  });

  it("does not read the legacy commission inputs or the old calendar", () => {
    for (const file of ["./rolling-billing-service.ts", "./rolling-fulfillment.ts"]) {
      const text = read(file);
      expect(text).not.toMatch(
        /commission_override_pct|qualifying_purchase_count|affiliate_customer_links/,
      );
      expect(text).not.toMatch(/WeeklyBillingCalendar|upcomingPeriod|assertPaymentWindow/);
    }
  });
});

describe("RBS-LOCK-1 every paid_through writer is a known, lock-holding writer (design section 5)", () => {
  const repositoryRoot = fileURLToPath(new URL("../../../../../", import.meta.url));
  const roots = ["../../", "../../../../../packages/database/src"].map((relative) =>
    fileURLToPath(new URL(relative, import.meta.url)),
  );
  function sources(directory: string): string[] {
    return readdirSync(directory).flatMap((name) => {
      const path = join(directory, name);
      if (statSync(path).isDirectory())
        return name === "migrations" || name === "node_modules" || name === "dist"
          ? []
          : sources(path);
      return path.endsWith(".ts") && !/\.(test|d)\.ts$/.test(path) ? [path] : [];
    });
  }
  // The grant writer (rolling, takes the lifecycle chain) and the two legacy writers (through
  // `lockBillingSubscription`, which already holds the lifecycle lock).
  const allowed = [
    "packages/database/src/operations/subscription-authority.ts",
    "apps/api/src/modules/billing/weekly-billing-service.ts",
  ];

  it("finds no unlisted SQL assignment of paid_through", () => {
    const writers = roots
      .flatMap(sources)
      .filter((file) => /\bpaid_through\s*=(?!=)/.test(readFileSync(file, "utf8")))
      .map((file) => relative(repositoryRoot, file));
    expect(writers.filter((file) => !allowed.includes(file))).toEqual([]);
    expect(writers.length).toBeGreaterThanOrEqual(allowed.length);
  });
});
