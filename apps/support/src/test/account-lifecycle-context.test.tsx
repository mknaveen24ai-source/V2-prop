import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AccountLifecycleContext } from "../components/account-lifecycle-context";
import type { SupportLifecyclePage } from "../lib/support-api";

const mocks = vi.hoisted(() => ({ accountLifecyclesPage: vi.fn() }));
vi.mock("../lib/support-api", () => ({ accountLifecyclesPage: mocks.accountLifecyclesPage }));

const ticketId = "11111111-1111-4111-8111-111111111111";
const lifecycle: NonNullable<SupportLifecyclePage["items"][number]["lifecycle"]> = {
  state: "EXPIRED",
  coverage: "LAPSED",
  paidThrough: "2026-11-01T00:00:00Z",
  unpaidTerminationAt: "2026-11-11T00:00:00Z",
  inactivityDeadlineAt: null,
  lastQualifyingActivityAt: null,
  holdReasons: ["SUBSCRIPTION_EXPIRY"],
  liquidation: { required: true, state: "PENDING", reason: "SUBSCRIPTION_EXPIRY" },
  terminal: null,
  nextAssistance: "ESCALATE_TO_ADMIN",
};
const page = (over: Partial<SupportLifecyclePage> = {}): SupportLifecyclePage => ({
  asOf: "2026-11-12T00:00:00Z",
  items: [
    { publicAccountId: "ACC-1", accountLabel: "Evaluation ACC-1", model: "ROLLING", lifecycle },
    {
      publicAccountId: "ACC-2",
      accountLabel: "Funded ACC-2",
      model: "UNAVAILABLE",
      lifecycle: null,
    },
    {
      publicAccountId: "ACC-3",
      accountLabel: "Competition ACC-3",
      model: "NOT_APPLICABLE",
      lifecycle: null,
    },
  ],
  nextCursor: null,
  ...over,
});
beforeEach(() => vi.clearAllMocks());

describe("Support account lifecycle context (V34)", () => {
  it("shows safe facts and an explanation with no mutation control", () => {
    render(<AccountLifecycleContext ticketId={ticketId} initial={page()} contextAvailable />);
    expect(screen.getByText("Evaluation ACC-1")).toBeVisible();
    expect(screen.getByText("Subscription expiry", { selector: "dd" })).toBeVisible();
    expect(screen.getByText(/Escalate to an Admin/)).toBeVisible();
    expect(screen.getByText(/Lifecycle details are temporarily unavailable/)).toBeVisible();
    expect(screen.getByText(/does not apply to this account/)).toBeVisible();
    expect(
      screen.queryByRole("button", {
        name: /approve|release|proceed|price|discount|reopen|resolve|commission/i,
      }),
    ).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });
  it("explains an unavailable context and an unreadable one differently", () => {
    const { rerender } = render(
      <AccountLifecycleContext ticketId={ticketId} initial={null} contextAvailable={false} />,
    );
    expect(screen.getByText(/unavailable for this support session/)).toBeVisible();
    rerender(<AccountLifecycleContext ticketId={ticketId} initial={null} contextAvailable />);
    expect(screen.getByText(/could not be read right now/)).toBeVisible();
    rerender(
      <AccountLifecycleContext
        ticketId={ticketId}
        initial={page({ items: [] })}
        contextAvailable
      />,
    );
    expect(screen.getByText("This customer has no accounts.")).toBeVisible();
  });
  it("loads further accounts by cursor and appends them", async () => {
    mocks.accountLifecyclesPage.mockResolvedValue(
      page({
        items: [
          {
            publicAccountId: "ACC-9",
            accountLabel: "Evaluation ACC-9",
            model: "LEGACY",
            lifecycle: null,
          },
        ],
      }),
    );
    render(
      <AccountLifecycleContext
        ticketId={ticketId}
        initial={page({ nextCursor: "next-1" })}
        contextAvailable
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Load more accounts" }));
    await waitFor(() => expect(screen.getByText("Evaluation ACC-9")).toBeVisible());
    expect(mocks.accountLifecyclesPage).toHaveBeenCalledWith(ticketId, "next-1");
    expect(screen.getByText("Evaluation ACC-1")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Load more accounts" })).toBeNull();
  });
  it("keeps the loaded accounts and reports a failed page", async () => {
    mocks.accountLifecyclesPage.mockRejectedValue(new Error("Service down"));
    render(
      <AccountLifecycleContext
        ticketId={ticketId}
        initial={page({ nextCursor: "next-1" })}
        contextAvailable
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Load more accounts" }));
    expect(await screen.findByText("Service down")).toBeVisible();
    expect(screen.getByText("Evaluation ACC-1")).toBeVisible();
  });
});
