import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Participants } from "../routes/competition-detail-route";
import type { AdminCompetitionEntry } from "../lib/competition-api";
const entry: AdminCompetitionEntry = {
  id: "entry-1",
  publicEntryId: "PZ-ENTRY-1",
  competitionId: "competition-1",
  tradingAccountId: "account-1",
  publicAccountId: "PZ-ACCOUNT-1",
  participantType: "REAL",
  status: "ACTIVE",
  publicAlias: "Reviewed trader",
  registeredAt: "2026-09-24T12:00:00Z",
  activatedAt: null,
  endedAt: null,
  disqualifiedAt: null,
  finalBalance: "100000.00000000",
  finalEquity: "100000.00000000",
  maximumDrawdownPercent: "0.00000000",
  version: "1",
};
describe("Competition participant review", () => {
  it("filters participants by type and status and preserves exact financial strings", () => {
    render(
      <Participants
        entries={[
          entry,
          {
            ...entry,
            id: "entry-2",
            publicEntryId: "PZ-ENTRY-2",
            participantType: "TEST",
            status: "DISQUALIFIED",
            publicAlias: "Test simulation",
          },
        ]}
        competitionStatus="ENDED"
        selectAction={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Participant type"), { target: { value: "TEST" } });
    expect(screen.getByText("Test simulation")).toBeInTheDocument();
    expect(screen.queryByText("Reviewed trader")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Entry status"), { target: { value: "ACTIVE" } });
    expect(screen.getByText("No participants match this view.")).toBeInTheDocument();
  });
  it("allows disqualification/correction only in their respective lifecycle windows", () => {
    const action = vi.fn();
    const { rerender } = render(
      <Participants entries={[entry]} competitionStatus="ACTIVE" selectAction={action} />,
    );
    expect(screen.getByRole("button", { name: "Correct" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Disqualify" }));
    expect(action).toHaveBeenCalledWith(entry, "DQ");
    rerender(
      <Participants entries={[entry]} competitionStatus="FINALIZING" selectAction={action} />,
    );
    const row = screen.getByText("Reviewed trader").closest("tr")!;
    expect(within(row).getAllByText("100000.00000000", { selector: "td" })[0]).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Correct" }));
    expect(action).toHaveBeenCalledWith(entry, "CORRECTION");
    rerender(
      <Participants entries={[entry]} competitionStatus="COMPLETED" selectAction={action} />,
    );
    expect(screen.getByRole("button", { name: "Disqualify" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Correct" })).toBeDisabled();
  });
});
