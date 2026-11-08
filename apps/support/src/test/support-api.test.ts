import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  accountLifecyclesPage,
  lifecycle,
  login,
  logout,
  logoutAll,
  queues,
  revokeSession,
  searchTickets,
  sendMessage,
  sessions,
  tickets,
  ticketDetail,
} from "../lib/support-api";

const id = "11111111-1111-4111-8111-111111111111";
const ticket = {
  id,
  publicTicketId: "TK-111111111111",
  userId: null,
  category: "GENERAL",
  priority: "NORMAL",
  status: "NEW",
  assignedAgentId: null,
  teamId: null,
  subject: "Help",
  createdAt: "2026-09-20T00:00:00.000Z",
  updatedAt: "2026-09-20T00:00:00.000Z",
  resolvedAt: null,
  closedAt: null,
  version: "0",
};
const envelope = (data: unknown) =>
  new Response(JSON.stringify({ data, meta: { requestId: "req-1" } }), { status: 200 });
let fetcher: ReturnType<typeof vi.fn<typeof fetch>>;
beforeEach(() => {
  document.cookie = "pf_support_csrf=csrf-123; path=/";
  fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetcher);
});
function called() {
  const [url, init] = fetcher.mock.calls.at(-1)!;
  return {
    url: typeof url === "string" ? url : url instanceof URL ? url.href : url.url,
    method: init?.method,
    body: typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined,
    headers: new Headers(init?.headers),
    credentials: init?.credentials,
  };
}

describe("support API contracts", () => {
  it("logs in with only email and password", async () => {
    fetcher.mockResolvedValue(envelope({ authenticated: true }));
    await login("agent@propventuras.test", "secret");
    expect(called()).toMatchObject({
      url: "/api/v1/support-agent/auth/login",
      method: "POST",
      body: { email: "agent@propventuras.test", password: "secret" },
      credentials: "include",
    });
    expect(called().headers.has("x-csrf-token")).toBe(false);
  });
  it("renders exact queue data through typed counts", async () => {
    fetcher.mockResolvedValue(
      envelope([
        { queue: "UNASSIGNED", count: 3 },
        { queue: "MY", count: 1 },
      ]),
    );
    expect(await queues()).toEqual([
      { queue: "UNASSIGNED", count: 3 },
      { queue: "MY", count: 1 },
    ]);
    expect(called().url).toBe("/api/v1/support-agent/queues");
  });
  it("serializes only supported list filters and limit", async () => {
    fetcher.mockResolvedValue(envelope([ticket]));
    expect(
      await tickets({
        status: "OPEN",
        category: "GENERAL",
        priority: "URGENT",
        owner: id,
        userId: id,
        from: "2026-09-01",
        to: "2026-09-20",
        limit: 25,
      }),
    ).toHaveLength(1);
    const url = called().url;
    expect(url).toContain("status=OPEN");
    expect(url).toContain("owner=");
    expect(url).toContain("limit=25");
    expect(url).not.toMatch(/page=|offset=|cursor=/);
  });
  it("uses POST with CSRF and supported search arrays", async () => {
    fetcher.mockResolvedValue(envelope([]));
    await searchTickets({ query: "TK-1", status: ["OPEN", "NEW"], limit: 50 });
    expect(called()).toMatchObject({
      url: "/api/v1/support-agent/tickets/search",
      method: "POST",
      body: { query: "TK-1", status: ["OPEN", "NEW"], limit: 50 },
    });
    expect(called().headers.get("x-csrf-token")).toBe("csrf-123");
  });
  it("parses ticket detail including null customer and actual history", async () => {
    fetcher.mockResolvedValue(
      envelope({
        ...ticket,
        customer: null,
        messages: [
          {
            id,
            clientMessageId: null,
            authorType: "SUPPORT",
            authorId: id,
            visibility: "INTERNAL_NOTE",
            body: "Private",
            createdAt: ticket.createdAt,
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
            createdAt: ticket.createdAt,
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
            createdAt: ticket.createdAt,
          },
        ],
        escalations: [],
      }),
    );
    const detail = await ticketDetail(id);
    expect(detail.customer).toBeNull();
    expect(detail.messages[0]?.visibility).toBe("INTERNAL_NOTE");
    expect(detail.assignments[0]?.action).toBe("CLAIM");
    expect(detail.statusEvents[0]?.toStatus).toBe("OPEN");
  });
  it.each(["claim", "release", "transfer", "escalate", "resolve", "reopen"] as const)(
    "sends %s lifecycle payload without transport retry",
    async (action) => {
      fetcher.mockResolvedValue(envelope(ticket));
      const body =
        action === "claim"
          ? {}
          : action === "transfer"
            ? { toAgentId: id, action: "TRANSFER" }
            : action === "escalate"
              ? { reason: "Urgent", summary: "Needs review" }
              : { reason: "Reason" };
      await lifecycle(id, action, body);
      expect(called()).toMatchObject({
        url: `/api/v1/support-agent/tickets/${id}/${action}`,
        method: "POST",
        body,
      });
      expect(called().headers.get("x-csrf-token")).toBe("csrf-123");
    },
  );
  it.each([false, true])("sends %s note mode with an idempotency key", async (internal) => {
    fetcher.mockResolvedValue(envelope({ id }));
    await sendMessage(id, "Text", internal, "key-1");
    expect(called()).toMatchObject({
      url: `/api/v1/support-agent/tickets/${id}/${internal ? "internal-notes" : "messages"}`,
      method: "POST",
      body: { message: "Text" },
    });
    expect(called().headers.get("idempotency-key")).toBe("key-1");
  });
  it("lists sessions and mutates security endpoints with CSRF", async () => {
    fetcher.mockImplementation(() =>
      Promise.resolve(
        envelope([
          {
            id,
            current: true,
            deviceId: null,
            userAgent: "Browser",
            createdAt: ticket.createdAt,
            lastActiveAt: ticket.createdAt,
            expiresAt: ticket.createdAt,
            revokedAt: null,
          },
        ]),
      ),
    );
    expect((await sessions())[0]?.current).toBe(true);
    fetcher.mockImplementation(() => Promise.resolve(envelope({ revoked: true })));
    await revokeSession(id);
    expect(called()).toMatchObject({
      url: `/api/v1/support-agent/auth/sessions/${id}`,
      method: "DELETE",
    });
    expect(called().headers.get("x-csrf-token")).toBe("csrf-123");
    await logout();
    expect(called().url).toBe("/api/v1/support-agent/auth/logout");
    await logoutAll();
    expect(called().url).toBe("/api/v1/support-agent/auth/logout-all");
    expect(called().headers.get("x-csrf-token")).toBe("csrf-123");
  });
});

const safeLifecycle = {
  state: "OPEN",
  coverage: "ACTIVE",
  paidThrough: "2026-11-20T00:00:00Z",
  unpaidTerminationAt: null,
  inactivityDeadlineAt: "2026-11-25T00:00:00Z",
  lastQualifyingActivityAt: "2026-11-10T00:00:00Z",
  holdReasons: [],
  liquidation: { required: false, state: null, reason: null },
  terminal: null,
  nextAssistance: "NONE",
};
const lifecyclePage = (over: Record<string, unknown> = {}) => ({
  asOf: "2026-11-12T00:00:00Z",
  items: [
    {
      publicAccountId: "ACC-1",
      accountLabel: "Evaluation ACC-1",
      result: { model: "ROLLING", lifecycle: safeLifecycle },
    },
    {
      publicAccountId: "ACC-2",
      accountLabel: "Funded ACC-2",
      result: { model: "UNAVAILABLE", lifecycle: null },
    },
  ],
  nextCursor: null,
  ...over,
});
describe("support safe lifecycle context", () => {
  it("parses accountLifecycles on the ticket and treats a missing key as unavailable", async () => {
    const base = {
      ...ticket,
      customer: null,
      messages: [],
      assignments: [],
      statusEvents: [],
      escalations: [],
    };
    fetcher.mockResolvedValue(envelope({ ...base, accountLifecycles: lifecyclePage() }));
    const detail = await ticketDetail(id);
    expect(detail.accountLifecycles?.items[0]?.lifecycle?.state).toBe("OPEN");
    expect(detail.accountLifecycles?.items[1]).toMatchObject({
      model: "UNAVAILABLE",
      lifecycle: null,
    });
    fetcher.mockResolvedValue(envelope(base));
    expect((await ticketDetail(id)).accountLifecycles).toBeNull();
    fetcher.mockResolvedValue(envelope({ ...base, accountLifecycles: null }));
    expect((await ticketDetail(id)).accountLifecycles).toBeNull();
  });
  it("drops any key outside the safe set instead of carrying it", async () => {
    fetcher.mockResolvedValue(
      envelope(
        lifecyclePage({
          items: [
            {
              publicAccountId: "ACC-1",
              accountLabel: "Evaluation ACC-1",
              internalAccountId: "secret-id",
              result: {
                model: "ROLLING",
                lifecycle: {
                  ...safeLifecycle,
                  permissions: { release: true },
                  holdSourceId: "h-1",
                },
              },
            },
          ],
        }),
      ),
    );
    const page = await accountLifecyclesPage(id, null);
    const text = JSON.stringify(page);
    expect(text).not.toContain("secret-id");
    expect(text).not.toContain("permissions");
    expect(text).not.toContain("holdSourceId");
  });
  it("refuses an unknown assistance value and an unknown model", async () => {
    fetcher.mockResolvedValue(
      envelope(
        lifecyclePage({
          items: [
            {
              publicAccountId: "A",
              accountLabel: "A",
              result: {
                model: "ROLLING",
                lifecycle: { ...safeLifecycle, nextAssistance: "RELEASE_HOLD" },
              },
            },
          ],
        }),
      ),
    );
    await expect(accountLifecyclesPage(id, null)).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
    fetcher.mockResolvedValue(
      envelope(
        lifecyclePage({
          items: [
            {
              publicAccountId: "A",
              accountLabel: "A",
              result: { model: "OTHER", lifecycle: null },
            },
          ],
        }),
      ),
    );
    await expect(accountLifecyclesPage(id, null)).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
    });
  });
  it("reads the page route with a cursor and returns null for no context access", async () => {
    fetcher.mockResolvedValue(envelope(null));
    expect(await accountLifecyclesPage(id, "cur 1")).toBeNull();
    expect(called()).toMatchObject({
      url: `/api/v1/support-agent/tickets/${id}/account-lifecycles?limit=25&cursor=cur+1`,
    });
    expect(called().method).toBe("GET");
  });
});
