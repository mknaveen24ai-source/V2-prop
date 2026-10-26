import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WeeklyTierAnalyticsRoute } from "../routes/weekly-tier-analytics-route";
import { installFetch, ok, fail } from "./fixtures";

const tiers = [
  ["10000", "9"],
  ["25000", "19"],
  ["50000", "29"],
  ["100000", "49"],
  ["200000", "99"],
];
const response = {
  generatedAt: "2026-10-17T12:00:00.000Z",
  definitions: {
    purchases: "Settled initial weekly obligations",
    passRate: "Completed outcomes only",
  },
  items: tiers.map(([size, price]) => ({
    id: `tier-${size}`,
    modelCode: "PROP_VENTURAS_ONE_STEP",
    modelName: "Prop Venturas One-Step",
    stepType: "ONE_STEP",
    status: "ACTIVE",
    accountSize: `${size}.00000000`,
    basePrice: `${price}.00000000`,
    purchases: 1,
    revenue: "9007199254740993.10000000",
    active: 1,
    pending: 0,
    passed: 0,
    failed: 0,
    expired: 0,
    funded: 0,
    passRate: null,
  })),
};

describe("current weekly tier analytics", () => {
  it("shows exactly five weekly tiers and exact revenue without retired model controls", async () => {
    const { calls } = installFetch(() => ok(response));
    render(<WeeklyTierAnalyticsRoute />);
    const table = await screen.findByRole("region", { name: "Weekly tier analytics table" });
    expect(within(table).getAllByRole("row")).toHaveLength(6);
    for (const [, price] of tiers)
      expect(within(table).getByText(`${price}.00000000 / week`)).toBeVisible();
    expect(within(table).getAllByText("9007199254740993.10000000")).toHaveLength(5);
    expect(screen.queryByLabelText("Model")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Step type")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Products/ })).not.toBeInTheDocument();
    expect(calls[0]?.url.pathname).toBe("/api/v1/admin/insights/weekly-tiers");
    fireEvent.change(screen.getByLabelText("Account size"), { target: { value: "200000" } });
    expect(within(table).getAllByRole("row")).toHaveLength(2);
    expect(within(table).getByText("200000.00000000")).toBeVisible();
  });
  it("shows server failure with retry and rejects retired rows", async () => {
    let succeed = false;
    installFetch(() =>
      succeed ? ok(response) : fail(503, "UNAVAILABLE", "Weekly analytics unavailable"),
    );
    render(<WeeklyTierAnalyticsRoute />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Weekly analytics unavailable");
    succeed = true;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(
      await screen.findByRole("region", { name: "Weekly tier analytics table" }),
    ).toBeVisible();
  });
  it("fails closed if the service returns a retired tier", async () => {
    installFetch(() =>
      ok({
        ...response,
        items: [{ ...response.items[0], modelCode: "RETIRED", status: "RETIRED" }],
      }),
    );
    render(<WeeklyTierAnalyticsRoute />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Invalid current weekly tier response.",
    );
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
});
