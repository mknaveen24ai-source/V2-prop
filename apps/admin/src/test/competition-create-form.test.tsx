import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminCompetitionDetail } from "../lib/competition-api";

const createCompetition = vi.hoisted(() => vi.fn());
vi.mock("../lib/competition-api", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createCompetition,
}));
import { CompetitionCreateForm } from "../components/competition-create-form";

const source = {
  id: "competition-1",
  slug: "spring",
  title: "Spring cup",
  description: "A competition used by the form test.",
  startMode: "FIXED_SCHEDULE",
  registrationOpensAt: "2026-12-01T10:00:00Z",
  registrationClosesAt: "2026-12-02T10:00:00Z",
  scheduledStartAt: "2026-12-03T10:00:00Z",
  participantThreshold: null,
  durationSeconds: 86400,
  capacity: { maximum: null },
  eligibility: { excludedCountries: [], minimumAccountAgeDays: 0, requireKycAtEntry: false },
  rules: {
    snapshot: {
      startingBalance: "100000",
      leverageByAssetClass: { FOREX: "100", METAL: "50", INDEX: "20" },
      allowedSymbols: ["EURUSD"],
      maxOpenPositions: 5,
      maxLotSize: "10",
      hedgingAllowed: false,
      ranking: { method: "PROFIT_PERCENT", liveBasis: "EQUITY" },
      risk: { maxDailyLossPercent: "5", maxDrawdownPercent: "10" },
    },
  },
  rewards: [],
} as unknown as AdminCompetitionDetail;

function renderForm() {
  const view = render(
    <MemoryRouter>
      <CompetitionCreateForm source={source} onCancel={() => undefined} />
    </MemoryRouter>,
  );
  return view.container.querySelector("form") as HTMLFormElement;
}

function risk() {
  return (
    createCompetition.mock.calls[0]?.[0] as { ruleSnapshot: { risk: Record<string, unknown> } }
  ).ruleSnapshot.risk;
}

describe("competition create form percent precision (D-84)", () => {
  beforeEach(() => {
    createCompetition.mockReset();
    createCompetition.mockResolvedValue({ id: "competition-2" });
  });

  it("refuses three decimals and does not submit", async () => {
    const form = renderForm();
    fireEvent.change(screen.getByLabelText(/Daily loss limit/), { target: { value: "3.255" } });
    fireEvent.submit(form);
    expect(await screen.findByText("Use at most 2 decimal places.")).toBeTruthy();
    expect(createCompetition).not.toHaveBeenCalled();
  });

  it("refuses three decimals in the drawdown field", async () => {
    const form = renderForm();
    fireEvent.change(screen.getByLabelText(/Maximum drawdown/), { target: { value: "10.001" } });
    fireEvent.submit(form);
    expect(await screen.findByText("Use at most 2 decimal places.")).toBeTruthy();
    expect(createCompetition).not.toHaveBeenCalled();
  });

  it("submits two decimals as the same string", async () => {
    const form = renderForm();
    fireEvent.change(screen.getByLabelText(/Daily loss limit/), { target: { value: "3.25" } });
    fireEvent.change(screen.getByLabelText(/Maximum drawdown/), { target: { value: "10.5" } });
    fireEvent.submit(form);
    await waitFor(() => expect(createCompetition).toHaveBeenCalledTimes(1));
    expect(risk()).toMatchObject({ maxDailyLossPercent: "3.25", maxDrawdownPercent: "10.5" });
  });

  it("submits null when the rules are blank", async () => {
    const form = renderForm();
    fireEvent.change(screen.getByLabelText(/Daily loss limit/), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText(/Maximum drawdown/), { target: { value: "  " } });
    fireEvent.submit(form);
    await waitFor(() => expect(createCompetition).toHaveBeenCalledTimes(1));
    expect(risk()).toMatchObject({ maxDailyLossPercent: null, maxDrawdownPercent: null });
  });
});
