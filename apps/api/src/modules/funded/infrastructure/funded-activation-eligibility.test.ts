/**
 * PV-ROLLING-MODEL-002 Phase 6 (D17, design 7.3): the Funded eligibility rules, against a scripted
 * transaction. The PostgreSQL behaviour (held receipts, release, capacity race) is
 * `billing/funded-activation.integration.test.ts`.
 */
import type { DatabaseTransaction } from "@propfirm/database";
import { describe, expect, it } from "vitest";
import type { RollingEligibilityContext } from "../../billing/billing-port.js";
import {
  FundedActivationEligibility,
  checkFundedActivationEligibility,
} from "./funded-activation-eligibility.js";

/** Answers each query with the next canned row list and records the statements. */
function script(answers: Record<string, unknown>[][]) {
  const statements: string[] = [];
  const tx = {
    query: (text: string) => {
      statements.push(text);
      const rows = answers.shift() ?? [];
      return Promise.resolve({ rows, rowCount: rows.length });
    },
  } as unknown as DatabaseTransaction;
  return { tx, statements };
}

const shell = (overrides: Record<string, unknown> = {}) => ({
  user_id: "user",
  source_challenge_id: "challenge",
  status: "PENDING_ACTIVATION",
  mode: "UNIVERSAL",
  original_funded_size: "10000.00000000",
  challenge_type: "ONE_STEP",
  mapped: true,
  ...overrides,
});
const kyc = (count: number) => [{ count }];
const live = (count: number, cap: number | null) => [{ count, cap }];

describe("checkFundedActivationEligibility (D17)", () => {
  it("is ok for a mapped unpaid shell with approved KYC below the cap, with the origin plan and size", async () => {
    for (const plan of ["ONE_STEP", "TWO_STEP"] as const) {
      await expect(
        checkFundedActivationEligibility(
          script([[shell({ challenge_type: plan })], kyc(1), live(0, 1)]).tx,
          "funded",
        ),
      ).resolves.toEqual({ ok: true, userId: "user", plan, size: "10000.00000000" });
    }
    // A shell created while capacity was full is sellable once capacity allows (DEV-1).
    await expect(
      checkFundedActivationEligibility(
        script([[shell({ status: "FUNDED_ACTIVATION_PENDING" })], kyc(1), live(0, 1)]).tx,
        "funded",
      ),
    ).resolves.toMatchObject({ ok: true });
  });

  it.each([
    ["missing", []],
    ["unmapped (legacy) source", [shell({ mapped: false })]],
    ["already active", [shell({ status: "ACTIVE" })]],
    ["closed", [shell({ status: "CLOSED" })]],
    ["not Universal", [shell({ mode: "SCALING" })]],
    ["unknown origin plan", [shell({ challenge_type: "THREE_STEP" })]],
  ])(
    "refuses a shell that is %s as not pending, before reading KYC or capacity",
    async (_name, rows) => {
      const scripted = script([rows]);
      await expect(checkFundedActivationEligibility(scripted.tx, "funded")).resolves.toEqual({
        ok: false,
        reason: "FUNDED_ACTIVATION_NOT_PENDING",
      });
      expect(scripted.statements).toHaveLength(1);
    },
  );

  it("refuses without exactly one approved Challenge KYC case", async () => {
    for (const count of [0, 2])
      await expect(
        checkFundedActivationEligibility(script([[shell()], kyc(count)]).tx, "funded"),
      ).resolves.toEqual({ ok: false, reason: "FUNDED_KYC_NOT_APPROVED" });
  });

  it("refuses at or above the cap and when the cap is missing (fail closed)", async () => {
    for (const [count, cap] of [
      [1, 1],
      [3, 2],
      [0, null],
    ] as const)
      await expect(
        checkFundedActivationEligibility(
          script([[shell()], kyc(1), live(count, cap)]).tx,
          "funded",
        ),
      ).resolves.toEqual({ ok: false, reason: "FUNDED_CAPACITY_EXCEEDED" });
  });
});

describe("FundedActivationEligibility (rolling port)", () => {
  const context = (overrides: Partial<RollingEligibilityContext>): RollingEligibilityContext => ({
    obligationId: "obligation",
    subscriptionId: "subscription",
    userId: "user",
    scope: "FUNDED",
    purpose: "FUNDED_ACTIVATION",
    plan: "ONE_STEP",
    mode: "PAYMENT",
    nowText: "2026-11-04T00:00:00.000000Z",
    ...overrides,
  });
  const port = new FundedActivationEligibility();

  it("never gates the evaluation scope and runs no statement for it", async () => {
    const scripted = script([]);
    await expect(
      port.assertConfirmable(
        scripted.tx,
        context({ scope: "EVALUATION", purpose: "SUBSCRIPTION_PURCHASE" }),
      ),
    ).resolves.toEqual({ ok: true });
    expect(scripted.statements).toHaveLength(0);
  });

  it.each(["PAYMENT", "RELEASE"] as const)(
    "%s re-checks status, KYC and capacity of a Funded activation",
    async (mode) => {
      await expect(
        port.assertConfirmable(
          script([[{ funded_account_id: "funded" }], [shell()], kyc(1), live(0, 1)]).tx,
          context({ mode }),
        ),
      ).resolves.toEqual({ ok: true });
      await expect(
        port.assertConfirmable(
          script([[{ funded_account_id: "funded" }], [shell()], kyc(0)]).tx,
          context({ mode }),
        ),
      ).resolves.toEqual({ ok: false, reason: "FUNDED_KYC_NOT_APPROVED" });
      await expect(
        port.assertConfirmable(
          script([[{ funded_account_id: "funded" }], [shell()], kyc(1), live(1, 1)]).tx,
          context({ mode }),
        ),
      ).resolves.toEqual({ ok: false, reason: "FUNDED_CAPACITY_EXCEEDED" });
    },
  );

  it("holds a Funded context whose subscription names no Funded account, and never re-gates a renewal", async () => {
    await expect(
      port.assertConfirmable(script([[{ funded_account_id: null }]]).tx, context({})),
    ).resolves.toEqual({ ok: false, reason: "FUNDED_ACTIVATION_NOT_PENDING" });
    await expect(
      port.assertConfirmable(
        script([[{ funded_account_id: "funded" }]]).tx,
        context({ purpose: "SUBSCRIPTION_RENEWAL" }),
      ),
    ).resolves.toEqual({ ok: true });
  });
});
