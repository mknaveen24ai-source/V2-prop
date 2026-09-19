import type { TraderAccountRiskSnapshot } from "@propfirm/contracts/trading";
import { Badge } from "@propfirm/ui/components/badge";
import { Skeleton } from "@propfirm/ui/components/skeleton";
import { formatCurrencyForDisplay } from "../../lib/decimal-display";
import { formatDateTime } from "../../lib/date-display";
import type { RouteResource } from "../../routes/day42-route-utils";
import { useTradingAccount, useTradingAccountStatus } from "../../hooks/use-trading-realtime";
import type { TradingRealtimeStore } from "../../lib/trading-realtime";

function statusVariant(
  status: TraderAccountRiskSnapshot["status"],
): "success" | "warning" | "danger" {
  if (status === "ACTIVE") return "success";
  if (status === "LOCKED") return "danger";
  return "warning";
}

function Metric({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="min-w-0 px-3 py-2.5">
      <dt className="text-caption font-medium text-muted-foreground">{label}</dt>
      <dd className="numeric mt-1 overflow-wrap-anywhere text-sm font-semibold text-foreground">
        {value}
      </dd>
    </div>
  );
}

export function AccountStrip({
  publicAccountId,
  resource,
  store,
}: {
  readonly publicAccountId: string;
  readonly resource: RouteResource<TraderAccountRiskSnapshot>;
  readonly store: TradingRealtimeStore;
}) {
  const realtime = useTradingAccount(store, publicAccountId);
  const realtimeStatus = useTradingAccountStatus(store, publicAccountId);

  if (resource.status === "loading") {
    return (
      <div
        aria-label="Loading trading account snapshot"
        aria-busy="true"
        className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-4 xl:grid-cols-8"
      >
        {Array.from({ length: 8 }, (_, index) => (
          <div key={index} className="bg-card px-3 py-3">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="mt-2 h-4 w-24" />
          </div>
        ))}
      </div>
    );
  }

  if (resource.status === "error") {
    return (
      <div
        className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-foreground-secondary"
        role="status"
      >
        Account snapshot unavailable. No account values were substituted.
      </div>
    );
  }

  const snapshot = resource.data;
  const status = realtimeStatus ?? realtime?.status ?? snapshot.status;
  const balance = realtime?.balance ?? snapshot.balance;
  const riskAvailability = realtime?.riskAvailability ?? snapshot.riskAvailability;
  const riskAsOf = realtime === undefined ? snapshot.riskAsOf : realtime.riskAsOf;
  const equity = realtime === undefined ? snapshot.equity : realtime.equity;
  const floatingPnl = realtime === undefined ? snapshot.floatingPnl : realtime.floatingPnl;
  const usedMargin = realtime === undefined ? snapshot.usedMargin : realtime.usedMargin;
  const freeMargin = realtime === undefined ? snapshot.freeMargin : realtime.freeMargin;
  const currency = snapshot.currency;

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card shadow-card">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <bdi className="max-w-full overflow-wrap-anywhere text-caption font-semibold">
            {publicAccountId}
          </bdi>
          <Badge variant={statusVariant(status)}>{status}</Badge>
        </div>
        <span className="text-caption text-muted-foreground">
          {riskAvailability === "AVAILABLE"
            ? riskAsOf === null
              ? "Risk time unavailable"
              : `Risk as of ${formatDateTime(riskAsOf)}`
            : "Waiting for risk snapshot"}
        </span>
      </div>
      <dl className="grid grid-cols-2 divide-x divide-y divide-border sm:grid-cols-4 xl:grid-cols-8 xl:divide-y-0">
        <Metric label="Balance" value={formatCurrencyForDisplay(balance, currency)} />
        <Metric
          label="Equity"
          value={equity === null ? "—" : formatCurrencyForDisplay(equity, currency)}
        />
        <Metric
          label="Floating P&L"
          value={floatingPnl === null ? "—" : formatCurrencyForDisplay(floatingPnl, currency)}
        />
        <Metric
          label="Used margin"
          value={usedMargin === null ? "—" : formatCurrencyForDisplay(usedMargin, currency)}
        />
        <Metric
          label="Free margin"
          value={freeMargin === null ? "—" : formatCurrencyForDisplay(freeMargin, currency)}
        />
        <Metric
          label="Realized P&L"
          value={formatCurrencyForDisplay(snapshot.realizedPnl, currency)}
        />
        <Metric
          label="Account size"
          value={formatCurrencyForDisplay(snapshot.accountSize, currency)}
        />
        <Metric
          label="Risk"
          value={riskAvailability === "AVAILABLE" ? "Available" : "Unavailable"}
        />
      </dl>
    </div>
  );
}
