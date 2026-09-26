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
      id: "plisio",
      label: "Plisio payment collection",
      status: "UNKNOWN",
      critical: false,
      observedAt: "2026-09-23T10:00:00.000Z",
      latencyMilliseconds: null,
      source: "Durable payment operations query",
      detail: "No recent successful provider observation exists.",
      phase: "PLISIO",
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
      "payments + payment_events + payment_provider_invoices + payment_reconciliation_attempts",
    observedAt: "2026-09-23T10:00:00.000Z",
    activeProvider: "PLISIO",
    configurationValid: true,
    providerHealth: "UNKNOWN",
    activePaymentCount: "2",
    reconciliationBacklogCount: "1",
    reconciliationFailures24Hours: "0",
    callbackVerificationFailures24Hours: "3",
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
    expect(screen.getByText("Plisio payment operations")).toBeInTheDocument();
    expect(screen.getByText("Reconciliation due")).toBeInTheDocument();
    expect(screen.getByText("Invalid callbacks · 24h")).toBeInTheDocument();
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

  it("rejects a synthetic green response when a named dependency is unknown", () => {
    expect(() =>
      parseSystemHealth({
        ...snapshot,
        overall: { ...snapshot.overall, status: "HEALTHY" },
      }),
    ).toThrow("invalid system health data");
  });
});
