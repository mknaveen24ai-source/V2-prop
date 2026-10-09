import { createRef } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Bar, BarChart, XAxis } from "recharts";
import { describe, expect, it, vi } from "vitest";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@propfirm/ui/components/table";
import {
  ChartBoundary,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartStyle,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@propfirm/ui/components/chart";

describe("shared UI public components", () => {
  it("retains table semantics, exact text, native props, events, and React 19 refs", () => {
    const tableRef = createRef<HTMLTableElement>();
    const cellRef = createRef<HTMLTableCellElement>();
    const onClick = vi.fn();
    render(
      <Table ref={tableRef} aria-label="Exact values" className="min-w-80" id="exact-values">
        <TableCaption>Values provided by the caller</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead scope="col">Day</TableHead>
            <TableHead scope="col">Value</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow data-state="selected" onClick={onClick}>
            <TableCell>2026-10-09</TableCell>
            <TableCell ref={cellRef}>9007199254740993.12345678</TableCell>
          </TableRow>
        </TableBody>
        <TableFooter>
          <TableRow>
            <TableCell colSpan={2}>End of values</TableCell>
          </TableRow>
        </TableFooter>
      </Table>,
    );

    const table = screen.getByRole("table", { name: "Exact values" });
    expect(tableRef.current).toBe(table);
    expect(table).toHaveAttribute("id", "exact-values");
    expect(table).toHaveClass("min-w-80");
    expect(table.parentElement).toHaveAttribute("data-slot", "table-container");
    expect(within(table).getByRole("caption")).toHaveTextContent("Values provided by the caller");
    expect(
      within(table)
        .getAllByRole("rowgroup")
        .map((group) => group.tagName),
    ).toEqual(["THEAD", "TBODY", "TFOOT"]);
    expect(within(table).getByRole("columnheader", { name: "Value" })).toHaveAttribute(
      "scope",
      "col",
    );
    const cell = within(table).getByRole("cell", { name: "9007199254740993.12345678" });
    expect(cellRef.current).toBe(cell);
    fireEvent.click(cell);
    expect(onClick).toHaveBeenCalledOnce();
    expect(cell.parentElement).toHaveAttribute("data-state", "selected");
    expect(within(table).getByRole("cell", { name: "End of values" })).toHaveAttribute(
      "colspan",
      "2",
    );
  });

  it.each([undefined, { width: 480, height: 240 }])(
    "renders real Recharts geometry and exact tooltips through the shared context at %j",
    async (initialDimension) => {
      const width = initialDimension?.width ?? 320;
      const height = initialDimension?.height ?? 200;
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
        this: HTMLElement,
      ) {
        return this.classList.contains("recharts-responsive-container") ||
          this.classList.contains("recharts-wrapper")
          ? new DOMRect(0, 0, width, height)
          : new DOMRect();
      });
      const ref = createRef<HTMLDivElement>();
      render(
        <ChartContainer
          ref={ref}
          config={{ value: { label: "Net PnL", color: "var(--success)" } }}
          aria-label="Shared chart"
          {...(initialDimension ? { initialDimension } : {})}
        >
          <BarChart data={[{ day: "2026-10-09", value: 12 }]}>
            <XAxis dataKey="day" />
            <Bar dataKey="value" fill="var(--color-value)" isAnimationActive={false} />
            <ChartTooltip
              active
              defaultIndex={0}
              content={
                <ChartTooltipContent formatter={() => <span>9007199254740993.12345678</span>} />
              }
            />
            <ChartLegend content={<ChartLegendContent />} />
          </BarChart>
        </ChartContainer>,
      );

      const chart = screen.getByLabelText("Shared chart");
      expect(ref.current).toBe(chart);
      await waitFor(() => expect(chart.querySelector(".recharts-surface")).toBeInTheDocument());
      const svg = chart.querySelector(".recharts-surface");
      expect(svg).toHaveAttribute("width", String(width));
      expect(svg).toHaveAttribute("height", String(height));
      await waitFor(() =>
        expect(chart.querySelectorAll(".recharts-bar-rectangle path")).toHaveLength(1),
      );
      expect(await screen.findByText("9007199254740993.12345678")).toBeInTheDocument();
      expect(await screen.findByText("Net PnL")).toBeInTheDocument();
    },
  );

  it("keeps light and data-theme dark configuration and per-chart color scopes", () => {
    const config = {
      value: { label: "Value", theme: { light: "var(--primary)", dark: "var(--success)" } },
      labelOnly: { label: "No color" },
    } satisfies ChartConfig;
    const { container } = render(
      <>
        <ChartStyle id="chart-a" config={config} />
        <ChartStyle id="chart-b" config={{ value: { color: "var(--danger)" } }} />
        <ChartStyle id="chart-no-color" config={{ value: { label: "Value" } }} />
      </>,
    );

    const styles = container.querySelectorAll("style");
    expect(styles).toHaveLength(2);
    expect(styles[0]?.textContent).toContain("[data-chart=chart-a]");
    expect(styles[0]?.textContent).toContain("--color-value: var(--primary)");
    expect(styles[0]?.textContent).toContain('[data-theme="dark"] [data-chart=chart-a]');
    expect(styles[0]?.textContent).toContain("--color-value: var(--success)");
    expect(styles[0]?.textContent).not.toContain("--color-labelOnly");
    expect(styles[1]?.textContent).toContain("[data-chart=chart-b]");
    expect(styles[1]?.textContent).toContain("--color-value: var(--danger)");
  });

  it("keeps chart failures isolated from surrounding exact values", () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    function BrokenChart(): never {
      throw new Error("Chart rendering failed");
    }
    render(
      <>
        <p>Exact total: 9007199254740993.12345678</p>
        <ChartBoundary fallback={<p role="status">Chart unavailable</p>}>
          <BrokenChart />
        </ChartBoundary>
      </>,
    );

    expect(screen.getByRole("status")).toHaveTextContent("Chart unavailable");
    expect(screen.getByText("Exact total: 9007199254740993.12345678")).toBeInTheDocument();
  });
});
