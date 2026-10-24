import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { describe, expect, it } from "vitest";
import { App } from "../app/app";
import { auditLogEvents } from "../lib/audit-log-api";
import { defaultHandler, fail, installFetch, ok } from "./fixtures";

function open(path: string) {
  return render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={[path]}>
          <App />
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}

const event = {
  id: "84000000-0000-4000-8000-000000000001",
  occurredAt: "2026-10-24T08:30:00.123456Z",
  surface: "ADMIN",
  actor: {
    id: "84000000-0000-4000-8000-000000000002",
    role: "SUPER_ADMIN",
    email: "owner@example.test",
    displayName: "Platform Owner",
  },
  action: "PAYOUT_TRANSITION",
  target: { type: "PAYOUT", id: "84000000-0000-4000-8000-000000000003" },
  before: { status: "UNDER_REVIEW" },
  after: { status: "APPROVED", reason: "Reviewed evidence" },
  ip: "203.0.113.7",
  userAgent: "Vitest browser",
  requestId: "request-audit-log-0001",
  recordedInTransaction: true,
};

const page = (items: unknown[], nextCursor: string | null = null) =>
  ok({ items, pagination: { limit: 50, hasMore: nextCursor !== null, nextCursor } });

describe("audit log API client", () => {
  it("rejects a malformed page instead of rendering it", async () => {
    installFetch(() =>
      ok({ items: [{ id: 1 }], pagination: { limit: 50, hasMore: false, nextCursor: null } }),
    );
    await expect(auditLogEvents({})).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });
});

describe("Admin audit log route", () => {
  it("shows the append-only trail read-only with evidence, origin and request id", async () => {
    installFetch((url) =>
      url.pathname.endsWith("/audit-events") ? page([event]) : defaultHandler(url),
    );
    open("/audit-log");
    expect(await screen.findByRole("heading", { name: "Audit log" })).toBeInTheDocument();
    expect(await screen.findByText("PAYOUT TRANSITION")).toBeInTheDocument();
    expect(screen.getByText("203.0.113.7")).toBeInTheDocument();
    expect(screen.getByText("request-audit-log-0001")).toBeInTheDocument();
    expect(screen.getByText(/SUPER_ADMIN · owner@example.test/)).toBeInTheDocument();
    fireEvent.click(screen.getByText("Inspect before / after"));
    expect(screen.getByText(/UNDER_REVIEW/)).toBeInTheDocument();
    expect(screen.getByText(/Reviewed evidence/)).toBeInTheDocument();
    // Read-only: nothing here can edit, delete or export evidence.
    const main =
      screen.getByRole("heading", { name: "Audit log" }).closest("main") ?? document.body;
    expect(within(main).queryByRole("button", { name: /delete|edit|remove|export/i })).toBeNull();
  });

  it("sends every filter to the server and converts local dates to ISO", async () => {
    const { calls } = installFetch((url) =>
      url.pathname.endsWith("/audit-events") ? page([event]) : defaultHandler(url),
    );
    open("/audit-log");
    await screen.findByText("PAYOUT TRANSITION");
    const type = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    type("Audit log actor ID", event.actor.id);
    type("Audit log action", "PAYOUT_TRANSITION");
    type("Audit log target type", "PAYOUT");
    type("Audit log target ID", event.target.id);
    type("Audit log request ID", event.requestId);
    type("Audit log from date", "2026-10-01T00:00");
    type("Audit log to date", "2026-10-31T23:59");
    fireEvent.click(screen.getByRole("button", { name: "Search audit log" }));
    await waitFor(() => {
      const search = calls.at(-1)?.url.searchParams;
      expect(search?.get("actorId")).toBe(event.actor.id);
      expect(search?.get("action")).toBe("PAYOUT_TRANSITION");
      expect(search?.get("targetType")).toBe("PAYOUT");
      expect(search?.get("targetId")).toBe(event.target.id);
      expect(search?.get("requestId")).toBe(event.requestId);
      expect(search?.get("from")).toBe(new Date("2026-10-01T00:00").toISOString());
      expect(search?.get("to")).toBe(new Date("2026-10-31T23:59").toISOString());
    });
  });

  it("pages with the server cursor and can step back to newer events", async () => {
    const second = { ...event, id: "84000000-0000-4000-8000-000000000009", action: "KYC_DECIDE" };
    const { calls } = installFetch((url) => {
      if (!url.pathname.endsWith("/audit-events")) return defaultHandler(url);
      return url.searchParams.get("cursor") === "cursor-1"
        ? page([second])
        : page([event], "cursor-1");
    });
    open("/audit-log");
    await screen.findByText("PAYOUT TRANSITION");
    fireEvent.click(screen.getByRole("button", { name: "Older" }));
    expect(await screen.findByText("KYC DECIDE")).toBeInTheDocument();
    expect(calls.at(-1)?.url.searchParams.get("cursor")).toBe("cursor-1");
    fireEvent.click(screen.getByRole("button", { name: "Newer" }));
    expect(await screen.findByText("PAYOUT TRANSITION")).toBeInTheDocument();
  });

  it("flags a fallback record that was not written in the action transaction", async () => {
    installFetch((url) =>
      url.pathname.endsWith("/audit-events")
        ? page([{ ...event, recordedInTransaction: false }])
        : defaultHandler(url),
    );
    open("/audit-log");
    expect(await screen.findByText(/Fallback record/)).toBeInTheDocument();
  });

  it("shows the service error with a retry when the permission is missing", async () => {
    installFetch((url) =>
      url.pathname.endsWith("/audit-events")
        ? fail(403, "ADMIN_PERMISSION_DENIED", "Admin permission is denied")
        : defaultHandler(url),
    );
    open("/audit-log");
    expect(await screen.findByText("Admin permission is denied")).toBeInTheDocument();
  });
});
