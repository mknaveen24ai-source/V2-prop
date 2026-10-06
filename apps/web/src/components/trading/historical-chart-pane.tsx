import * as React from "react";
import { RefreshCwIcon } from "lucide-react";
import type {
  CanonicalTradingSymbol,
  HistoricalBarInterval,
  TraderHistoricalBar,
} from "@propfirm/contracts/trading";
import { Button } from "@propfirm/ui/components/button";
import { getHistoricalBars } from "../../lib/trading-api";
import { MarketChart, type ChartPatch } from "./market-chart";

const INITIAL_HISTORY_LIMIT = 1000 as const;
const REFRESH_HISTORY_LIMIT = 2 as const;

export function HistoricalChartPane({
  symbol,
  digits,
  tickSize,
  interval,
  onError,
}: {
  readonly symbol: CanonicalTradingSymbol;
  readonly digits: number;
  readonly tickSize: string;
  readonly interval: HistoricalBarInterval;
  readonly onError: (error: unknown) => void;
}) {
  const [fullBars, setFullBars] = React.useState<readonly TraderHistoricalBar[]>([]);
  const [latest, setLatest] = React.useState<TraderHistoricalBar | null>(null);
  const [patch, setPatch] = React.useState<ChartPatch | null>(null);
  const [status, setStatus] = React.useState<"loading" | "ready" | "empty" | "error" | "delayed">(
    "loading",
  );
  const [retry, retryLoad] = React.useReducer((value: number) => value + 1, 0);
  const latestRef = React.useRef<TraderHistoricalBar | null>(null);
  const sequenceRef = React.useRef(0);

  React.useEffect(() => {
    let active = true;
    let busy = false;
    let request: AbortController | null = null;
    const load = async (limit: typeof INITIAL_HISTORY_LIMIT | typeof REFRESH_HISTORY_LIMIT) => {
      if (!active || busy) return;
      busy = true;
      const controller = new AbortController();
      request = controller;
      try {
        const response = await getHistoricalBars(symbol, interval, limit, controller.signal);
        if (!active) return;
        if (limit === INITIAL_HISTORY_LIMIT) {
          latestRef.current = response.bars.at(-1) ?? null;
          setLatest(latestRef.current);
          setPatch(null);
          setFullBars(response.bars);
          setStatus(response.bars.length === 0 ? "empty" : "ready");
          return;
        }
        if (response.bars.length === 0) {
          setStatus(latestRef.current === null ? "empty" : "delayed");
          return;
        }
        const current = latestRef.current;
        if (current === null) {
          void loadFullAfterCurrent();
          return;
        }
        const overlap = response.bars.findIndex((bar) => bar.openTime === current.openTime);
        const newest = response.bars.at(-1);
        if (newest === undefined) return;
        if (overlap >= 0) {
          const changed = response.bars.slice(overlap);
          latestRef.current = newest;
          setLatest(newest);
          setPatch({ sequence: ++sequenceRef.current, bars: changed });
          setStatus("ready");
        } else if (newest.openTime > current.openTime) {
          void loadFullAfterCurrent();
        }
      } catch (error: unknown) {
        if (!active || controller.signal.aborted) return;
        onError(error);
        setStatus(latestRef.current === null ? "error" : "delayed");
      } finally {
        if (request === controller) request = null;
        busy = false;
      }
    };
    const loadFullAfterCurrent = () => {
      window.setTimeout(() => {
        if (active) void load(INITIAL_HISTORY_LIMIT);
      }, 0);
    };
    void load(INITIAL_HISTORY_LIMIT);
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void load(REFRESH_HISTORY_LIMIT);
    }, 10_000);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void load(REFRESH_HISTORY_LIMIT);
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      active = false;
      window.clearInterval(timer);
      request?.abort();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [symbol, interval, retry, onError]);

  return (
    <div className="min-w-0">
      {status === "loading" && (
        <p className="mb-2 text-caption text-muted-foreground">Loading historical candles…</p>
      )}
      {status === "empty" && (
        <p className="mb-2 text-caption text-muted-foreground">
          No historical bars available for this symbol/timeframe.
        </p>
      )}
      {(status === "error" || status === "delayed") && (
        <div
          className="mb-2 flex flex-wrap items-center gap-2 text-caption text-danger"
          role="status"
        >
          <span>
            {status === "delayed"
              ? "History delayed / refresh failed"
              : "Historical candles unavailable"}
          </span>
          <Button type="button" size="sm" variant="outline" onClick={retryLoad}>
            <RefreshCwIcon aria-hidden="true" data-icon="inline-start" /> Retry history
          </Button>
        </div>
      )}
      {fullBars.length > 0 && (
        <MarketChart digits={digits} tickSize={tickSize} bars={fullBars} patch={patch} />
      )}
      {fullBars.length > 0 && (
        <p className="mt-1 text-right text-caption text-muted-foreground">
          Charts by{" "}
          <a
            className="underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
            href="https://www.tradingview.com/"
            target="_blank"
            rel="noopener noreferrer"
          >
            TradingView
          </a>
        </p>
      )}
      <div className="sr-only" aria-label="Latest historical candle">
        {latest === null
          ? `${symbol} ${interval}: no historical candle available.`
          : `${symbol} ${interval}. Candle opened ${latest.openTime}. Open ${latest.open}, high ${latest.high}, low ${latest.low}, close ${latest.close}. ${latest.isOpen ? "Forming" : "Closed"}.`}
      </div>
    </div>
  );
}
