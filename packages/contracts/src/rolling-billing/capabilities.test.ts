import { describe, expect, it } from "vitest";
import {
  ROLLING_BILLING_CAPABILITY_ROUTES,
  adminRollingBillingCapabilitiesResponseSchema,
  rollingBillingCapabilitiesResponseSchema,
  rollingBillingCapabilitiesSchema,
} from "./capabilities.js";

const BASE = {
  model: "ROLLING",
  phase: "LIVE",
  generation: "1",
  rollingSale: true,
  fundedActivation: true,
  affiliateWithdrawals: true,
  payoutProceed: true,
  twoStepSale: true,
  asOf: "2026-11-08T12:00:00.123456Z",
} as const;

describe("rolling billing capabilities contract", () => {
  it("accepts every phase with its generation and an exact database instant", () => {
    for (const phase of ["PREPARING", "FROZEN", "LIVE"] as const)
      expect(rollingBillingCapabilitiesSchema.safeParse({ ...BASE, phase }).success).toBe(true);
    expect(rollingBillingCapabilitiesSchema.safeParse({ ...BASE, generation: "0" }).success).toBe(
      true,
    );
    expect(rollingBillingCapabilitiesResponseSchema.parse({ data: BASE }).data.asOf).toBe(
      BASE.asOf,
    );
  });

  it("is strict: unknown keys, wrong model, numeric generation and bad instants are refused", () => {
    expect(rollingBillingCapabilitiesSchema.safeParse({ ...BASE, extra: true }).success).toBe(
      false,
    );
    expect(rollingBillingCapabilitiesSchema.safeParse({ ...BASE, model: "WEEKLY" }).success).toBe(
      false,
    );
    expect(rollingBillingCapabilitiesSchema.safeParse({ ...BASE, generation: 1 }).success).toBe(
      false,
    );
    expect(rollingBillingCapabilitiesSchema.safeParse({ ...BASE, generation: "2" }).success).toBe(
      false,
    );
    expect(
      rollingBillingCapabilitiesSchema.safeParse({ ...BASE, asOf: "2026-11-08T12:00:00" }).success,
    ).toBe(false);
    expect(
      rollingBillingCapabilitiesSchema.safeParse({ ...BASE, rollingSale: "yes" }).success,
    ).toBe(false);
    expect(
      rollingBillingCapabilitiesResponseSchema.safeParse({ data: BASE, meta: {} }).success,
    ).toBe(false);
  });

  it("the Admin envelope requires meta.requestId; the Trader envelope is data only", () => {
    expect(
      adminRollingBillingCapabilitiesResponseSchema.safeParse({
        data: BASE,
        meta: { requestId: "request_1234567890abcdef" },
      }).success,
    ).toBe(true);
    expect(adminRollingBillingCapabilitiesResponseSchema.safeParse({ data: BASE }).success).toBe(
      false,
    );
    expect(rollingBillingCapabilitiesResponseSchema.safeParse({ data: BASE }).success).toBe(true);
  });

  it("names both routes and carries no calendar vocabulary", () => {
    expect(ROLLING_BILLING_CAPABILITY_ROUTES).toEqual({
      trader: "/billing/capabilities",
      admin: "/admin/billing/capabilities",
    });
    expect(Object.keys(BASE).join(",")).not.toMatch(/monday|window|unlock|anchor/i);
  });
});
