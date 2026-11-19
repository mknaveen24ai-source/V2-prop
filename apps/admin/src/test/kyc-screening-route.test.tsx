import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { describe, expect, it } from "vitest";
import { App } from "../app/app";
import { adminSession, fail, installFetch, ok, trader } from "./fixtures";

const caseId = "00000000-0000-4000-8000-000000000031";
const timestamp = "2026-09-20T10:00:00.000Z";

function open(path: string) {
  render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={[path]}>
          <App />
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}
function requestBody(init: RequestInit): Record<string, unknown> {
  if (typeof init.body !== "string") throw new Error("Expected a JSON request body");
  return JSON.parse(init.body) as Record<string, unknown>;
}

function submission(overrides: Record<string, unknown> = {}) {
  return {
    id: "00000000-0000-4000-8000-000000000032",
    submissionNumber: 1,
    firstName: "Ada",
    lastName: "Lovelace",
    dateOfBirth: "1990-01-02",
    residentialAddress: "1 Private Street, Kyiv",
    countryCode: "CH",
    phone: "+15551234567",
    compliance: { countryRestricted: false, regionReviewRequired: false, ageCheck: "OK" },
    documents: [],
    ...overrides,
  };
}
function detail(
  status: string,
  extra: {
    submissions?: unknown[];
    screeningAttestations?: unknown[];
    screeningState?: unknown;
  } = {},
) {
  return {
    caseId,
    userId: trader.id,
    status,
    version: "2",
    submissions: extra.submissions ?? [submission()],
    screeningAttestations: extra.screeningAttestations ?? [],
    reviews: [],
    ...(extra.screeningState === undefined ? {} : { screeningState: extra.screeningState }),
  };
}
function install(body: unknown) {
  return installFetch((url) => {
    if (url.pathname.endsWith("/auth/sessions")) return ok([adminSession]);
    if (url.pathname.endsWith(`/kyc/${caseId}`)) return ok(body);
    if (url.pathname.endsWith(`/kyc/${caseId}/decision`)) return ok({ status: "APPROVED" });
    if (url.pathname.endsWith(`/kyc/${caseId}/screening`)) return ok({ outcome: "NO_MATCH" });
    return fail(404, "NOT_FOUND", "Not found");
  });
}
const decisionCall = (calls: ReturnType<typeof install>["calls"]) =>
  calls.find(({ url }) => url.pathname.endsWith(`/kyc/${caseId}/decision`));

async function fillDecision(action: string, reason = "Identity evidence reviewed") {
  fireEvent.change(await screen.findByLabelText("Decision"), { target: { value: action } });
  fireEvent.change(screen.getByLabelText(/Internal reason/), { target: { value: reason } });
}
function tick(...labels: string[]) {
  for (const label of labels) fireEvent.click(screen.getByLabelText(label));
}

describe("KYC compliance flags (F-03, D-41)", () => {
  it("warns the reviewer to check the region for a Ukrainian submission without blocking it", async () => {
    install(
      detail("UNDER_REVIEW", {
        submissions: [
          submission({
            countryCode: "UA",
            compliance: { countryRestricted: false, regionReviewRequired: true, ageCheck: "OK" },
          }),
        ],
      }),
    );
    open(`/kyc/${caseId}`);
    const flags = await screen.findByTestId("kyc-compliance-flags");
    expect(within(flags).getByText("Check the region before approving")).toBeInTheDocument();
    expect(flags).toHaveTextContent(/Occupied regions cannot be blocked by country code/);
    expect(within(flags).queryByText("Restricted country")).not.toBeInTheDocument();
  });

  it("flags a restricted country and a failed age check, and refuses to approve them in the form", async () => {
    const { calls } = install(
      detail("UNDER_REVIEW", {
        submissions: [
          submission({
            countryCode: "RU",
            compliance: {
              countryRestricted: true,
              regionReviewRequired: false,
              ageCheck: "UNDER_MINIMUM_AGE",
            },
          }),
        ],
      }),
    );
    open(`/kyc/${caseId}`);
    const flags = await screen.findByTestId("kyc-compliance-flags");
    expect(within(flags).getByText("Restricted country")).toBeInTheDocument();
    expect(within(flags).getByText("Date of birth fails the age check")).toBeInTheDocument();
    await fillDecision("APPROVE");
    tick(
      "Sanctions: OFAC",
      "PEP list",
      "I screened this applicant against the lists ticked above and the outcome is recorded accurately. Do not type names or other personal data here.",
    );
    fireEvent.change(screen.getByLabelText("Screening outcome"), { target: { value: "NO_MATCH" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit decision" }));
    expect(await screen.findByText(/fails the country or age check/)).toBeInTheDocument();
    expect(decisionCall(calls)).toBeUndefined();
  });

  it("shows no flags for a clean submission", async () => {
    install(detail("UNDER_REVIEW"));
    open(`/kyc/${caseId}`);
    await screen.findByText("Submission 1");
    expect(screen.queryByTestId("kyc-compliance-flags")).not.toBeInTheDocument();
  });
});

describe("KYC sanctions and PEP attestation (D-17, D-42)", () => {
  const CONFIRM =
    "I screened this applicant against the lists ticked above and the outcome is recorded accurately. Do not type names or other personal data here.";

  it("will not approve without a recorded screening result", async () => {
    const { calls } = install(detail("UNDER_REVIEW"));
    open(`/kyc/${caseId}`);
    await fillDecision("APPROVE");
    fireEvent.click(screen.getByRole("button", { name: "Submit decision" }));
    expect(
      await screen.findByText(/Record the sanctions and PEP screening result/),
    ).toBeInTheDocument();
    expect(decisionCall(calls)).toBeUndefined();
  });

  it.each([
    ["no outcome chosen", [], "", /Choose the screening outcome/],
    ["no list ticked", [], "NO_MATCH", /Tick every list you checked/],
    [
      "PEP list missing",
      ["Sanctions: OFAC"],
      "NO_MATCH",
      /cover the PEP list and at least one sanctions list/,
    ],
    [
      "no sanctions list",
      ["PEP list"],
      "NO_MATCH",
      /cover the PEP list and at least one sanctions list/,
    ],
    ["a match", ["Sanctions: OFAC", "PEP list"], "SANCTIONS_MATCH", /cannot be approved/],
  ])("rejects an approval with %s", async (_label, lists, outcome, message) => {
    const { calls } = install(detail("UNDER_REVIEW"));
    open(`/kyc/${caseId}`);
    await fillDecision("APPROVE");
    tick(...lists, CONFIRM);
    if (outcome !== "")
      fireEvent.change(screen.getByLabelText("Screening outcome"), { target: { value: outcome } });
    else fireEvent.click(screen.getByLabelText("No hit"));
    fireEvent.click(screen.getByRole("button", { name: "Submit decision" }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(decisionCall(calls)).toBeUndefined();
  });

  it("requires the explicit confirmation that the applicant was screened", async () => {
    const { calls } = install(detail("UNDER_REVIEW"));
    open(`/kyc/${caseId}`);
    await fillDecision("APPROVE");
    tick("Sanctions: OFAC", "PEP list");
    fireEvent.change(screen.getByLabelText("Screening outcome"), { target: { value: "NO_MATCH" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit decision" }));
    expect(await screen.findByText(/Confirm that you screened this applicant/)).toBeInTheDocument();
    expect(decisionCall(calls)).toBeUndefined();
  });

  it("approves with the screening codes and the case version", async () => {
    const { calls } = install(detail("UNDER_REVIEW"));
    open(`/kyc/${caseId}`);
    await fillDecision("APPROVE");
    tick("Sanctions: OFAC", "Sanctions: UN", "PEP list", "No hit", CONFIRM);
    fireEvent.change(screen.getByLabelText("Screening outcome"), { target: { value: "NO_MATCH" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit decision" }));
    await waitFor(() => expect(decisionCall(calls)).toBeDefined());
    expect(requestBody(decisionCall(calls)!.init)).toEqual({
      expectedVersion: "2",
      action: "APPROVE",
      internalReason: "Identity evidence reviewed",
      customerSafeReason: null,
      requiredCorrections: [],
      screening: {
        outcome: "NO_MATCH",
        listsChecked: ["SANCTIONS_OFAC", "SANCTIONS_UN", "PEP"],
        reasonCodes: ["NO_HIT"],
      },
    });
  });

  it("rejects without screening, and records a match found while rejecting", async () => {
    const { calls } = install(detail("UNDER_REVIEW"));
    open(`/kyc/${caseId}`);
    await fillDecision("REJECT");
    fireEvent.change(screen.getByLabelText(/Customer-safe reason/), {
      target: { value: "We could not verify your identity." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit decision" }));
    await waitFor(() => expect(decisionCall(calls)).toBeDefined());
    expect(requestBody(decisionCall(calls)!.init)).not.toHaveProperty("screening");
  });

  it("records a match found while rejecting", async () => {
    const { calls } = install(detail("UNDER_REVIEW"));
    open(`/kyc/${caseId}`);
    await fillDecision("REJECT");
    fireEvent.change(screen.getByLabelText(/Customer-safe reason/), {
      target: { value: "We could not verify your identity." },
    });
    tick("Sanctions: OFAC", "Confirmed hit", CONFIRM);
    fireEvent.change(screen.getByLabelText("Screening outcome"), {
      target: { value: "SANCTIONS_MATCH" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit decision" }));
    await waitFor(() => expect(decisionCall(calls)).toBeDefined());
    expect(requestBody(decisionCall(calls)!.init)).toMatchObject({
      action: "REJECT",
      screening: {
        outcome: "SANCTIONS_MATCH",
        listsChecked: ["SANCTIONS_OFAC"],
        reasonCodes: ["CONFIRMED_HIT"],
      },
    });
  });

  it("shows the recorded results, and offers to record one only for an approved case", async () => {
    install(
      detail("UNDER_REVIEW", {
        screeningAttestations: [
          {
            id: "00000000-0000-4000-8000-000000000033",
            submissionId: "00000000-0000-4000-8000-000000000032",
            adminId: "00000000-0000-4000-8000-000000000001",
            outcome: "POSSIBLE_MATCH",
            listsChecked: ["PEP"],
            reasonCodes: ["ESCALATED_FOR_REVIEW"],
            attestedAt: timestamp,
          },
        ],
      }),
    );
    open(`/kyc/${caseId}`);
    expect(await screen.findByText("POSSIBLE MATCH")).toBeInTheDocument();
    expect(screen.getByText(/ESCALATED_FOR_REVIEW/)).toBeInTheDocument();
    expect(screen.queryByRole("form", { name: "Record screening result" })).not.toBeInTheDocument();
  });

  it("records a screening result on an approved case that predates the attestation", async () => {
    const { calls } = install(detail("APPROVED"));
    open(`/kyc/${caseId}`);
    expect(
      await screen.findByText(/No screening result is recorded. Payout release stays blocked/),
    ).toBeInTheDocument();
    const form = screen.getByRole("form", { name: "Record screening result" });
    fireEvent.click(within(form).getByRole("button", { name: "Record screening result" }));
    expect(
      await within(form).findByText(/Record the sanctions and PEP screening result/),
    ).toBeInTheDocument();
    tick("Sanctions: EU", "PEP list", CONFIRM);
    fireEvent.change(screen.getByLabelText("Screening outcome"), { target: { value: "NO_MATCH" } });
    fireEvent.click(within(form).getByRole("button", { name: "Record screening result" }));
    await waitFor(() =>
      expect(calls.some(({ url }) => url.pathname.endsWith(`/kyc/${caseId}/screening`))).toBe(true),
    );
    const call = calls.find(({ url }) => url.pathname.endsWith(`/kyc/${caseId}/screening`));
    expect(requestBody(call!.init)).toEqual({
      screening: { outcome: "NO_MATCH", listsChecked: ["SANCTIONS_EU", "PEP"], reasonCodes: [] },
    });
  });
});

describe("KYC matches in force (F-04B)", () => {
  const otherCase = "abcdef12-0000-4000-8000-000000000099";
  const adminId = "00000000-0000-4000-8000-000000000001";
  const submissionId = "00000000-0000-4000-8000-000000000032";
  const matchHere = "00000000-0000-4000-8000-0000000000a1";
  const matchElsewhere = "00000000-0000-4000-8000-0000000000a2";
  const cleared = "00000000-0000-4000-8000-0000000000a3";
  const CONFIRM =
    "I screened this applicant against the lists ticked above and the outcome is recorded accurately. Do not type names or other personal data here.";
  function entry(id: string, outcome: string, entryCase: string, inForce: boolean) {
    return {
      id,
      submissionId,
      adminId,
      outcome,
      listsChecked: ["PEP"],
      reasonCodes: [],
      attestedAt: timestamp,
      caseId: entryCase,
      inForce,
    };
  }
  const inForceDetail = (state: Record<string, unknown> = {}) =>
    detail("APPROVED", {
      screeningAttestations: [
        entry(matchHere, "SANCTIONS_MATCH", caseId, true),
        entry(matchElsewhere, "PEP_MATCH", otherCase, true),
        entry(cleared, "POSSIBLE_MATCH", caseId, false),
      ],
      screeningState: {
        state: "MATCH",
        clearable: true,
        matchIdsInForce: [matchHere, matchElsewhere],
        ...state,
      },
    });
  const screeningCall = (calls: ReturnType<typeof install>["calls"]) =>
    calls.find(({ url }) => url.pathname.endsWith(`/kyc/${caseId}/screening`));
  async function openInForce() {
    const handle = install(inForceDetail());
    open(`/kyc/${caseId}`);
    const form = await screen.findByRole("form", { name: "Record screening result" });
    return { ...handle, form };
  }
  function fillClearance(form: HTMLElement, ...boxes: HTMLElement[]) {
    for (const label of ["Sanctions: EU", "PEP list", "False positive cleared"])
      fireEvent.click(within(form).getByLabelText(label));
    fireEvent.click(within(form).getByLabelText(CONFIRM));
    fireEvent.change(within(form).getByLabelText("Screening outcome"), {
      target: { value: "NO_MATCH" },
    });
    for (const box of boxes) fireEvent.click(box);
  }

  it("labels each match In force or Cleared and links a match from another case", async () => {
    install(inForceDetail());
    open(`/kyc/${caseId}`);
    await screen.findByRole("form", { name: "Record screening result" });
    expect(screen.getAllByText("In force")).toHaveLength(2);
    expect(screen.getAllByText("Cleared")).toHaveLength(1);
    const link = screen.getByRole("link", { name: "Case abcdef12" });
    expect(link).toHaveAttribute("href", `/kyc/${otherCase}`);
    expect(screen.getAllByText("This case").length).toBeGreaterThan(0);
  });

  it("lists the matches in force as checkboxes and sends the ticked ids", async () => {
    const { calls, form } = await openInForce();
    const group = within(form).getByRole("group", { name: "Matches in force" });
    const boxes = within(group).getAllByRole("checkbox");
    expect(boxes).toHaveLength(2);
    fillClearance(form, ...boxes);
    fireEvent.click(within(form).getByRole("button", { name: "Record screening result" }));
    await waitFor(() => expect(screeningCall(calls)).toBeDefined());
    expect(requestBody(screeningCall(calls)!.init)).toEqual({
      screening: {
        outcome: "NO_MATCH",
        listsChecked: ["SANCTIONS_EU", "PEP"],
        reasonCodes: ["FALSE_POSITIVE_CLEARED"],
        reviewedMatchIds: [matchHere, matchElsewhere],
      },
    });
  });

  it("will not send a clearance with a match in force left unticked", async () => {
    const { calls, form } = await openInForce();
    const group = within(form).getByRole("group", { name: "Matches in force" });
    fillClearance(form, within(group).getAllByRole("checkbox")[0]!);
    fireEvent.click(within(form).getByRole("button", { name: "Record screening result" }));
    expect(
      await within(form).findByText("Tick every match in force that you reviewed."),
    ).toBeInTheDocument();
    expect(screeningCall(calls)).toBeUndefined();
  });

  it("will not send a plain no-match while a match is in force", async () => {
    const { calls, form } = await openInForce();
    for (const label of ["Sanctions: EU", "PEP list"])
      fireEvent.click(within(form).getByLabelText(label));
    fireEvent.click(within(form).getByLabelText(CONFIRM));
    fireEvent.change(within(form).getByLabelText("Screening outcome"), {
      target: { value: "NO_MATCH" },
    });
    fireEvent.click(within(form).getByRole("button", { name: "Record screening result" }));
    expect(
      await within(form).findByText(/A match is in force for this person/),
    ).toBeInTheDocument();
    expect(screeningCall(calls)).toBeUndefined();
  });

  it("shows a warning instead of the checklist for a confirmed hit", async () => {
    install(inForceDetail({ clearable: false }));
    open(`/kyc/${caseId}`);
    const form = await screen.findByRole("form", { name: "Record screening result" });
    expect(
      within(form).getByText("A confirmed hit is on file for this person. It cannot be cleared."),
    ).toBeInTheDocument();
    expect(within(form).queryByRole("group", { name: "Matches in force" })).not.toBeInTheDocument();
  });

  it("shows no checklist when nothing is in force", async () => {
    install(
      detail("APPROVED", {
        screeningState: { state: "CLEAR", clearable: true, matchIdsInForce: [] },
      }),
    );
    open(`/kyc/${caseId}`);
    await screen.findByRole("form", { name: "Record screening result" });
    expect(screen.queryByRole("group", { name: "Matches in force" })).not.toBeInTheDocument();
  });

  it("reloads the case when the server refuses a clearance that missed a match", async () => {
    let loads = 0;
    const { calls } = installFetch((url) => {
      if (url.pathname.endsWith("/auth/sessions")) return ok([adminSession]);
      if (url.pathname.endsWith(`/kyc/${caseId}`)) {
        loads += 1;
        return ok(inForceDetail());
      }
      if (url.pathname.endsWith(`/kyc/${caseId}/screening`))
        return fail(
          403,
          "SANCTIONS_CLEARANCE_REVIEW_MISMATCH",
          "Another sanctions or PEP match is in force for this person that this clearance did not review. Reload the case, review every match in force and record the clearance again.",
        );
      return fail(404, "NOT_FOUND", "Not found");
    });
    open(`/kyc/${caseId}`);
    const form = await screen.findByRole("form", { name: "Record screening result" });
    const group = within(form).getByRole("group", { name: "Matches in force" });
    fillClearance(form, ...within(group).getAllByRole("checkbox"));
    fireEvent.click(within(form).getByRole("button", { name: "Record screening result" }));
    expect(await screen.findByText(/Action not confirmed: Another sanctions/)).toBeInTheDocument();
    await waitFor(() => expect(loads).toBe(2));
    expect(screeningCall(calls)).toBeDefined();
  });

  it("explains a refused clearance that gave no reason", async () => {
    installFetch((url) => {
      if (url.pathname.endsWith("/auth/sessions")) return ok([adminSession]);
      if (url.pathname.endsWith(`/kyc/${caseId}`)) return ok(detail("UNDER_REVIEW"));
      if (url.pathname.endsWith(`/kyc/${caseId}/decision`))
        return fail(403, "SANCTIONS_CLEARANCE_REASON_REQUIRED", "raw server text");
      return fail(404, "NOT_FOUND", "Not found");
    });
    open(`/kyc/${caseId}`);
    await fillDecision("APPROVE");
    tick("Sanctions: OFAC", "PEP list", CONFIRM);
    fireEvent.change(screen.getByLabelText("Screening outcome"), { target: { value: "NO_MATCH" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit decision" }));
    expect(
      await screen.findByText(/Tick False positive cleared and every match you reviewed/),
    ).toBeInTheDocument();
  });

  it("corrects the two lines of old copy", async () => {
    install(detail("APPROVED"));
    open(`/kyc/${caseId}`);
    await screen.findByRole("form", { name: "Record screening result" });
    expect(
      screen.getByText(
        /A match blocks payouts and new Funded accounts for this person until it is cleared\./,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/A match stays in force until it is cleared as a false positive\./),
    ).toBeInTheDocument();
    expect(screen.queryByText(/replaces the earlier one/)).not.toBeInTheDocument();
  });
});
