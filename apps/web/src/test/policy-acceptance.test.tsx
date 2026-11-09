import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PolicyAcceptanceGate } from "../components/policy-acceptance-gate";
import { createPublicApiClient } from "../lib/api-client";
import { issueRollingPurchase } from "../lib/rolling-billing-api";
import type { PolicyPageView, PolicyVersionContent, TraderPolicyStatus } from "../lib/policy-api";
import { PolicyRoute } from "../routes/policy-route";

type Handler = (init: RequestInit | undefined) => Response;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const routes = new Map<string, Handler>();
let fetchMock: ReturnType<typeof vi.fn>;

/** Path and query of a request URL, whatever API base URL the build configures. */
function pathOf(url: unknown): string {
  const parsed = new URL(String(url), "http://localhost");
  return parsed.pathname + parsed.search;
}

function respond(path: string, handler: Handler) {
  routes.set(path, handler);
}

function calls(path: string): (RequestInit | undefined)[] {
  return fetchMock.mock.calls
    .filter(([url]) => pathOf(url) === path)
    .map(([, init]) => init as RequestInit | undefined);
}

const terms = {
  id: "11111111-1111-4111-8111-111111111111",
  documentType: "TERMS",
  version: "2026-11",
  title: "Terms of Service",
  contentSha256: "a".repeat(64),
  effectiveAt: "2026-11-01T00:00:00.000Z",
  accepted: false,
} as const;
const risk = {
  ...terms,
  id: "22222222-2222-4222-8222-222222222222",
  documentType: "RISK_DISCLOSURE",
  title: "Risk Disclosure",
} as const;
const blocked: TraderPolicyStatus = {
  required: [terms, risk],
  outstanding: [terms, risk],
  blocked: true,
};
const clear: TraderPolicyStatus = {
  required: [
    { ...terms, accepted: true },
    { ...risk, accepted: true },
  ],
  outstanding: [],
  blocked: false,
};

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <PolicyAcceptanceGate />
      <Routes>
        <Route path="/legal/:slug" element={<PolicyRoute />} />
        <Route path="*" element={<p>Page</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  routes.clear();
  fetchMock = vi.fn((url: string, init?: RequestInit) => {
    const handler = routes.get(pathOf(url));
    return Promise.resolve(handler ? handler(init) : json(404, { error: { code: "NOT_FOUND" } }));
  });
  vi.spyOn(window, "fetch").mockImplementation(fetchMock as unknown as typeof window.fetch);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("D-49 checkout confirmation", () => {
  it("sends the checkout policy acceptance with the rolling purchase", async () => {
    const id = "0b1b4f3e-8f4e-4a53-9b0b-1c5b6f0a1001";
    respond("/api/v1/billing/subscriptions", () =>
      json(201, {
        data: {
          subscriptionId: id,
          obligationId: id,
          purpose: "SUBSCRIPTION_PURCHASE",
          purchasedWeeks: 1,
          durationSeconds: "604800",
          unitPrice: "14.99000000",
          baseAmount: "14.99000000",
          discountAmount: "0.00000000",
          amount: "14.99000000",
          currency: "USD",
          discountSource: "NONE",
          commissionCategory: "FIRST_PURCHASE",
          priceVersionId: id,
          evaluationChallengeId: null,
          state: "DUE",
        },
      }),
    );
    await issueRollingPurchase({ productId: id, weeks: 1, acceptCheckoutPolicies: true }, "key-1");
    const [init] = calls("/api/v1/billing/subscriptions");
    expect(JSON.parse(init?.body as string)).toEqual({
      productId: id,
      weeks: 1,
      acceptCheckoutPolicies: true,
    });
    expect(new Headers(init?.headers).get("idempotency-key")).toBe("key-1");
  });
});

describe("L-03 policy re-acceptance gate", () => {
  it("does not query policy status outside the trader area", async () => {
    respond("/api/v1/me/policies", () => json(200, { data: blocked }));
    renderAt("/login");
    await screen.findByText("Page");
    expect(calls("/api/v1/me/policies")).toHaveLength(0);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("stays closed when every current version is accepted", async () => {
    respond("/api/v1/me/policies", () => json(200, { data: clear }));
    renderAt("/app/payouts");
    await waitFor(() => expect(calls("/api/v1/me/policies")).toHaveLength(1));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("blocks the trader area until the outstanding versions are accepted", async () => {
    respond("/api/v1/me/policies", () => json(200, { data: blocked }));
    respond("/api/v1/me/policies/accept", () => json(200, { data: clear }));
    renderAt("/app");
    const dialog = await screen.findByRole("alertdialog", { name: "Review updated documents" });
    expect(dialog).toHaveTextContent("Terms of Service · version 2026-11");
    expect(screen.getByRole("link", { name: "Terms of Service" })).toHaveAttribute(
      "href",
      "/legal/terms?version=2026-11",
    );
    expect(screen.getByRole("link", { name: "Risk Disclosure" })).toHaveAttribute(
      "href",
      "/legal/risk-disclosure?version=2026-11",
    );
    const accept = screen.getByRole("button", { name: "Accept and continue" });
    expect(accept).toBeDisabled();
    fireEvent.click(
      screen.getByRole("checkbox", { name: "I have read and accept these versions." }),
    );
    fireEvent.click(accept);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    const [init] = calls("/api/v1/me/policies/accept");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(init?.body as string)).toEqual({ documentIds: [terms.id, risk.id] });
  });

  it("re-reads the outstanding versions when the accepted one is no longer current", async () => {
    respond("/api/v1/me/policies", () => json(200, { data: blocked }));
    respond("/api/v1/me/policies/accept", () =>
      json(409, {
        error: {
          code: "POLICY_DOCUMENT_NOT_CURRENT",
          message: "Only the current version of each document can be accepted.",
        },
      }),
    );
    renderAt("/app");
    await screen.findByRole("alertdialog");
    fireEvent.click(
      screen.getByRole("checkbox", { name: "I have read and accept these versions." }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Accept and continue" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "A newer version was published. Review it and accept again.",
    );
    await waitFor(() => expect(calls("/api/v1/me/policies")).toHaveLength(2));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });

  it("opens when any API request is refused for outstanding acceptance", async () => {
    let status = clear;
    respond("/api/v1/me/policies", () => json(200, { data: status }));
    respond("/api/v1/payouts", () =>
      json(403, { error: { code: "POLICY_ACCEPTANCE_REQUIRED", message: "Accept first." } }),
    );
    renderAt("/app/payouts");
    await waitFor(() => expect(calls("/api/v1/me/policies")).toHaveLength(1));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    status = blocked;
    await expect(createPublicApiClient().request("/api/v1/payouts")).rejects.toMatchObject({
      code: "POLICY_ACCEPTANCE_REQUIRED",
    });
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("Risk Disclosure");
  });
});

describe("L-01 policy pages", () => {
  const page = (
    overrides: Partial<PolicyPageView["display"]>,
    extra: Partial<PolicyPageView> = {},
  ) =>
    json(200, {
      data: {
        documentType: "TERMS",
        display: { kind: "PUBLISHED", draftBanner: null, document: null, ...overrides },
        history: [],
        upcoming: null,
        ...extra,
      },
    });
  const version: PolicyVersionContent = {
    id: terms.id,
    documentType: "TERMS",
    version: "2026-11",
    title: "Terms of Service",
    contentSha256: terms.contentSha256,
    publishedAt: "2026-10-20T00:00:00.000Z",
    effectiveAt: "2026-11-01T00:00:00.000Z",
    createdAt: "2026-10-19T00:00:00.000Z",
    legacy: false,
    content: "1. Evaluation accounts are simulated.\n2. Second clause.",
  };

  it("marks a draft as requiring legal review", async () => {
    respond("/api/v1/policies/TERMS", () =>
      page({
        kind: "DRAFT",
        draftBanner: "DRAFT — REQUIRES LEGAL REVIEW",
        document: { ...version, publishedAt: null, effectiveAt: null },
      }),
    );
    renderAt("/legal/terms");
    expect(await screen.findByRole("note")).toHaveTextContent("DRAFT — REQUIRES LEGAL REVIEW");
    expect(screen.getByText(/Evaluation accounts are simulated/)).toBeVisible();
  });

  it("keeps the draft banner when nothing is published yet", async () => {
    respond("/api/v1/policies/REFUND", () =>
      page({ kind: "NONE", draftBanner: "DRAFT — REQUIRES LEGAL REVIEW", document: null }),
    );
    renderAt("/legal/refund");
    expect(await screen.findByText("This document has not been published yet.")).toBeVisible();
    expect(screen.getByRole("note")).toHaveTextContent("DRAFT — REQUIRES LEGAL REVIEW");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Refund Policy");
  });

  it("renders the published version without the banner and keeps its history", async () => {
    const legacy = { ...version, id: "legacy", version: "legacy-unversioned", legacy: true };
    respond("/api/v1/policies/TERMS", () =>
      page({ document: version }, { history: [version, legacy] }),
    );
    renderAt("/legal/terms");
    expect(await screen.findByText(/Version 2026-11 · effective/)).toBeVisible();
    expect(screen.queryByRole("note")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Version 2026-11" })).toHaveAttribute(
      "href",
      "/legal/terms?version=2026-11",
    );
    expect(screen.getByText(/Accepted before document versioning/)).toBeVisible();
  });

  it("loads a specific historical version", async () => {
    respond("/api/v1/policies/TERMS/versions/2026-11", () => json(200, { data: version }));
    renderAt("/legal/terms?version=2026-11");
    expect(await screen.findByText(/Second clause/)).toBeVisible();
    expect(screen.getByRole("link", { name: "View the current version" })).toHaveAttribute(
      "href",
      "/legal/terms",
    );
  });

  it("refuses an unknown document type without calling the API", async () => {
    renderAt("/legal/cookies");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This policy document does not exist.",
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
