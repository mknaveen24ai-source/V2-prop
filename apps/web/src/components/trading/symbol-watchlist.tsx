import * as React from "react";
import type { CanonicalTradingSymbol, TraderSymbolCatalogEntry } from "@propfirm/contracts/trading";
import { Badge } from "@propfirm/ui/components/badge";
import { cn } from "@propfirm/ui/lib/utils";
import { useTradingQuote, useTradingQuoteFreshness } from "../../hooks/use-trading-realtime";
import { formatPriceForDisplay } from "../../lib/decimal-display";
import type { TradingRealtimeStore } from "../../lib/trading-realtime";

type WatchlistFilter = "ALL" | TraderSymbolCatalogEntry["assetClass"];

const FILTERS: readonly Readonly<{ value: WatchlistFilter; label: string }>[] = Object.freeze([
  { value: "ALL", label: "All" },
  { value: "FOREX", label: "Forex" },
  { value: "METAL", label: "Metals" },
  { value: "INDEX", label: "Indices" },
]);

const SymbolRow = React.memo(function SymbolRow({
  entry,
  selected,
  store,
  onSelect,
}: {
  readonly entry: TraderSymbolCatalogEntry;
  readonly selected: boolean;
  readonly store: TradingRealtimeStore;
  readonly onSelect: (symbol: CanonicalTradingSymbol) => void;
}) {
  const quote = useTradingQuote(store, entry.symbol);
  const fresh = useTradingQuoteFreshness(store, entry);
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={() => onSelect(entry.symbol)}
      className={cn(
        "grid min-h-16 w-full grid-cols-2 gap-x-3 gap-y-1 border-l-2 px-3 py-2 text-left outline-none transition-[color,background-color,border-color] duration-150 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        selected
          ? "border-l-brand bg-accent text-foreground"
          : "border-l-transparent text-foreground-secondary hover:bg-background-secondary hover:text-foreground",
      )}
    >
      <span className="col-span-2 flex min-w-0 items-center justify-between gap-2">
        <span className="truncate text-sm font-semibold text-foreground">{entry.symbol}</span>
        <span className="text-caption text-muted-foreground">{entry.assetClass}</span>
        {!fresh && (
          <span className="text-caption text-muted-foreground">
            {quote === undefined ? "Unavailable" : "Stale"}
          </span>
        )}
      </span>
      <span className="numeric min-w-0 text-left text-caption">
        <span className="block text-muted-foreground">Bid</span>
        <span className="block overflow-wrap-anywhere font-semibold text-foreground">
          {quote === undefined ? "—" : formatPriceForDisplay(quote.bid, entry.digits)}
        </span>
      </span>
      <span className="numeric min-w-0 text-right text-caption">
        <span className="block text-muted-foreground">Ask</span>
        <span className="block overflow-wrap-anywhere font-semibold text-foreground">
          {quote === undefined ? "—" : formatPriceForDisplay(quote.ask, entry.digits)}
        </span>
      </span>
    </button>
  );
});

export function SymbolWatchlist({
  symbols,
  selectedSymbol,
  onSelect,
  store,
}: {
  readonly symbols: readonly TraderSymbolCatalogEntry[];
  readonly selectedSymbol: CanonicalTradingSymbol;
  readonly onSelect: (symbol: CanonicalTradingSymbol) => void;
  readonly store: TradingRealtimeStore;
}) {
  const [filter, setFilter] = React.useState<WatchlistFilter>("ALL");
  const visibleSymbols =
    filter === "ALL" ? symbols : symbols.filter((entry) => entry.assetClass === filter);

  return (
    <section
      className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-border bg-card shadow-card"
      aria-labelledby="watchlist-title"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-3">
        <div>
          <h2 id="watchlist-title" className="text-sm font-semibold">
            Symbols
          </h2>
          <p className="text-caption text-muted-foreground">Enabled launch catalog</p>
        </div>
        <Badge variant="outline">{symbols.length}</Badge>
      </div>
      <div
        className="flex gap-1 overflow-x-auto border-b border-border p-1.5"
        aria-label="Symbol asset class"
      >
        {FILTERS.map((item) => (
          <button
            key={item.value}
            type="button"
            aria-pressed={filter === item.value}
            onClick={() => setFilter(item.value)}
            className={cn(
              "min-h-11 shrink-0 rounded-md px-2.5 text-caption font-semibold outline-none transition-[color,background-color] duration-150 focus-visible:ring-2 focus-visible:ring-ring",
              filter === item.value
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="max-h-[32rem] min-h-0 overflow-y-auto">
        {visibleSymbols.map((entry) => (
          <SymbolRow
            key={entry.symbol}
            entry={entry}
            selected={entry.symbol === selectedSymbol}
            store={store}
            onSelect={onSelect}
          />
        ))}
      </div>
    </section>
  );
}
