import type { HistoricalBarInterval } from "@propfirm/contracts/trading";
import { HISTORICAL_INTERVALS } from "../../lib/trading-api";

export function TimeframeSelector({
  value,
  onChange,
}: {
  readonly value: HistoricalBarInterval;
  readonly onChange: (value: HistoricalBarInterval) => void;
}) {
  return (
    <div
      className="flex min-w-0 gap-1 overflow-x-auto rounded-md border border-border bg-background-secondary p-1"
      aria-label="Chart timeframe"
    >
      {HISTORICAL_INTERVALS.map((interval) => (
        <button
          key={interval}
          type="button"
          aria-pressed={value === interval}
          onClick={() => onChange(interval)}
          className="min-h-11 min-w-11 shrink-0 rounded-sm px-2 text-caption font-semibold text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-accent aria-pressed:text-foreground sm:min-h-9"
        >
          {interval}
        </button>
      ))}
    </div>
  );
}
