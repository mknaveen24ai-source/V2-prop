import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { describe, expect, it } from "vitest";
import { parseSystemHealth } from "../lib/system-health-api";
import { SystemHealthRoute } from "../routes/system-health-route";
import { installFetch, ok } from "./fixtures";

const snapshot = {
  schemaVersion: 1,
  generatedAt: "2026-09-23T10:00:00.000Z",
  overall: {
    status: "UNKNOWN",
    basis:
      "At least one named dependency has no trusted observation source. Unknown is not healthy.",
  },
  dependencies: [
    {
      id: "api",
      label: "Admin API",
      status: "HEALTHY",
      critical: true,
      observedAt: "2026-09-23T10:00:00.000Z",
      latencyMilliseconds: null,
      source: "This authenticated API response",
      detail: "The Admin API completed the request.",
      phase: null,
    },
    {
      id: "database",
      label: "PostgreSQL durable store",
      status: "HEALTHY",
      critical: true,
      observedAt: "2026-09-23T10:00:00.000Z",
      latencyMilliseconds: 4.25,
      source: "Direct PostgreSQL query",
      detail: "The database returned the durable outbox snapshot.",
      phase: null,
    },
    {
      id: "engine",
      label: "Authoritative trading Engine",
      status: "HEALTHY",
      critical: true,
      observedAt: "2026-09-23T10:00:00.000Z",
      latencyMilliseconds: 8.5,
      source: "Engine GET /ready",
      detail: "The Engine reports authoritative command readiness.",
      phase: "READY",
    },
    {
      id: "outbox-publisher",
      label: "Outbox publisher worker",
      status: "UNKNOWN",
      critical: false,
      observedAt: "2026-09-23T10:00:00.000Z",
      latencyMilliseconds: null,
      source: "No durable worker heartbeat source",
      detail: "Publisher liveness is not observable from the current schema.",
      phase: null,
    },
    {
      id: "payment-provider",
      label: "Crypto payment collection",
      status: "UNKNOWN",
      critical: false,
      observedAt: "2026-09-23T10:00:00.000Z",
      latencyMilliseconds: null,
      source: "Durable payment operations query",
      detail: "No recent successful provider observation exists.",
      phase: "NOWPAYMENTS",
    },
  ],
  outbox: {
    status: "OBSERVED",
    source: "outbox_messages",
    observedAt: "2026-09-23T10:00:00.000Z",
    pendingCount: "9007199254740993",
    availableCount: "4",
    retryingCount: "2",
    failedCount: "1",
    lockedCount: "1",
    oldestPendingAt: "2026-09-23T09:55:00.000Z",
    oldestPendingAgeSeconds: "300.000",
    eventBacklogLimit: 10,
    eventBacklogTruncated: true,
    eventBacklog: [
      { eventType: "ChallengeActivated", pendingCount: "3" },
      ...Array.from({ length: 9 }, (_, index) => ({
        eventType: `SyntheticEvent${String(index + 1).padStart(2, "0")}`,
        pendingCount: "1",
      })),
    ],
    interpretation: "Exact current database counts with no inferred queue SLO.",
  },
  paymentProvider: {
    status: "OBSERVED",
    source:
      "payments + payment_events + payment_provider_invoices + payment_reconciliation_attempts + payment_provider_inbox + security_events",
    observedAt: "2026-09-23T10:00:00.000Z",
    activeProvider: "NOWPAYMENTS",
    configurationValid: true,
    providerHealth: "UNKNOWN",
    createEnabled: false,
    signatureProfileState: "NOT_CONFIGURED",
    pinnedSignatureProfile: null,
    listingCredentialsConfigured: false,
    activePaymentCount: "2",
    reconciliationBacklogCount: "1",
    reconciliationFailures24Hours: "0",
    ipnSignatureFailures24Hours: "3",
    inbox: [
      { state: "PENDING", count: "4", oldestAgeSeconds: "12.500" },
      { state: "PROCESSING", count: "0", oldestAgeSeconds: null },
      { state: "COMPLETED", count: "9007199254740995", oldestAgeSeconds: null },
      { state: "UNBOUND", count: "2", oldestAgeSeconds: "3600.000" },
      { state: "FAILED_REVIEW", count: "1", oldestAgeSeconds: "7200.000" },
    ],
    unboundCount: "2",
    failedReviewCount: "1",
    ipnMatchesByProfile: [
      { profile: "SORTED_RECURSIVE_JS_NUMBERS", count: "7" },
      { profile: "SORTED_RECURSIVE_RAW_TOKENS", count: "0" },
      { profile: "SORTED_TOP_LEVEL_JS_NUMBERS", count: "1" },
    ],
    maximumConsecutiveFailures: 12,
    maxConsecutiveFailuresObserved: "5",
    lastSuccessAgeSeconds: null,
    merchantCoinCheck: {
      state: "NOT_REPORTED",
      detail: "The merchant coin preflight result is not exposed to this service.",
    },
    retiredProviderOpenPaymentCount: "6",
    lastSuccessfulProviderObservationAt: null,
    lastInvoiceCreatedAt: null,
    lastVerifiedCallbackAt: "2026-09-23T09:58:00.000Z",
    interpretation: "No recent successful provider observation exists.",
  },
};

function open() {
  return render(
    <ThemeProvider>
      <TooltipProvider>
        <SystemHealthRoute />
      </TooltipProvider>
    </ThemeProvider>,
  );
}

describe("SystemHealthRoute", () => {
  it("renders exact evidence and keeps an unobservable worker explicitly unknown", async () => {
    installFetch((url) => {
      if (url.pathname.endsWith("/system-health")) return ok(snapshot);
      throw new Error("Unexpected test request");
    });

    open();

    expect(await screen.findByRole("heading", { name: "System health" })).toBeInTheDocument();
    expect(await screen.findByText("Authoritative trading Engine")).toBeInTheDocument();
    expect(screen.getByText("Outbox publisher worker")).toBeInTheDocument();
    expect(screen.getAllByText("UNKNOWN")).toHaveLength(4);
    expect(screen.getByText("9007199254740993")).toBeInTheDocument();
    expect(screen.getByText("ChallengeActivated")).toBeInTheDocument();
    expect(screen.getByText("300.000 seconds")).toBeInTheDocument();
    expect(screen.getByText("Top 10 pending event types")).toBeInTheDocument();
    expect(screen.getByText("Payment provider operations")).toBeInTheDocument();
    expect(screen.getByText("Reconciliation due")).toBeInTheDocument();
    expect(screen.getByText("Invalid callbacks · 24h")).toBeInTheDocument();
    expect(screen.getByText("Active provider: NOWPAYMENTS")).toBeInTheDocument();
    expect(screen.getByText("Max consecutive failures")).toBeInTheDocument();
    expect(screen.getByText("5 of 12")).toBeInTheDocument();
    expect(screen.getByText("Disabled")).toBeInTheDocument();
    expect(screen.getByText(/NOT_CONFIGURED/)).toBeInTheDocument();
    expect(screen.getByText("NOT_REPORTED")).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Provider callback inbox by state" })).toBeVisible();
    expect(screen.getByText("12.500 seconds")).toBeInTheDocument();
    expect(screen.getByText("9007199254740995")).toBeInTheDocument();
    expect(screen.getByText("FAILED_REVIEW")).toBeInTheDocument();
    expect(screen.getByText("SORTED_TOP_LEVEL_JS_NUMBERS")).toBeInTheDocument();
    expect(
      screen.getByText("Additional pending event types are omitted from this ranked view."),
    ).toBeInTheDocument();
  });

  it("reloads the server snapshot from the visible refresh control", async () => {
    const { calls } = installFetch((url) => {
      if (url.pathname.endsWith("/system-health")) return ok(snapshot);
      throw new Error("Unexpected test request");
    });
    open();
    await screen.findByText("Outbox publisher worker");

    fireEvent.click(screen.getByRole("button", { name: "Refresh snapshot" }));

    await waitFor(() => expect(calls).toHaveLength(2));
    expect(await screen.findByText("ChallengeActivated")).toBeInTheDocument();
  });

  it("rejects a payment health payload with an unknown inbox state or a retired dependency id", () => {
    const provider = snapshot.paymentProvider;
    expect(() =>
      parseSystemHealth({
        ...snapshot,
        paymentProvider: {
          ...provider,
          inbox: [{ state: "ELSEWHERE", count: "1", oldestAgeSeconds: null }],
        },
      }),
    ).toThrow("invalid system health data");
    expect(() =>
      parseSystemHealth({
        ...snapshot,
        dependencies: snapshot.dependencies.map((dependency) =>
          dependency.id === "payment-provider" ? { ...dependency, id: "plisio" } : dependency,
        ),
      }),
    ).toThrow("invalid system health data");
  });

  it("rejects a synthetic green response when a named dependency is unknown", () => {
    expect(() =>
      parseSystemHealth({
        ...snapshot,
        overall: { ...snapshot.overall, status: "HEALTHY" },
      }),
    ).toThrow("invalid system health data");
  });
});
