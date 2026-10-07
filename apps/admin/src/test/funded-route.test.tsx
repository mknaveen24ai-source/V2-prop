import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { FundedRoute } from "../routes/funded-route";
import { fail, installFetch, ok } from "./fixtures";
const account = {
  fundedAccountId: "84000000-0000-4000-8000-000000000001",
  userId: "84000000-0000-4000-8000-000000000002",
  publicAccountId: "PZ-FUNDED-8401",
  status: "FUNDED_ACTIVATION_PENDING",
  originalFundedSize: "5000.00000000",
  balance: null,
  equity: null,
  staticFloor: null,
  inactivityDeadlineAt: null,
  version: "1",
};
describe("Funded activation dialog", () => {
  it("validates, cancels, retains errors and confirms with authoritative reload", async () => {
    document.cookie = "pf_csrf=funded-dialog-proof";
    let attempts = 0;
    let active = false;
    const { calls } = installFetch((url, init) => {
      if (init.method === "POST") {
        attempts++;
        if (attempts === 1) return fail(409, "STATE_CONFLICT", "Capacity unavailable");
        active = true;
        return ok({ status: "ACTIVE" });
      }
      return ok([{ ...account, status: active ? "ACTIVE" : account.status }]);
    });
    render(
      <MemoryRouter>
        <FundedRoute />
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Activate", exact: true }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(calls.filter((c) => c.init.method === "POST")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Activate", exact: true }));
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "no" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm activation" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("3 and 500");
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: "Capacity verified" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm activation" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Capacity unavailable");
    fireEvent.click(screen.getByRole("button", { name: "Confirm activation" }));
    expect(
      await screen.findByText("Activation confirmed. Refreshing funded authority."),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Activate", exact: true }),
      ).not.toBeInTheDocument(),
    );
    const request = calls.find((c) => c.init.method === "POST");
    expect(JSON.parse(request!.init.body as string)).toEqual({ reason: "Capacity verified" });
    expect((request!.init.headers as Headers).get("x-csrf-token")).toBe("funded-dialog-proof");
  });
});
