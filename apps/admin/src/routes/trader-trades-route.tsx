import { useMemo } from "react";
import { Link, useParams } from "react-router-dom";
import { TradeHistoryView } from "../components/trade-history-view";

/** Trader-wide trade history, scoped by trader and filterable by plan, phase, attempt and account. */
export function TraderTradesRoute() {
  const { traderId = "" } = useParams();
  const scope = useMemo(() => ({ kind: "TRADER" as const, id: traderId }), [traderId]);
  return (
    <>
      <div className="space-y-3">
        <Link
          to={`/traders/${traderId}`}
          className="text-sm text-foreground-secondary underline-offset-4 hover:underline"
        >
          ← Trader record
        </Link>
        <p className="text-sm font-medium text-foreground-secondary">Trading history</p>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Trader trades</h1>
        <p className="admin-break font-mono text-xs text-muted-foreground">Trader {traderId}</p>
      </div>
      <TradeHistoryView scope={scope} traderId={traderId} />
    </>
  );
}
