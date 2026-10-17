import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, beforeEach } from "vitest";
import { newsBlackouts } from "@propfirm/contracts";
import { NewsCalendarRoute } from "../routes/news-calendar-route";
import { installFetch, ok, fail } from "./fixtures";
const event = {
  id: "10000000-0000-4000-8000-000000000001",
  title: "Synthetic JPY speech",
  currency: "JPY",
  impact: "HIGH" as const,
  scheduledAt: "2026-10-19T00:01:00.000Z",
  status: "SCHEDULED" as const,
};
const week = {
  weekStart: "2026-10-19T00:00:00.000Z",
  version: "1",
  publishedVersion: null,
  contentHash: "a".repeat(64),
  events: newsBlackouts([event]),
};
function handler(url: URL) {
  if (url.pathname.endsWith("/upcoming")) return ok([]);
  if (url.pathname.endsWith("/review")) return ok(week);
  return ok([week]);
}
beforeEach(() => {
  document.cookie = "pf_csrf=synthetic-csrf";
});
describe("MANUAL-NEWS-001 Admin weekly workflow", () => {
  it("reviews exact UTC cross-week bounds and requires confirmation before publication", async () => {
    const { calls } = installFetch((url) => {
      if (url.pathname.endsWith("/reauth"))
        return ok({ reauthenticated: true, scope: "NEWS_CALENDAR_PUBLISH", proof: "proof" });
      if (url.pathname.endsWith("/publish")) return ok({ ...week, publishedVersion: "1" });
      return handler(url);
    });
    render(<NewsCalendarRoute />);
    fireEvent.click(await screen.findByRole("button", { name: "2026-10-19 · Draft" }));
    fireEvent.change(screen.getByLabelText("Audit reason"), {
      target: { value: "Verified source schedule" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Review for publication" }));
    expect(await screen.findByText("Review and confirm publication")).toBeVisible();
    expect(screen.getAllByText(/2026-10-18 23:58:00.000 UTC/).length).toBeGreaterThan(0);
    const publish = screen.getByRole("button", { name: "Confirm and publish version 1" });
    expect(publish).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Admin password"), {
      target: { value: "synthetic-password" },
    });
    fireEvent.change(screen.getByLabelText("Authenticator code"), { target: { value: "123456" } });
    expect(publish).toBeDisabled();
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(publish);
    await waitFor(() => expect(calls.some((c) => c.url.pathname.endsWith("/publish"))).toBe(true));
    const call = calls.find((c) => c.url.pathname.endsWith("/publish"))!;
    expect(JSON.parse(call.init.body as string)).toMatchObject({
      version: "1",
      contentHash: week.contentHash,
      confirm: true,
    });
    expect(new Headers(call.init.headers).get("x-admin-reauth-proof")).toBe("proof");
  });
  it("saves explicit cancellations and strips preview-only fields from draft commands", async () => {
    const { calls } = installFetch((url, init) =>
      url.pathname.endsWith("/draft") && init.method === "POST"
        ? ok({ ...week, version: "2", events: newsBlackouts([{ ...event, status: "CANCELLED" }]) })
        : handler(url),
    );
    render(<NewsCalendarRoute />);
    fireEvent.click(await screen.findByRole("button", { name: "2026-10-19 · Draft" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel event" }));
    fireEvent.change(screen.getByLabelText("Audit reason"), {
      target: { value: "Source cancelled event" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(calls.some((c) => c.url.pathname.endsWith("/draft"))).toBe(true));
    const body: unknown = JSON.parse(
      calls.find((c) => c.url.pathname.endsWith("/draft"))!.init.body as string,
    );
    expect(body).toMatchObject({ events: [{ ...event, status: "CANCELLED" }], version: "1" });
  });
  it("shows load failures as failures rather than a missing schedule", async () => {
    installFetch(() => fail(503, "NEWS_CALENDAR_UNAVAILABLE", "Calendar authority unavailable"));
    render(<NewsCalendarRoute />);
    expect((await screen.findAllByText("Could not load data")).length).toBeGreaterThan(0);
    expect(screen.queryByText("No weekly schedules published or drafted.")).toBeNull();
  });
});
