import { render, type RenderResult } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { vi } from "vitest";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { ThemeProvider } from "@propfirm/ui/theme";
import { ProfileRoute } from "../routes/profile-route";
import { SecurityRoute } from "../routes/security-route";
import { SupportNewRoute } from "../routes/support-new-route";
import { SupportRoute } from "../routes/support-route";
import { SupportTicketRoute } from "../routes/support-ticket-route";

export const SESSION_ID = "10000000-0000-4000-8000-000000000001";
export const SECOND_SESSION_ID = "10000000-0000-4000-8000-000000000002";
export const TICKET_ID = "20000000-0000-4000-8000-000000000001";

export const currentTrader = Object.freeze({
  displayNumber: "1042",
  email: "avery@example.test",
  status: "ACTIVE",
  profile: {
    firstName: "Avery",
    lastName: "Stone",
    countryCode: "IN",
  },
  accountSummary: {
    tradingAccounts: 2,
    activeChallenges: 1,
    fundedAccounts: 0,
    openSupportTickets: 1,
  },
});

export const profile = Object.freeze({
  id: "30000000-0000-4000-8000-000000000001",
  displayNumber: "1042",
  email: "avery@example.test",
  emailVerifiedAt: "2026-09-01T08:00:00.000Z",
  status: "ACTIVE",
  profile: {
    firstName: "Avery",
    lastName: "Stone",
    countryCode: "IN",
    marketingConsent: false,
  },
  createdAt: "2026-08-01T08:00:00.000Z",
  updatedAt: "2026-09-01T08:00:00.000Z",
  version: "3",
});

export const securityOverview = Object.freeze({
  activeSessionCount: 2,
  recentSecurityEvents: [
    {
      eventType: "LOGOUT_ALL",
      success: true,
      createdAt: "2026-09-14T08:00:00.000Z",
    },
  ],
});

export const sessions = Object.freeze([
  {
    id: SESSION_ID,
    device_id: "desk-primary",
    user_agent: "Browser metadata supplied by API",
    created_ip: "203.0.113.10",
    last_ip: "203.0.113.11",
    created_at: "2026-09-01T08:00:00.000Z",
    last_active_at: "2026-09-16T08:00:00.000Z",
    expires_at: "2026-10-01T08:00:00.000Z",
    revoked_at: null,
  },
  {
    id: SECOND_SESSION_ID,
    device_id: null,
    user_agent: null,
    created_ip: null,
    last_ip: null,
    created_at: "2026-09-02T08:00:00.000Z",
    last_active_at: "2026-09-15T08:00:00.000Z",
    expires_at: "2026-10-02T08:00:00.000Z",
    revoked_at: null,
  },
] as const);

export const ticket = Object.freeze({
  id: TICKET_ID,
  publicTicketId: "TK-200000000000",
  userId: "30000000-0000-4000-8000-000000000001",
  category: "PAYMENT",
  priority: "NORMAL",
  status: "OPEN",
  assignedAgentId: null,
  teamId: null,
  subject: "Payment review question",
  firstResponseDueAt: null,
  nextResponseDueAt: null,
  resolutionDueAt: null,
  slaPausedAt: null,
  createdAt: "2026-09-15T08:00:00.000Z",
  updatedAt: "2026-09-16T08:00:00.000Z",
  resolvedAt: null,
  closedAt: null,
  version: "1",
});

export const ticketDetail = Object.freeze({
  ...ticket,
  messages: Object.freeze([
    {
      id: "40000000-0000-4000-8000-000000000001",
      clientMessageId: "client-1",
      authorType: "TRADER",
      authorId: "30000000-0000-4000-8000-000000000001",
      visibility: "CUSTOMER_VISIBLE",
      body: "Please explain the payment review status.",
      createdAt: "2026-09-15T08:00:00.000Z",
    },
    {
      id: "40000000-0000-4000-8000-000000000002",
      clientMessageId: "client-2",
      authorType: "SUPPORT",
      authorId: "50000000-0000-4000-8000-000000000001",
      visibility: "CUSTOMER_VISIBLE",
      body: "We are reviewing the provider evidence.",
      createdAt: "2026-09-16T08:00:00.000Z",
    },
  ] as const),
});

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json");
  return new Response(JSON.stringify(body), { ...init, headers });
}

export function success(data: unknown): Response {
  return jsonResponse({ data, meta: { requestId: "day42-test" } });
}

export function failure(
  status: number,
  code: string,
  details?: readonly Readonly<{ path: string; code: string }>[],
): Response {
  return jsonResponse(
    {
      error: {
        code,
        message: "Request failed",
        ...(details === undefined ? {} : { details }),
      },
      meta: { requestId: "day42-error" },
    },
    { status },
  );
}

type MockRoute =
  Response | ((input: RequestInfo | URL, init?: RequestInit) => Response | Promise<Response>);

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

export function requestPath(input: RequestInfo | URL): string {
  return new URL(requestUrl(input), "https://web.example.test").pathname;
}

export function requestJson(init: RequestInit | undefined): unknown {
  if (typeof init?.body !== "string") throw new Error("Expected a JSON request body");
  return JSON.parse(init.body) as unknown;
}

export function installDay42Fetch(overrides: Readonly<Record<string, MockRoute>> = {}) {
  const routes: Record<string, MockRoute> = {
    "GET /api/v1/me": success(currentTrader),
    "GET /api/v1/me/profile": success(profile),
    "PATCH /api/v1/me/profile": success(profile),
    "GET /api/v1/me/security": success(securityOverview),
    "GET /api/v1/auth/sessions": success(sessions),
    [`DELETE /api/v1/auth/sessions/${SESSION_ID}`]: success({ revoked: true }),
    [`DELETE /api/v1/auth/sessions/${SECOND_SESSION_ID}`]: success({ revoked: true }),
    "POST /api/v1/auth/logout-all": success({ loggedOut: true }),
    "GET /api/v1/support/tickets": success([ticket]),
    "POST /api/v1/support/tickets": success(ticket),
    [`GET /api/v1/support/tickets/${TICKET_ID}`]: success(ticketDetail),
    [`POST /api/v1/support/tickets/${TICKET_ID}/messages`]: success(ticketDetail.messages[0]),
    [`POST /api/v1/support/tickets/${TICKET_ID}/reopen`]: success({
      ...ticket,
      status: "OPEN",
    }),
    ...overrides,
  };

  const fetchSpy = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
    const url = new URL(requestUrl(input), "https://web.example.test");
    const method = init?.method ?? "GET";
    const route = routes[`${method} ${url.pathname}`];
    if (route === undefined) throw new Error(`Unmocked request: ${method} ${url.pathname}`);
    return route instanceof Response ? route.clone() : route(input, init);
  });
  vi.stubGlobal("fetch", fetchSpy);
  return fetchSpy;
}

function Day42Routes() {
  return (
    <Routes>
      <Route path="/app/profile" element={<ProfileRoute />} />
      <Route path="/app/profile/security" element={<SecurityRoute />} />
      <Route path="/app/support" element={<SupportRoute />} />
      <Route path="/app/support/new" element={<SupportNewRoute />} />
      <Route path="/app/support/:ticketId" element={<SupportTicketRoute />} />
      <Route path="/login" element={<h1>Login destination</h1>} />
      <Route path="/forgot-password" element={<h1>Password recovery destination</h1>} />
    </Routes>
  );
}

export function renderDay42Route(initialEntry: string): RenderResult {
  return render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={[initialEntry]}>
          <Day42Routes />
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}
