import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WeeklyTierAnalyticsRoute } from "../routes/weekly-tier-analytics-route";
import { installFetch, ok, fail } from "./fixtures";

const tiers = [
  ["10000", "14.99", "11.99"],
  ["25000", "29.99", "23.99"],
  ["50000", "49.99", "39.99"],
  ["100000", "69.99", "55.99"],
  ["200000", "119.99", "95.99"],
];
const plans = [
  { step: "ONE_STEP", code: "PROP_VENTURAS_ONE_STEP", name: "Prop Venturas One-Step", col: 1 },
  { step: "TWO_STEP", code: "PROP_VENTURAS_TWO_STEP", name: "Prop Venturas Two-Step", col: 2 },
] as const;
const response = {
  generatedAt: "2026-10-17T12:00:00.000Z",
  definitions: {
    purchases: "Settled initial weekly obligations",
    passRate: "Completed outcomes only",
  },
  items: plans.flatMap((plan) =>
    tiers.map((tier) => ({
      id: `tier-${plan.step}-${tier[0]}`,
      modelCode: plan.code,
      modelName: plan.name,
      stepType: plan.step,
      status: "ACTIVE",
      accountSize: `${tier[0]}.00000000`,
      basePrice: "9.00000000",
      weeklyPrice: `${tier[plan.col]}000000`,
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
  ),
};

describe("current weekly tier analytics", () => {
  it("shows ten weekly tiers (both plans) with a plan label and exact revenue without retired model controls", async () => {
    const { calls } = installFetch(() => ok(response));
    render(<WeeklyTierAnalyticsRoute />);
    const table = await screen.findByRole("region", { name: "Weekly tier analytics table" });
    expect(within(table).getAllByRole("row")).toHaveLength(11);
    for (const [, one, two] of tiers) {
      expect(within(table).getByText(`${one}000000 / week`)).toBeVisible();
      expect(within(table).getByText(`${two}000000 / week`)).toBeVisible();
    }
    expect(within(table).getAllByRole("rowheader", { name: "One-Step" })).toHaveLength(5);
    expect(within(table).getAllByRole("rowheader", { name: "Two-Step" })).toHaveLength(5);
    expect(within(table).getAllByText("9007199254740993.10000000")).toHaveLength(10);
    expect(screen.queryByLabelText("Model")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Step type")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Products/ })).not.toBeInTheDocument();
    expect(calls[0]?.url.pathname).toBe("/api/v1/admin/insights/weekly-tiers");
    fireEvent.change(screen.getByLabelText("Account size"), { target: { value: "200000" } });
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(within(table).getAllByText("200000.00000000")).toHaveLength(2);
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
  it("fails closed if a row pairs a model with the wrong step type", async () => {
    installFetch(() =>
      ok({ ...response, items: [{ ...response.items[0], stepType: "TWO_STEP" }] }),
    );
    render(<WeeklyTierAnalyticsRoute />);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Invalid current weekly tier response.",
    );
  });
});
