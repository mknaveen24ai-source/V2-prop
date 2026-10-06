import { fireEvent, render, screen } from "@testing-library/react";
import { ThemeProvider, useTheme } from "@propfirm/ui/theme";
import { describe, expect, it, vi } from "vitest";
import { MarketChart } from "../components/trading/market-chart";

const mocks = vi.hoisted(() => {
  const setData = vi.fn();
  const update = vi.fn();
  const seriesApplyOptions = vi.fn();
  const chartApplyOptions = vi.fn();
  const fitContent = vi.fn();
  const resize = vi.fn();
  const remove = vi.fn();
  const addSeries = vi.fn((definition: unknown) => {
    void definition;
    return { setData, update, applyOptions: seriesApplyOptions };
  });
  const createChart = vi.fn(
    (element: HTMLElement, options: { layout: { attributionLogo: boolean } }) => {
      void element;
      void options;
      return {
        addSeries,
        applyOptions: chartApplyOptions,
        timeScale: () => ({ fitContent }),
        resize,
        remove,
      };
    },
  );
  return {
    setData,
    update,
    seriesApplyOptions,
    chartApplyOptions,
    fitContent,
    resize,
    remove,
    addSeries,
    createChart,
  };
});

vi.mock("lightweight-charts", () => ({
  CandlestickSeries: { type: "candlestick" },
  createChart: mocks.createChart,
}));

const first = Object.freeze({
  openTime: "2026-09-18T07:00:00.000Z",
  open: "1.1234",
  high: "1.1245",
  low: "1.123",
  close: "1.1241",
  isOpen: false,
});
const second = Object.freeze({
  openTime: "2026-09-18T08:00:00.000Z",
  open: "1.1241",
  high: "1.125",
  low: "1.1239",
  close: "1.1248",
  isOpen: true,
});

function SwitchTheme() {
  const { toggleTheme } = useTheme();
  return (
    <button type="button" onClick={toggleTheme}>
      Toggle theme
    </button>
  );
}

describe("MarketChart", () => {
  it("uses the v5 candle series, initial setData, incremental updates, and cleanup", () => {
    const disconnect = vi.fn();
    const observe = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe = observe;
        disconnect = disconnect;
      },
    );
    mocks.createChart.mockClear();
    mocks.addSeries.mockClear();
    mocks.setData.mockClear();
    mocks.update.mockClear();
    mocks.fitContent.mockClear();
    mocks.remove.mockClear();
    const bars = [first];
    const view = render(
      <ThemeProvider>
        <SwitchTheme />
        <MarketChart digits={5} tickSize="0.00001" bars={bars} patch={null} />
      </ThemeProvider>,
    );
    expect(mocks.createChart).toHaveBeenCalledTimes(1);
    expect(mocks.createChart.mock.calls[0]?.[1]?.layout?.attributionLogo).toBe(true);
    expect(mocks.addSeries.mock.calls[0]?.[0]).toEqual({ type: "candlestick" });
    expect(mocks.seriesApplyOptions).toHaveBeenCalledWith({
      priceFormat: { type: "price", precision: 5, minMove: 0.00001 },
    });
    expect(mocks.setData).toHaveBeenCalledTimes(1);
    expect(mocks.fitContent).toHaveBeenCalledTimes(1);
    view.rerender(
      <ThemeProvider>
        <SwitchTheme />
        <MarketChart
          digits={5}
          tickSize="0.00001"
          bars={bars}
          patch={{ sequence: 1, bars: [first, second] }}
        />
      </ThemeProvider>,
    );
    expect(mocks.update).toHaveBeenCalledTimes(2);
    expect((mocks.update.mock.calls[0]?.[0] as { time: number }).time).toBe(
      Date.parse(first.openTime) / 1000,
    );
    expect((mocks.update.mock.calls[1]?.[0] as { time: number }).time).toBe(
      Date.parse(second.openTime) / 1000,
    );
    expect(mocks.fitContent).toHaveBeenCalledTimes(1);
    const optionsBeforeTheme = mocks.chartApplyOptions.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Toggle theme" }));
    expect(mocks.chartApplyOptions.mock.calls.length).toBeGreaterThan(optionsBeforeTheme);
    expect(mocks.createChart).toHaveBeenCalledTimes(1);
    for (const [digits, tickSize, minMove] of [
      [2, "0.01", 0.01],
      [1, "0.1", 0.1],
      [0, "1", 1],
      [5, "0.00001", 0.00001],
    ] as const) {
      view.rerender(
        <ThemeProvider>
          <SwitchTheme />
          <MarketChart digits={digits} tickSize={tickSize} bars={bars} patch={null} />
        </ThemeProvider>,
      );
      expect(mocks.seriesApplyOptions).toHaveBeenLastCalledWith({
        priceFormat: { type: "price", precision: digits, minMove },
      });
    }
    expect(mocks.createChart).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(mocks.remove).toHaveBeenCalledTimes(1);
    expect(observe).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});
