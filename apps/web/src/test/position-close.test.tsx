import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { TraderPosition, TraderTradingAccount } from "@propfirm/contracts/trading";
import { PositionsOrdersPanel } from "../components/trading/positions-orders-panel";
import { ApiClientError } from "../lib/api-client";

const account: TraderTradingAccount = {
  publicAccountId: "PF-ACCOUNT-1",
  purpose: "COMPETITION",
  status: "ACTIVE",
  currency: "USD",
  accountSize: "1000.00000000",
  context: { kind: "COMPETITION" },
  capabilities: {
    orderTypes: ["MARKET"],
    cancelPendingOrder: true,
    closePosition: true,
    partialClose: true,
  },
};
const position: TraderPosition = {
  id: "30000000-0000-4000-8000-000000000001",
  symbol: "EURUSD",
  side: "SELL",
  initialVolume: "2.00000000",
  openVolume: "0.75000000",
  entryPrice: "1.1",
  requiredMargin: "10",
  stopLoss: null,
  takeProfit: null,
  openedAt: "2026-10-05T00:00:00.000Z",
  status: "OPEN",
  version: "2",
};

function panel(
  onClose = vi
    .fn<(...args: [string, string, string, string]) => Promise<void>>()
    .mockResolvedValue(),
  items: readonly TraderPosition[] = [position],
) {
  const onRefresh = vi.fn();
  const element = (positions: readonly TraderPosition[]) => (
    <PositionsOrdersPanel
      account={account}
      symbols={[
        {
          symbol: "EURUSD",
          assetClass: "FOREX",
          digits: 5,
          tickSize: "0.00001",
          enabled: true,
          orderTypes: ["MARKET"],
        },
      ]}
      orders={{ status: "ready", data: [] }}
      positions={{ status: "ready", data: positions }}
      onRefresh={onRefresh}
      onCancel={vi.fn()}
      onClose={onClose}
    />
  );
  const view = render(element(items));
  return {
    ...view,
    onClose,
    update: (positions: readonly TraderPosition[]) => view.rerender(element(positions)),
  };
}

async function openClose() {
  await userEvent.click(screen.getByRole("tab", { name: "Positions" }));
  await userEvent.click(screen.getByRole("button", { name: "Close" }));
}

describe("manual position close confirmation", () => {
  it("exposes Close only for OPEN positions", async () => {
    panel(undefined, [position, { ...position, id: "closing-position", status: "CLOSING" }]);
    await userEvent.click(screen.getByRole("tab", { name: "Positions" }));
    expect(screen.getAllByRole("button", { name: "Close" })).toHaveLength(1);
    expect(screen.getByText("CLOSING").closest("tr")).not.toHaveTextContent("Close");
  });

  it("requires explicit confirmation showing symbol, direction, type and authoritative open volume", async () => {
    const { onClose } = panel();
    await openClose();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toHaveTextContent("EURUSD · SELL");
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Requested close volume: 0.75000000");
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Action: Full close");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();
  });

  it("sends account, position and remaining volume exactly once while pending", async () => {
    let resolve: (() => void) | undefined;
    const onClose = vi.fn<(...args: [string, string, string, string]) => Promise<void>>(
      () =>
        new Promise<void>((done) => {
          resolve = done;
        }),
    );
    panel(onClose);
    await openClose();
    const confirm = screen.getByRole("button", { name: "Confirm full close" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledWith(
      account.publicAccountId,
      position.id,
      "0.75000000",
      expect.stringMatching(/^[A-Za-z0-9._:-]{1,128}$/),
    );
    expect(screen.getByRole("button", { name: "Closing…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(screen.getByRole("alertdialog")).toBeVisible();
    resolve?.();
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });

  it.each(["0", "-1", "0.75000001", "0.000000001", "1e-2", "01.0"])(
    "blocks invalid partial volume %s",
    async (volume) => {
      const { onClose } = panel();
      await openClose();
      await userEvent.click(screen.getByLabelText("Partial Close"));
      await userEvent.type(screen.getByLabelText("Close volume"), volume);
      expect(screen.getByLabelText("Close volume")).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByRole("button", { name: "Confirm partial close" })).toBeDisabled();
      expect(onClose).not.toHaveBeenCalled();
    },
  );

  it("previews exact remaining volume and submits a valid partial close", async () => {
    const { onClose } = panel();
    await openClose();
    await userEvent.click(screen.getByLabelText("Partial Close"));
    await userEvent.type(screen.getByLabelText("Close volume"), "0.00000001");
    expect(screen.getByRole("alertdialog")).toHaveTextContent(
      "Remaining volume preview: 0.74999999",
    );
    await userEvent.click(screen.getByRole("button", { name: "Confirm partial close" }));
    expect(onClose).toHaveBeenCalledWith(
      account.publicAccountId,
      position.id,
      "0.00000001",
      expect.any(String),
    );
  });

  it("labels a partial input equal to the open volume as a full close", async () => {
    panel();
    await openClose();
    await userEvent.click(screen.getByLabelText("Partial Close"));
    await userEvent.type(screen.getByLabelText("Close volume"), "0.75");
    expect(screen.getByRole("button", { name: "Confirm full close" })).toBeEnabled();
  });

  it("shows a backend rejection without leaking arbitrary internal errors", async () => {
    const onClose = vi
      .fn<(...args: [string, string, string, string]) => Promise<void>>()
      .mockRejectedValue(
        new ApiClientError({
          status: 409,
          code: "POSITION_NOT_OPEN",
          message: "Position is not open at the requested volume",
          validation: undefined,
        }),
      );
    panel(onClose);
    await openClose();
    await userEvent.click(screen.getByRole("button", { name: "Confirm full close" }));
    expect(await screen.findByText("Position is not open at the requested volume")).toBeVisible();
    onClose.mockRejectedValueOnce(new Error("internal stack secret"));
    await userEvent.click(screen.getByRole("button", { name: "Confirm full close" }));
    expect(await screen.findByText("The position was not closed. Try again.")).toBeVisible();
    expect(document.body).not.toHaveTextContent("internal stack secret");
  });

  it("retains payload and idempotency key after an uncertain response, dismissal and a changed position", async () => {
    const onClose = vi
      .fn<(...args: [string, string, string, string]) => Promise<void>>()
      .mockRejectedValueOnce(
        new ApiClientError({
          status: 504,
          code: "ENGINE_UNAVAILABLE",
          message: "Unavailable",
          validation: undefined,
        }),
      )
      .mockResolvedValue();
    const view = panel(onClose);
    await openClose();
    await userEvent.click(screen.getByRole("button", { name: "Confirm full close" }));
    const original = onClose.mock.calls[0];
    await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    view.update([{ ...position, openVolume: "0.25", version: "3" }]);
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Requested close volume: 0.75000000");
    await userEvent.click(screen.getByRole("button", { name: "Retry same close" }));
    expect(onClose.mock.calls[1]).toEqual(original);
  });

  it.each(["removed", "changed", "closing"])(
    "blocks a new close when the selected position is %s",
    async (change) => {
      const view = panel();
      await openClose();
      view.update(
        change === "removed"
          ? []
          : [
              {
                ...position,
                ...(change === "changed"
                  ? { openVolume: "0.25", version: "3" }
                  : { status: "CLOSING" as const }),
              },
            ],
      );
      expect(screen.getByRole("button", { name: "Confirm full close" })).toBeDisabled();
      expect(screen.getByText(/Position state changed/)).toBeVisible();
      expect(view.onClose).not.toHaveBeenCalled();
    },
  );
});
