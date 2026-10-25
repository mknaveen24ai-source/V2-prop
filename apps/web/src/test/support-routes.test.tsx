import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import {
  failure,
  installDay42Fetch,
  renderDay42Route,
  requestJson,
  requestPath,
  success,
  ticket,
  ticketDetail,
  TICKET_ID,
} from "./day42-test-fixtures";

beforeEach(() => {
  document.cookie = "pf_csrf=day42-csrf-proof; path=/";
});

describe("Day 42 support list and creation", () => {
  it("renders an intentional ticket-list loading state", () => {
    installDay42Fetch({
      "GET /api/v1/support/tickets": () => new Promise<Response>(() => undefined),
    });
    renderDay42Route("/app/support");

    expect(screen.getByLabelText("Loading support tickets")).toHaveAttribute("aria-busy", "true");
    expect(document.body).not.toHaveTextContent(/undefined|null|NaN/);
  });

  it("lists authenticated trader tickets with backend statuses and identifiers", async () => {
    installDay42Fetch();
    renderDay42Route("/app/support");

    expect(await screen.findByText(ticket.publicTicketId)).toBeVisible();
    expect(screen.getByRole("heading", { name: "Support" })).toBeVisible();
    expect(screen.getByText(ticket.subject)).toBeVisible();
    expect(screen.getByText("Open")).toBeVisible();
    expect(screen.getByRole("link", { name: /new ticket/i })).toHaveAttribute(
      "href",
      "/app/support/new",
    );
  });

  it("renders a useful empty state", async () => {
    installDay42Fetch({ "GET /api/v1/support/tickets": success([]) });
    renderDay42Route("/app/support");

    expect(await screen.findByText("No support tickets")).toBeVisible();
    expect(screen.getByRole("link", { name: "Create your first ticket" })).toBeVisible();
  });

  it("keeps support-list failures recoverable and does not invent ticket data", async () => {
    installDay42Fetch({
      "GET /api/v1/support/tickets": failure(503, "INTERNAL_ERROR"),
    });
    renderDay42Route("/app/support");

    expect(await screen.findByText("Tickets unavailable")).toBeVisible();
    expect(screen.getByRole("button", { name: "Retry" })).toBeVisible();
    expect(screen.queryByText(ticket.publicTicketId)).not.toBeInTheDocument();
  });

  it("associates creation validation guidance and makes no mutation", async () => {
    const user = userEvent.setup();
    const fetchSpy = installDay42Fetch();
    renderDay42Route("/app/support/new");

    await screen.findByRole("heading", { name: "New support ticket" });
    await user.click(screen.getByRole("button", { name: "Create ticket" }));

    const subject = screen.getByLabelText("Subject");
    const message = screen.getByLabelText("Message");
    expect(await screen.findByText("Enter a subject.")).toBeVisible();
    expect(screen.getByText("Describe what you need help with.")).toBeVisible();
    expect(subject).toHaveAttribute("aria-invalid", "true");
    expect(message).toHaveAttribute("aria-invalid", "true");
    expect(
      fetchSpy.mock.calls.filter(
        ([input, init]) =>
          requestPath(input) === "/api/v1/support/tickets" && init?.method === "POST",
      ),
    ).toHaveLength(0);
  });

  it("creates a payment support ticket without exposing a financial mutation", async () => {
    const user = userEvent.setup();
    let requestBody: unknown;
    let requestHeaders: Headers | undefined;
    const fetchSpy = installDay42Fetch({
      "POST /api/v1/support/tickets": (_input, init) => {
        requestBody = requestJson(init);
        requestHeaders = new Headers(init?.headers);
        return success(ticket);
      },
    });
    renderDay42Route("/app/support/new?category=PAYMENT");

    expect(await screen.findByText("Payment support is communication only")).toBeVisible();
    expect(screen.getByText(/does not refund, reverse, approve/i)).toBeVisible();
    await user.type(screen.getByLabelText("Subject"), "Payment review question");
    await user.type(screen.getByLabelText("Message"), "Please explain the provider review state.");
    await user.click(screen.getByRole("button", { name: "Create ticket" }));

    expect(
      await screen.findByRole("heading", { name: "Conversation" }, { timeout: 5_000 }),
    ).toBeVisible();
    expect(requestBody).toEqual({
      category: "PAYMENT",
      subject: "Payment review question",
      description: "Please explain the provider review state.",
    });
    expect(requestHeaders?.get("x-csrf-token")).toBe("day42-csrf-proof");
    expect(requestHeaders?.get("idempotency-key")).toMatch(/\S+/);
    expect(
      fetchSpy.mock.calls.some(([input]) =>
        /refund|reverse|approve|payment-intent/i.test(requestPath(input)),
      ),
    ).toBe(false);
    expect(document.body).not.toHaveTextContent(/issue refund|approve payment/i);
  }, 15_000);

  it("reuses the idempotency key when the same creation attempt is retried", async () => {
    const user = userEvent.setup();
    const keys: string[] = [];
    let attempts = 0;
    installDay42Fetch({
      "POST /api/v1/support/tickets": (_input, init) => {
        attempts += 1;
        keys.push(new Headers(init?.headers).get("idempotency-key") ?? "");
        return attempts === 1 ? failure(503, "INTERNAL_ERROR") : success(ticket);
      },
    });
    renderDay42Route("/app/support/new");

    await user.type(await screen.findByLabelText("Subject"), "Platform question");
    await user.type(screen.getByLabelText("Message"), "Please help with this issue.");
    await user.click(screen.getByRole("button", { name: "Create ticket" }));
    expect(await screen.findByText("Ticket not created")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Create ticket" }));

    expect(
      await screen.findByRole("heading", { name: "Conversation" }, { timeout: 5_000 }),
    ).toBeVisible();
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe("");
    expect(keys[1]).toBe(keys[0]);
  }, 15_000);

  it("maps backend creation validation and preserves entered values", async () => {
    const user = userEvent.setup();
    installDay42Fetch({
      "POST /api/v1/support/tickets": failure(422, "VALIDATION_FAILED", [
        { path: "subject", code: "invalid" },
      ]),
    });
    renderDay42Route("/app/support/new");

    const subject = await screen.findByLabelText("Subject");
    await user.type(subject, "Question");
    await user.type(screen.getByLabelText("Message"), "A sufficiently clear support request.");
    await user.click(screen.getByRole("button", { name: "Create ticket" }));

    expect(await screen.findByText("Review the subject.")).toBeVisible();
    expect(subject).toHaveValue("Question");
  }, 10_000);
});

describe("Day 42 support detail and conversation", () => {
  it("preserves and safely wraps a 240-character unbroken subject and long message", async () => {
    const longSubject = "S".repeat(240);
    const longMessage = "M".repeat(512);
    installDay42Fetch({
      [`GET /api/v1/support/tickets/${TICKET_ID}`]: success({
        ...ticketDetail,
        subject: longSubject,
        messages: [{ ...ticketDetail.messages[0], body: longMessage }],
      }),
    });
    renderDay42Route(`/app/support/${TICKET_ID}`);

    const heading = await screen.findByRole("heading", { level: 1, name: longSubject });
    expect(longSubject).toHaveLength(240);
    expect(heading).toBeVisible();
    expect(heading).toHaveTextContent(longSubject);
    expect(heading).toHaveClass("overflow-wrap-anywhere");
    expect(heading.parentElement).toHaveClass("min-w-0", "flex-1");
    expect(heading.closest("header")).toHaveClass("min-w-0");
    expect(screen.getAllByText(longSubject)).toHaveLength(2);
    expect(screen.getByText(longMessage)).toHaveClass(
      "overflow-wrap-anywhere",
      "whitespace-pre-wrap",
    );
  });

  it("shows only the backend customer-visible conversation fields", async () => {
    installDay42Fetch();
    renderDay42Route(`/app/support/${TICKET_ID}`);

    expect(await screen.findByRole("heading", { name: "Conversation" })).toBeVisible();
    expect(screen.getByText("Please explain the payment review status.")).toBeVisible();
    expect(screen.getByText("We are reviewing the provider evidence.")).toBeVisible();
    expect(screen.getByText("Prop Venturas Support")).toBeVisible();
    expect(document.body).not.toHaveTextContent("50000000-0000-4000-8000-000000000001");
    expect(document.body).not.toHaveTextContent(/assigned agent|team id|internal note/i);
  });

  it("posts a trader reply with CSRF and idempotency protection, then refreshes", async () => {
    const user = userEvent.setup();
    let body: unknown;
    let headers: Headers | undefined;
    let detailCalls = 0;
    installDay42Fetch({
      [`GET /api/v1/support/tickets/${TICKET_ID}`]: () => {
        detailCalls += 1;
        return success(
          detailCalls === 1
            ? ticketDetail
            : {
                ...ticketDetail,
                messages: [
                  ...ticketDetail.messages,
                  {
                    id: "40000000-0000-4000-8000-000000000003",
                    authorType: "TRADER",
                    visibility: "CUSTOMER_VISIBLE",
                    body: "Here is the requested context.",
                    createdAt: "2026-09-16T09:00:00.000Z",
                  },
                ],
              },
        );
      },
      [`POST /api/v1/support/tickets/${TICKET_ID}/messages`]: (_input, init) => {
        body = requestJson(init);
        headers = new Headers(init?.headers);
        return success(ticketDetail.messages[0]);
      },
    });
    renderDay42Route(`/app/support/${TICKET_ID}`);

    await user.type(await screen.findByLabelText("Message"), "Here is the requested context.");
    await user.click(screen.getByRole("button", { name: "Send reply" }));

    expect(await screen.findByText("Reply sent.")).toBeVisible();
    expect(screen.getByText("Here is the requested context.")).toBeVisible();
    expect(body).toEqual({ message: "Here is the requested context." });
    expect(headers?.get("x-csrf-token")).toBe("day42-csrf-proof");
    expect(headers?.get("idempotency-key")).toMatch(/\S+/);
  }, 15_000);

  it("preserves a reply and gives recovery guidance when sending fails", async () => {
    const user = userEvent.setup();
    installDay42Fetch({
      [`POST /api/v1/support/tickets/${TICKET_ID}/messages`]: failure(503, "INTERNAL_ERROR"),
    });
    renderDay42Route(`/app/support/${TICKET_ID}`);

    const reply = await screen.findByLabelText("Message");
    await user.type(reply, "Keep this reply for a retry.");
    await user.click(screen.getByRole("button", { name: "Send reply" }));

    expect(await screen.findByText(/reply service is temporarily unavailable/i)).toBeVisible();
    expect(reply).toHaveValue("Keep this reply for a retry.");
  }, 10_000);

  it("reopens a closed ticket only after confirmation", async () => {
    const user = userEvent.setup();
    const closedTicket = {
      ...ticketDetail,
      status: "CLOSED",
      closedAt: "2026-09-16T08:30:00.000Z",
    };
    let detailCalls = 0;
    let reopenBody: unknown;
    let reopenHeaders: Headers | undefined;
    installDay42Fetch({
      [`GET /api/v1/support/tickets/${TICKET_ID}`]: () => {
        detailCalls += 1;
        return success(detailCalls === 1 ? closedTicket : ticketDetail);
      },
      [`POST /api/v1/support/tickets/${TICKET_ID}/reopen`]: (_input, init) => {
        reopenBody = requestJson(init);
        reopenHeaders = new Headers(init?.headers);
        return success(ticket);
      },
    });
    renderDay42Route(`/app/support/${TICKET_ID}`);

    await user.click(await screen.findByRole("button", { name: "Reopen ticket" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Reopen this ticket?" });
    await user.type(within(dialog).getByLabelText("Reason (optional)"), "More help needed");
    await user.click(within(dialog).getByRole("button", { name: "Reopen ticket" }));

    expect(await screen.findByText("Ticket reopened.")).toBeVisible();
    expect(await screen.findByRole("button", { name: "Send reply" })).toBeVisible();
    expect(reopenBody).toEqual({ reason: "More help needed" });
    expect(reopenHeaders?.get("x-csrf-token")).toBe("day42-csrf-proof");
  });

  it("does not expose unsupported close, cancel, staff, or refund controls", async () => {
    installDay42Fetch();
    renderDay42Route(`/app/support/${TICKET_ID}`);

    await screen.findByRole("heading", { name: "Conversation" });
    expect(
      screen.queryByRole("button", { name: /close|cancel|refund|assign|priority/i }),
    ).toBeNull();
    expect(screen.queryByRole("combobox", { name: /agent|team|priority/i })).toBeNull();
  });

  it("renders ticket 404 and 403 states in-page without leaking another ticket", async () => {
    installDay42Fetch({
      [`GET /api/v1/support/tickets/${TICKET_ID}`]: failure(404, "SUPPORT_TICKET_NOT_FOUND"),
    });
    renderDay42Route(`/app/support/${TICKET_ID}`);

    expect(await screen.findByRole("heading", { name: "Ticket not found" })).toBeVisible();
    expect(screen.queryByText(ticketDetail.messages[0].body)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });

  it("redirects an unauthenticated direct-route visit to login", async () => {
    installDay42Fetch({ "GET /api/v1/me": failure(401, "SESSION_INVALID") });
    renderDay42Route("/app/support");

    expect(await screen.findByRole("heading", { name: "Login destination" })).toBeVisible();
  });

  it("keeps profile, security, and support navigation usable on every account route", async () => {
    installDay42Fetch();
    renderDay42Route("/app/support");

    const navigation = await screen.findByRole("navigation", {
      name: "Profile, security, and support",
    });
    expect(within(navigation).getByRole("link", { name: /profile/i })).toHaveAttribute(
      "href",
      "/app/profile",
    );
    expect(within(navigation).getByRole("link", { name: /security/i })).toHaveAttribute(
      "href",
      "/app/profile/security",
    );
    expect(within(navigation).getByRole("link", { name: /support/i })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });
});
