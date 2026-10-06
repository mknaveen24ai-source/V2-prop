import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HistoricalChartPane } from "../components/trading/historical-chart-pane";

const mocks = vi.hoisted(() => ({ getHistoricalBars: vi.fn(), chart: vi.fn() }));
vi.mock("../lib/trading-api", () => ({ getHistoricalBars: mocks.getHistoricalBars }));
vi.mock("../components/trading/market-chart", () => ({
  MarketChart: (props: unknown) => {
    mocks.chart(props);
    return <div data-testid="chart" />;
  },
}));

const first = Object.freeze({
  openTime: "2026-09-18T07:00:00.000Z",
  open: "1.1234",
  high: "1.1245",
  low: "1.123",
  close: "1.1241",
  isOpen: true,
});
const finalFirst = Object.freeze({ ...first, close: "1.1242", isOpen: false });
const second = Object.freeze({
  openTime: "2026-09-18T08:00:00.000Z",
  open: "1.1242",
  high: "1.125",
  low: "1.124",
  close: "1.1248",
  isOpen: true,
});
const third = Object.freeze({ ...second, openTime: "2026-09-18T09:00:00.000Z" });

async function settle() {
  await act(async () => {
    await Promise.resolve();
  });
}

afterEach(() => {
  vi.useRealTimers();
  mocks.getHistoricalBars.mockReset();
  mocks.chart.mockReset();
});

describe("historical chart polling", () => {
  it("updates the current candle, finalizes rollover, and reloads on a gap", async () => {
    vi.useFakeTimers();
    mocks.getHistoricalBars
      .mockResolvedValueOnce({ bars: [first] })
      .mockResolvedValueOnce({ bars: [first] })
      .mockResolvedValueOnce({ bars: [finalFirst, second] })
      .mockResolvedValueOnce({ bars: [third] })
      .mockResolvedValueOnce({ bars: [finalFirst, second, third] });
    const onError = vi.fn();
    render(
      <HistoricalChartPane
        symbol="EURUSD"
        digits={5}
        tickSize="0.00001"
        interval="1h"
        onError={onError}
      />,
    );
    await settle();
    expect(mocks.getHistoricalBars.mock.calls[0]?.[2]).toBe(1000);
    expect(mocks.chart.mock.lastCall?.[0]).toMatchObject({ digits: 5, tickSize: "0.00001" });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(mocks.getHistoricalBars.mock.calls[1]?.[2]).toBe(2);
    expect((mocks.chart.mock.lastCall?.[0] as { patch: { bars: unknown[] } }).patch.bars).toEqual([
      first,
    ]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect((mocks.chart.mock.lastCall?.[0] as { patch: { bars: unknown[] } }).patch.bars).toEqual([
      finalFirst,
      second,
    ]);
    expect(screen.getByLabelText("Latest historical candle")).toHaveTextContent(
      "2026-09-18T08:00:00.000Z",
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(mocks.getHistoricalBars.mock.calls[4]?.[2]).toBe(1000);
    expect(onError).not.toHaveBeenCalled();
  });

  it("keeps good candles visible after refresh failure and offers retry", async () => {
    vi.useFakeTimers();
    mocks.getHistoricalBars
      .mockResolvedValueOnce({ bars: [first] })
      .mockRejectedValueOnce(new Error("provider down"));
    render(
      <HistoricalChartPane
        symbol="EURUSD"
        digits={5}
        tickSize="0.00001"
        interval="1h"
        onError={vi.fn()}
      />,
    );
    await settle();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(screen.getByText("History delayed / refresh failed")).toBeInTheDocument();
    expect(screen.getByTestId("chart")).toBeInTheDocument();
    const retryButton = screen.getByRole("button", { name: /Retry history/ });
    expect(retryButton).toBeInTheDocument();
    expect(retryButton.querySelector("svg")).toHaveAttribute("data-icon", "inline-start");
  });

  it("pauses hidden-tab polling and never overlaps refresh requests", async () => {
    vi.useFakeTimers();
    mocks.getHistoricalBars.mockResolvedValueOnce({ bars: [first] });
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const view = render(
      <HistoricalChartPane
        symbol="EURUSD"
        digits={5}
        tickSize="0.00001"
        interval="1h"
        onError={vi.fn()}
      />,
    );
    await settle();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(mocks.getHistoricalBars).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue("visible");
    let resolveRefresh: ((value: unknown) => void) | undefined;
    mocks.getHistoricalBars.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        }),
    );
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(mocks.getHistoricalBars).toHaveBeenCalledTimes(2);
    act(() => {
      resolveRefresh?.({ bars: [first] });
    });
    await settle();
    view.unmount();
    visibility.mockRestore();
  });

  it("discards an aborted response after a symbol switch", async () => {
    let resolveOld: ((value: unknown) => void) | undefined;
    mocks.getHistoricalBars
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockResolvedValueOnce({ bars: [second] });
    const onError = vi.fn();
    const view = render(
      <HistoricalChartPane
        key="EURUSD:1h"
        symbol="EURUSD"
        digits={5}
        tickSize="0.00001"
        interval="1h"
        onError={onError}
      />,
    );
    await settle();
    view.rerender(
      <HistoricalChartPane
        key="XAUUSD:1h"
        symbol="XAUUSD"
        digits={2}
        tickSize="0.01"
        interval="1h"
        onError={onError}
      />,
    );
    await settle();
    act(() => {
      resolveOld?.({ bars: [first] });
    });
    await settle();
    expect(mocks.chart.mock.lastCall?.[0]).toMatchObject({ digits: 2, tickSize: "0.01" });
    expect(screen.getByLabelText("Latest historical candle")).toHaveTextContent(
      "XAUUSD 1h. Candle opened 2026-09-18T08:00:00.000Z",
    );
  });
});
