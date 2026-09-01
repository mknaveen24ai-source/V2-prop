import { describe, expect, it } from "vitest";
import {
  DecideKycUseCase,
  type KycApplicationPort,
  type KycCaseSnapshot,
} from "./kyc-use-cases.js";

const KYC_CASE = Object.freeze({
  id: "case-1",
  userId: "user-1",
  status: "UNDER_REVIEW",
  submissionNumbers: Object.freeze([1]),
}) satisfies KycCaseSnapshot;

function testPort() {
  const decisions: Parameters<KycApplicationPort["recordDecisionAtomically"]>[0][] = [];
  let transitionCalls = 0;
  const port: KycApplicationPort = {
    loadCase: () => Promise.resolve(KYC_CASE),
    appendSubmission: () => Promise.resolve(),
    transition: () => {
      transitionCalls += 1;
      return Promise.resolve();
    },
    recordDecisionAtomically: (input) => {
      decisions.push(input);
      return Promise.resolve();
    },
  };
  return { port, decisions, transitionCalls: () => transitionCalls };
}

describe("KYC decision application validation", () => {
  it("rejects blank reasons before either persistence path is called", async () => {
    const state = testPort();
    await expect(
      new DecideKycUseCase(state.port).execute({
        caseId: "case-1",
        adminId: "admin-1",
        action: "REJECT",
        reasons: { internalReason: " ", customerSafeReason: "Identity could not be verified" },
      }),
    ).rejects.toMatchObject({ code: "KYC_INTERNAL_REASON_REQUIRED" });
    expect(state.decisions).toHaveLength(0);
    expect(state.transitionCalls()).toBe(0);
  });

  it.each([undefined, [], [" "]] as const)(
    "rejects empty resubmission correction evidence with zero mutation",
    async (requiredCorrections) => {
      const state = testPort();
      await expect(
        new DecideKycUseCase(state.port).execute({
          caseId: "case-1",
          adminId: "admin-1",
          action: "REQUEST_RESUBMISSION",
          reasons: {
            internalReason: "Unreadable document",
            customerSafeReason: "Please upload a readable document",
          },
          ...(requiredCorrections === undefined ? {} : { requiredCorrections }),
        }),
      ).rejects.toMatchObject({ code: "KYC_REQUIRED_CORRECTIONS_REQUIRED" });
      expect(state.decisions).toHaveLength(0);
      expect(state.transitionCalls()).toBe(0);
    },
  );

  it.each([
    {
      action: "APPROVE",
      reasons: { internalReason: "Verified", customerSafeReason: null },
      corrections: undefined,
      status: "APPROVED",
    },
    {
      action: "REJECT",
      reasons: { internalReason: "Private fraud signal", customerSafeReason: "Unable to verify" },
      corrections: undefined,
      status: "REJECTED",
    },
    {
      action: "REQUEST_RESUBMISSION",
      reasons: { internalReason: "Unreadable", customerSafeReason: "Upload a clearer image" },
      corrections: [" PROOF_OF_ADDRESS "],
      status: "RESUBMISSION_REQUIRED",
    },
  ] as const)("persists $action review and transition through one atomic port", async (example) => {
    const state = testPort();
    const result = await new DecideKycUseCase(state.port).execute({
      caseId: "case-1",
      adminId: "admin-1",
      action: example.action,
      reasons: example.reasons,
      ...(example.corrections === undefined ? {} : { requiredCorrections: example.corrections }),
    });

    expect(result.status).toBe(example.status);
    expect(state.decisions).toHaveLength(1);
    expect(state.decisions[0]).toMatchObject({
      caseId: "case-1",
      adminId: "admin-1",
      decision: example.action,
      expectedStatus: "UNDER_REVIEW",
      resultingStatus: example.status,
    });
    expect(state.decisions[0]?.reasons.internalReason).not.toBe(
      state.decisions[0]?.reasons.customerSafeReason,
    );
    expect(state.decisions[0]?.decidedAt).toBeInstanceOf(Date);
    expect(state.transitionCalls()).toBe(0);
  });
});
