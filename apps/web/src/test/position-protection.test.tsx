import type { ComponentProps } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TraderPosition } from "@propfirm/contracts/trading";
import { PositionProtectionDialog } from "../components/trading/position-protection-dialog";
import { ApiClientError } from "../lib/api-client";
const position: TraderPosition = {
  id: "30000000-0000-4000-8000-000000000001",
  symbol: "EURUSD",
  side: "BUY",
  initialVolume: "1",
  openVolume: "1",
  entryPrice: "1.1",
  requiredMargin: "10",
  stopLoss: "1.09",
  takeProfit: "1.12",
  openedAt: "2026-10-07T00:00:00Z",
  status: "OPEN",
  version: "1",
};
function open(onModify: ComponentProps<typeof PositionProtectionDialog>["onModify"]) {
  const onOpenChange = vi.fn();
  render(
    <PositionProtectionDialog
      accountId="PF-1"
      position={position}
      symbol={{
        symbol: "EURUSD",
        assetClass: "FOREX",
        digits: 5,
        tickSize: "0.00001",
        enabled: true,
        orderTypes: ["MARKET"],
      }}
      open
      onOpenChange={onOpenChange}
      onModify={onModify}
      returnFocus={() => undefined}
    />,
  );
  return onOpenChange;
}
describe("Edit protection dialog", () => {
  it("shows current exact levels and symbol steps, removes SL and sends only changed fields", async () => {
    const modify = vi.fn().mockResolvedValue(undefined);
    const changed = open(modify);
    expect(screen.getByLabelText("Stop loss")).toHaveAttribute("step", "0.00001");
    fireEvent.change(screen.getByLabelText("Stop loss"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save protection" }));
    await waitFor(() =>
      expect(modify).toHaveBeenCalledWith(
        "PF-1",
        position.id,
        { stopLoss: null },
        expect.any(String),
      ),
    );
    expect(changed).toHaveBeenCalledWith(false);
  });
  it("requires a change and keeps the same command after an uncertain error", async () => {
    const modify = vi
      .fn()
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 503,
          code: "ENGINE_UNAVAILABLE",
          validation: undefined,
          message: "Unavailable",
        }),
      )
      .mockResolvedValue(undefined);
    open(modify);
    fireEvent.click(screen.getByRole("button", { name: "Save protection" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Change or clear");
    expect(modify).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Take profit"), { target: { value: "1.13" } });
    fireEvent.click(screen.getByRole("button", { name: "Save protection" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Retry the same command");
    expect(screen.getByLabelText("Take profit")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Retry protection update" }));
    await waitFor(() => expect(modify).toHaveBeenCalledTimes(2));
    expect(modify.mock.calls[0]).toEqual(modify.mock.calls[1]);
  });
});
