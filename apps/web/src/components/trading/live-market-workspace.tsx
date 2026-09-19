import { Clock3Icon, RadioTowerIcon } from "lucide-react";
import type { TraderSymbolCatalogEntry } from "@propfirm/contracts/trading";
import { Badge } from "@propfirm/ui/components/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import { useTradingQuote } from "../../hooks/use-trading-realtime";
import { formatDecimalForDisplay } from "../../lib/decimal-display";
import { formatDateTime } from "../../lib/date-display";
import type { TradingConnectionState, TradingRealtimeStore } from "../../lib/trading-realtime";

function QuoteValue({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string | undefined;
}) {
  return (
    <div className="min-w-0 rounded-md bg-background-secondary p-4">
      <dt className="text-caption font-semibold text-muted-foreground">{label}</dt>
      <dd className="numeric mt-2 whitespace-nowrap text-lg font-semibold tracking-[-0.025em] sm:text-2xl lg:text-lg xl:text-2xl">
        {value === undefined ? "—" : formatDecimalForDisplay(value, 0)}
      </dd>
    </div>
  );
}

export function LiveMarketWorkspace({
  entry,
  store,
  connection,
}: {
  readonly entry: TraderSymbolCatalogEntry;
  readonly store: TradingRealtimeStore;
  readonly connection: TradingConnectionState;
}) {
  const quote = useTradingQuote(store, entry.symbol);
  return (
    <Card className="min-h-0 gap-4 py-4">
      <CardHeader className="terminal-instrument-rail gap-1 px-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <CardTitle asChild>
              <h2 className="numeric text-xl">{entry.symbol}</h2>
            </CardTitle>
            <p className="mt-1 text-caption text-muted-foreground">{entry.assetClass}</p>
          </div>
          <Badge variant={connection === "live" ? "success" : "outline"}>
            <RadioTowerIcon aria-hidden="true" />
            {connection === "live" ? "Live quote" : "Quote unavailable"}
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 px-4">
        <dl className="grid grid-cols-2 gap-2">
          <QuoteValue label="Bid" value={quote?.bid} />
          <QuoteValue label="Ask" value={quote?.ask} />
        </dl>
        <div className="grid gap-3 border-t border-border pt-4 text-caption sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
          <div className="flex min-w-0 gap-2">
            <Clock3Icon aria-hidden="true" className="mt-0.5 shrink-0 text-muted-foreground" />
            <div className="min-w-0">
              <p className="font-medium text-muted-foreground">Provider timestamp</p>
              <p className="mt-1 overflow-wrap-anywhere text-foreground">
                {quote?.providerTimestamp === null || quote === undefined
                  ? "Unavailable"
                  : formatDateTime(quote.providerTimestamp)}
              </p>
            </div>
          </div>
          <div className="flex min-w-0 gap-2">
            <Clock3Icon aria-hidden="true" className="mt-0.5 shrink-0 text-muted-foreground" />
            <div className="min-w-0">
              <p className="font-medium text-muted-foreground">Engine timestamp</p>
              <p className="mt-1 overflow-wrap-anywhere text-foreground">
                {quote === undefined ? "Unavailable" : formatDateTime(quote.engineTimestamp)}
              </p>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background-secondary px-3 py-2 text-caption">
          <span className="text-muted-foreground">Quote sequence</span>
          <bdi className="numeric max-w-full overflow-wrap-anywhere font-semibold">
            {quote?.sequence ?? "Unavailable"}
          </bdi>
        </div>
      </CardContent>
    </Card>
  );
}
