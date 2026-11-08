import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { App } from "../app/app";
import { QueuesRoute } from "../routes/queues-route";
import { TicketsRoute } from "../routes/tickets-route";
import { TicketDetailRoute } from "../routes/ticket-detail-route";
import { SecurityRoute } from "../routes/security-route";
import { SupportApiError } from "../lib/api-client";
import type { TicketDetail } from "../lib/support-api";

const mocks = vi.hoisted(() => ({
  login: vi.fn(),
  sessions: vi.fn(),
  queues: vi.fn(),
  tickets: vi.fn(),
  searchTickets: vi.fn(),
  ticketDetail: vi.fn(),
  accountLifecyclesPage: vi.fn(),
  lifecycle: vi.fn(),
  sendMessage:
    vi.fn<
      (
        ticketId: string,
        message: string,
        internal: boolean,
        idempotencyKey: string,
      ) => Promise<void>
    >(),
  revokeSession: vi.fn(),
  logout: vi.fn(),
  logoutAll: vi.fn(),
}));
vi.mock("../lib/support-api", () => ({
  ...mocks,
  STATUSES: [
    "NEW",
    "OPEN",
    "WAITING_ON_CUSTOMER",
    "WAITING_INTERNAL",
    "ESCALATED",
    "RESOLVED",
    "CLOSED",
  ],
  CATEGORIES: [
    "TRADING",
    "CHALLENGE",
    "ACCOUNT",
    "KYC",
    "PAYOUT",
    "PAYMENT",
    "COMPETITION",
    "TECHNICAL",
    "GENERAL",
  ],
  PRIORITIES: ["LOW", "NORMAL", "HIGH", "URGENT"],
}));
const id = "11111111-1111-4111-8111-111111111111";
const base = {
  id,
  publicTicketId: "TK-111111111111",
  userId: null,
  category: "GENERAL",
  priority: "NORMAL",
  status: "NEW",
  assignedAgentId: null,
  teamId: null,
  subject: "Account question",
  createdAt: "2026-09-20T00:00:00.000Z",
  updatedAt: "2026-09-20T00:00:00.000Z",
  resolvedAt: null,
  closedAt: null,
  version: "0",
};
const detail = {
  ...base,
  customer: null,
  messages: [
    {
      id,
      clientMessageId: null,
      authorType: "SUPPORT",
      authorId: id,
      visibility: "INTERNAL_NOTE",
      body: "Private context",
      createdAt: base.createdAt,
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      clientMessageId: null,
      authorType: "TRADER",
      authorId: null,
      visibility: "CUSTOMER_VISIBLE",
      body: "Please help",
      createdAt: base.createdAt,
    },
  ],
  assignments: [
    {
      id,
      action: "CLAIM",
      fromAgentId: null,
      toAgentId: id,
      actorAgentId: id,
      actorAdminId: null,
      reason: null,
      createdAt: base.createdAt,
    },
  ],
  statusEvents: [
    {
      id,
      fromStatus: "NEW",
      toStatus: "OPEN",
      actorType: "SUPPORT",
      actorId: id,
      reason: "CLAIM",
      createdAt: base.createdAt,
    },
  ],
  escalations: [
    {
      id,
      targetType: "SUPER_ADMIN",
      targetKey: "SUPER_ADMIN",
      reason: "Risk review",
      summary: "Needs review",
      status: "OPEN",
      createdByAgentId: id,
      createdAt: base.createdAt,
      resolvedAt: null,
      resolution: null,
    },
  ],
};
function show(element: React.ReactNode, at = "/") {
  return render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={[at]}>
          <Routes>
            <Route path="/" element={element} />
            <Route path="/tickets" element={element} />
            <Route path="/tickets/:id" element={element} />
            <Route path="/security" element={element} />
          </Routes>
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}
function showApp(at: string) {
  return render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={[at]}>
          <App />
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sessions.mockResolvedValue([
    {
      id,
      current: true,
      deviceId: null,
      userAgent: "Browser",
      createdAt: base.createdAt,
      lastActiveAt: base.createdAt,
      expiresAt: base.createdAt,
      revokedAt: null,
    },
  ]);
  mocks.queues.mockResolvedValue([
    { queue: "UNASSIGNED", count: 3 },
    { queue: "MY", count: 1 },
  ]);
  mocks.tickets.mockResolvedValue([base]);
  mocks.searchTickets.mockResolvedValue([base]);
  mocks.ticketDetail.mockResolvedValue(detail);
  mocks.lifecycle.mockResolvedValue(undefined);
  mocks.sendMessage.mockResolvedValue(undefined);
  mocks.revokeSession.mockResolvedValue(undefined);
  mocks.login.mockResolvedValue(undefined);
  let keyNumber = 0;
  vi.stubGlobal("crypto", { randomUUID: vi.fn(() => `key-${++keyNumber}`) });
});

describe("support routes", () => {
  it("logs in and navigates to the authenticated overview", async () => {
    showApp("/login");
    await userEvent.type(screen.getByLabelText("Email"), "agent@propventuras.test");
    await userEvent.type(screen.getByLabelText("Password"), "secret");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() =>
      expect(mocks.login).toHaveBeenCalledWith("agent@propventuras.test", "secret"),
    );
    expect(await screen.findByRole("heading", { name: "Queue overview" })).toBeInTheDocument();
  });

  it("shows login errors safely", async () => {
    mocks.login.mockRejectedValue(new Error("Credentials rejected"));
    showApp("/login");
    await userEvent.type(screen.getByLabelText("Email"), "agent@propventuras.test");
    await userEvent.type(screen.getByLabelText("Password"), "wrong");
    await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Credentials rejected");
  });

  it("shows authoritative queue counts without implying exact queue lists", async () => {
    show(<QueuesRoute />);
    expect(await screen.findByText("Unassigned")).toBeInTheDocument();
    expect(screen.getByText("3")).toBeInTheDocument();
    expect(screen.getByText("1")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Browse tickets" })).toHaveAttribute(
      "href",
      "/tickets",
    );
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.getByText("Unassigned").closest("a")).toBeNull();
    expect(screen.queryByText(/From .* queue|Viewing .* queue/i)).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain("?queue=");
    expect(
      screen.queryByText(/CSAT|SLA percentage|resolved today|leaderboard/i),
    ).not.toBeInTheDocument();
  });

  it("keeps supported ticket filters without queue or pagination parameters", async () => {
    show(<TicketsRoute />, "/tickets?status=OPEN&priority=HIGH&limit=25");
    await screen.findAllByText("Account question");
    expect(mocks.tickets).toHaveBeenCalledWith(
      { status: "OPEN", priority: "HIGH", limit: 25 },
      expect.any(AbortSignal),
    );
    expect(screen.queryByText(/From .* queue|Viewing .* queue/i)).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toMatch(/[?&](queue|page|offset|cursor)=/);
  });

  it("renders list, limit, supported search, empty and retry states", async () => {
    show(<TicketsRoute />, "/tickets");
    expect(await screen.findAllByText("Account question")).toHaveLength(2);
    expect(mocks.tickets).toHaveBeenCalledWith({ limit: 50 }, expect.any(AbortSignal));
    await userEvent.selectOptions(screen.getByLabelText("Show up to"), "25");
    await waitFor(() =>
      expect(mocks.tickets).toHaveBeenCalledWith({ limit: 25 }, expect.any(AbortSignal)),
    );
    await userEvent.type(screen.getByLabelText("Search ticket ID or subject"), "TK-1");
    await userEvent.click(screen.getByRole("button", { name: "Search" }));
    await waitFor(() =>
      expect(mocks.searchTickets).toHaveBeenCalledWith(
        { limit: 25, query: "TK-1" },
        expect.any(AbortSignal),
      ),
    );
    expect(screen.queryByRole("button", { name: /next|previous/i })).not.toBeInTheDocument();
    mocks.searchTickets.mockResolvedValueOnce([]);
    await userEvent.click(screen.getByRole("button", { name: /refresh/i }));
    expect(await screen.findByText("No tickets found")).toBeInTheDocument();
    mocks.searchTickets.mockRejectedValueOnce(new Error("Offline"));
    await userEvent.click(screen.getByRole("button", { name: /refresh/i }));
    expect(await screen.findByText("Offline")).toBeInTheDocument();
    mocks.searchTickets.mockResolvedValueOnce([base]);
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findAllByText("Account question")).toHaveLength(2);
  });

  it("renders private notes, public messages, null customer, and history", async () => {
    show(<TicketDetailRoute />, `/tickets/${id}`);
    expect(await screen.findByText("Private context")).toBeInTheDocument();
    expect(screen.getByText("Please help")).toBeInTheDocument();
    expect(screen.getByText("Internal note · staff only")).toBeInTheDocument();
    expect(screen.getByText("Customer-visible message")).toBeInTheDocument();
    expect(
      screen.getByText("Customer context unavailable for this support session."),
    ).toBeInTheDocument();
    expect(screen.getByText("Assignment: Claim")).toBeInTheDocument();
    expect(screen.getByText("Status: New → Open")).toBeInTheDocument();
    expect(screen.getByText("Escalation: Open")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /close ticket|attach|edit priority|edit category/i }),
    ).not.toBeInTheDocument();
  });

  it("renders customer context and a real customer-ticket filter link", async () => {
    mocks.ticketDetail.mockResolvedValue({
      ...detail,
      customer: {
        id,
        displayNumber: "123",
        email: "trader@example.test",
        status: "ACTIVE",
        firstName: "A",
        lastName: null,
        countryCode: null,
      },
    });
    show(<TicketDetailRoute />, `/tickets/${id}`);
    expect(await screen.findByText("trader@example.test")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View this customer’s tickets" })).toHaveAttribute(
      "href",
      `/tickets?userId=${id}`,
    );
  });

  it("uses neutral copy when a competing agent owns a transport-uncertain claim", async () => {
    const anotherAgent = "33333333-3333-4333-8333-333333333333";
    mocks.lifecycle.mockRejectedValueOnce(
      new SupportApiError(0, "NETWORK_ERROR", "Connection lost"),
    );
    mocks.ticketDetail
      .mockResolvedValueOnce(detail)
      .mockResolvedValue({ ...detail, assignedAgentId: anotherAgent, status: "OPEN" });
    show(<TicketDetailRoute />, `/tickets/${id}`);
    await screen.findByRole("button", { name: "Claim" });
    await userEvent.click(screen.getByRole("button", { name: "Claim" }));
    await waitFor(() => expect(mocks.lifecycle).toHaveBeenCalledTimes(1));
    expect(
      await screen.findByText(
        "Ticket refreshed. It is now assigned, but this session cannot confirm which agent completed the claim.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/your claim succeeded|reflects the requested change/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Claim" })).toBeNull();
    expect(screen.getByText(anotherAgent)).toBeInTheDocument();
  });

  it("shows a fresh unassigned claim state and permits only a new manual claim", async () => {
    mocks.lifecycle
      .mockRejectedValueOnce(new SupportApiError(0, "NETWORK_ERROR", "Connection lost"))
      .mockResolvedValueOnce(undefined);
    mocks.ticketDetail.mockResolvedValue(detail);
    show(<TicketDetailRoute />, `/tickets/${id}`);
    await userEvent.click(await screen.findByRole("button", { name: "Claim" }));
    expect(
      await screen.findByText("Ticket refreshed. It is currently unassigned."),
    ).toBeInTheDocument();
    expect(mocks.lifecycle).toHaveBeenCalledTimes(1);
    const claim = screen.getByRole("button", { name: "Claim" });
    expect(claim).toBeEnabled();
    await userEvent.click(claim);
    await waitFor(() => expect(mocks.lifecycle).toHaveBeenCalledTimes(2));
  });

  it("keeps cached lifecycle controls disabled while reconciliation is in flight", async () => {
    const reconciliation = deferred<TicketDetail>();
    const fresh: TicketDetail = {
      ...(detail as TicketDetail),
      assignedAgentId: "33333333-3333-4333-8333-333333333333",
      status: "OPEN",
    };
    mocks.lifecycle.mockRejectedValueOnce(
      new SupportApiError(0, "NETWORK_ERROR", "Connection lost"),
    );
    mocks.ticketDetail
      .mockResolvedValueOnce(detail)
      .mockRejectedValueOnce(new Error("Offline"))
      .mockImplementation(() => reconciliation.promise);
    show(<TicketDetailRoute />, `/tickets/${id}`);
    await userEvent.click(await screen.findByRole("button", { name: "Claim" }));
    const review = await screen.findByRole("button", { name: "Review refreshed ticket" });
    await waitFor(() => expect(review).toBeEnabled());
    await userEvent.click(review);
    await waitFor(() => expect(mocks.ticketDetail).toHaveBeenCalledTimes(3));
    expect(screen.getByText("Account question")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Claim" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Transfer" })).toBeDisabled();
    expect(review).toBeDisabled();
    expect(mocks.lifecycle).toHaveBeenCalledTimes(1);
    reconciliation.resolve(fresh);
    expect(
      await screen.findByText(
        "Ticket refreshed. It is now assigned, but this session cannot confirm which agent completed the claim.",
      ),
    ).toBeInTheDocument();
  });

  it("retains the uncertainty guard when reconciliation fails", async () => {
    mocks.lifecycle.mockRejectedValueOnce(
      new SupportApiError(0, "NETWORK_ERROR", "Connection lost"),
    );
    mocks.ticketDetail
      .mockResolvedValueOnce(detail)
      .mockRejectedValueOnce(new Error("Initial reconciliation failed"))
      .mockRejectedValueOnce(new Error("Still offline"))
      .mockResolvedValue(detail);
    show(<TicketDetailRoute />, `/tickets/${id}`);
    await userEvent.click(await screen.findByRole("button", { name: "Claim" }));
    const review = await screen.findByRole("button", { name: "Review refreshed ticket" });
    await waitFor(() => expect(review).toBeEnabled());
    await userEvent.click(review);
    expect(await screen.findByText("Still offline")).toBeInTheDocument();
    expect(screen.getByText("Outcome uncertain")).toBeInTheDocument();
    expect(screen.getByText("Account question")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Claim" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Transfer" })).toBeDisabled();
    await waitFor(() => expect(review).toBeEnabled());
    expect(mocks.lifecycle).toHaveBeenCalledTimes(1);
  });

  it("derives lifecycle controls from fresh state only after reconciliation succeeds", async () => {
    const reconciliation = deferred<TicketDetail>();
    const fresh: TicketDetail = {
      ...(detail as TicketDetail),
      assignedAgentId: "33333333-3333-4333-8333-333333333333",
      status: "OPEN",
    };
    mocks.lifecycle.mockRejectedValueOnce(
      new SupportApiError(0, "NETWORK_ERROR", "Connection lost"),
    );
    mocks.ticketDetail
      .mockResolvedValueOnce(detail)
      .mockRejectedValueOnce(new Error("Offline"))
      .mockImplementation(() => reconciliation.promise);
    show(<TicketDetailRoute />, `/tickets/${id}`);
    await userEvent.click(await screen.findByRole("button", { name: "Claim" }));
    const review = await screen.findByRole("button", { name: "Review refreshed ticket" });
    await waitFor(() => expect(review).toBeEnabled());
    await userEvent.click(review);
    await waitFor(() => expect(mocks.ticketDetail).toHaveBeenCalledTimes(3));
    expect(screen.getByRole("button", { name: "Claim" })).toBeDisabled();
    reconciliation.resolve(fresh);
    expect(await screen.findByRole("button", { name: "Release" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Transfer" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Claim" })).toBeNull();
  });

  it("explains customer-context permission denial for email search", async () => {
    mocks.searchTickets.mockRejectedValueOnce(
      new SupportApiError(403, "SUPPORT_PERMISSION_DENIED", "Denied"),
    );
    show(<TicketsRoute />, "/tickets?query=trader%40example.test");
    expect(
      await screen.findByText(/Email search and customer filters require/),
    ).toBeInTheDocument();
  });

  it("validates override reason before transfer", async () => {
    show(<TicketDetailRoute />, `/tickets/${id}`);
    await userEvent.click(await screen.findByRole("button", { name: "Transfer" }));
    await userEvent.type(screen.getByLabelText("Target agent ID"), id);
    await userEvent.selectOptions(screen.getByLabelText("Action"), "OVERRIDE");
    const dialog = screen.getByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "Transfer" }));
    expect(await screen.findByText("Override requires a reason.")).toBeInTheDocument();
    expect(mocks.lifecycle).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Transfer" })).toHaveFocus());
  });

  it("preserves uncertain reply text, key, warning, and mounted composer across reconciliation", async () => {
    mocks.sendMessage
      .mockRejectedValueOnce(new SupportApiError(0, "NETWORK_ERROR", "Connection lost"))
      .mockResolvedValue(undefined);
    show(<TicketDetailRoute />, `/tickets/${id}`);
    const reply = await screen.findByRole("region", { name: "Customer reply" });
    const field = within(reply).getByLabelText("Message");
    await userEvent.type(field, "First reply");
    await userEvent.click(within(reply).getByRole("button", { name: "Send reply" }));
    expect(await within(reply).findByText(/Outcome uncertain/)).toBeInTheDocument();
    await waitFor(() => expect(mocks.ticketDetail.mock.calls.length).toBeGreaterThanOrEqual(3));
    expect(within(reply).getByLabelText("Message")).toBe(field);
    expect(field).toHaveValue("First reply");
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
    const firstKey = mocks.sendMessage.mock.calls[0]?.[3];
    await userEvent.click(within(reply).getByRole("button", { name: "Send reply" }));
    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledTimes(2));
    expect(mocks.sendMessage.mock.calls[1]?.[3]).toBe(firstKey);
    await waitFor(() => expect(field).toHaveValue(""));
    expect(within(reply).queryByText(/Outcome uncertain/)).not.toBeInTheDocument();
  });

  it("assigns a new key when an uncertain reply draft is edited", async () => {
    mocks.sendMessage
      .mockRejectedValueOnce(new SupportApiError(0, "NETWORK_ERROR", "Connection lost"))
      .mockResolvedValue(undefined);
    show(<TicketDetailRoute />, `/tickets/${id}`);
    const reply = await screen.findByRole("region", { name: "Customer reply" });
    const field = within(reply).getByLabelText("Message");
    await userEvent.type(field, "First");
    await userEvent.click(within(reply).getByRole("button", { name: "Send reply" }));
    await within(reply).findByText(/Outcome uncertain/);
    await waitFor(() =>
      expect(within(reply).getByRole("button", { name: "Send reply" })).toBeEnabled(),
    );
    await userEvent.type(field, " changed");
    await userEvent.click(within(reply).getByRole("button", { name: "Send reply" }));
    expect(mocks.sendMessage.mock.calls[1]?.[3]).not.toBe(mocks.sendMessage.mock.calls[0]?.[3]);
  });

  it("preserves uncertain internal-note text and key until explicit retry", async () => {
    mocks.sendMessage
      .mockRejectedValueOnce(new SupportApiError(0, "NETWORK_ERROR", "Connection lost"))
      .mockResolvedValue(undefined);
    show(<TicketDetailRoute />, `/tickets/${id}`);
    const note = await screen.findByRole("region", { name: "Internal note" });
    const field = within(note).getByLabelText("Message");
    await userEvent.type(field, "Private follow-up");
    await userEvent.click(within(note).getByRole("button", { name: "Save internal note" }));
    expect(await within(note).findByText(/Outcome uncertain/)).toBeInTheDocument();
    await waitFor(() => expect(mocks.ticketDetail.mock.calls.length).toBeGreaterThanOrEqual(3));
    expect(within(note).getByLabelText("Message")).toBe(field);
    expect(field).toHaveValue("Private follow-up");
    expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
    const firstKey = mocks.sendMessage.mock.calls[0]?.[3];
    await userEvent.click(within(note).getByRole("button", { name: "Save internal note" }));
    await waitFor(() => expect(mocks.sendMessage).toHaveBeenCalledTimes(2));
    expect(mocks.sendMessage.mock.calls[1]?.[3]).toBe(firstKey);
    await waitFor(() => expect(field).toHaveValue(""));
    expect(within(note).queryByText(/Outcome uncertain/)).not.toBeInTheDocument();
  });

  it("assigns a new key when an uncertain internal note is edited", async () => {
    mocks.sendMessage
      .mockRejectedValueOnce(new SupportApiError(0, "NETWORK_ERROR", "Connection lost"))
      .mockResolvedValue(undefined);
    show(<TicketDetailRoute />, `/tickets/${id}`);
    const note = await screen.findByRole("region", { name: "Internal note" });
    const field = within(note).getByLabelText("Message");
    await userEvent.type(field, "Private follow-up");
    await userEvent.click(within(note).getByRole("button", { name: "Save internal note" }));
    await within(note).findByText(/Outcome uncertain/);
    await waitFor(() =>
      expect(within(note).getByRole("button", { name: "Save internal note" })).toBeEnabled(),
    );
    await userEvent.type(field, " revised");
    await userEvent.click(within(note).getByRole("button", { name: "Save internal note" }));
    expect(mocks.sendMessage.mock.calls[1]?.[3]).not.toBe(mocks.sendMessage.mock.calls[0]?.[3]);
  });

  it.each([
    ["Customer reply", false, "Send reply", "CUSTOMER_VISIBLE"],
    ["Internal note", true, "Save internal note", "INTERNAL_NOTE"],
  ] as const)(
    "reconciles an already-committed %s without resending",
    async (regionName, internal, buttonName, visibility) => {
      mocks.sendMessage.mockRejectedValueOnce(
        new SupportApiError(0, "NETWORK_ERROR", "Connection lost"),
      );
      mocks.ticketDetail.mockResolvedValueOnce(detail).mockImplementation(() =>
        Promise.resolve({
          ...detail,
          messages: [
            ...detail.messages,
            {
              id: "77777777-7777-4777-8777-777777777777",
              clientMessageId: mocks.sendMessage.mock.calls[0]?.[3],
              authorType: "SUPPORT",
              authorId: id,
              visibility,
              body: "Already delivered",
              createdAt: base.createdAt,
            },
          ],
        }),
      );
      show(<TicketDetailRoute />, `/tickets/${id}`);
      const composer = await screen.findByRole("region", { name: regionName });
      const field = within(composer).getByLabelText("Message");
      await userEvent.type(field, "Already delivered");
      await userEvent.click(within(composer).getByRole("button", { name: buttonName }));
      await waitFor(() => expect(field).toHaveValue(""));
      expect(within(composer).queryByText(/Outcome uncertain/)).not.toBeInTheDocument();
      expect(mocks.sendMessage).toHaveBeenCalledTimes(1);
      expect(mocks.sendMessage.mock.calls[0]?.[2]).toBe(internal);
      expect(await screen.findByText("Already delivered")).toBeInTheDocument();
    },
  );

  it("shows sessions and confirms CSRF-protected revoke and logout-all wrappers", async () => {
    show(<SecurityRoute />, "/security");
    expect(await screen.findByText(id)).toBeInTheDocument();
    expect(screen.getByText("Browser")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Revoke session" }));
    await userEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Revoke session" }),
    );
    await waitFor(() => expect(mocks.revokeSession).toHaveBeenCalledWith(id));
    await userEvent.click(screen.getByRole("button", { name: "Sign out all sessions" }));
    expect(screen.getByText(/including this one/)).toBeInTheDocument();
  });
});
