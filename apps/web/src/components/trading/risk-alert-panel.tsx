import { ShieldAlertIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { useTradingRiskBreach } from "../../hooks/use-trading-realtime";
import { formatDateTime } from "../../lib/date-display";
import type { TradingRealtimeStore } from "../../lib/trading-realtime";

export function RiskAlertPanel({
  publicAccountId,
  store,
}: {
  readonly publicAccountId: string;
  readonly store: TradingRealtimeStore;
}) {
  const breach = useTradingRiskBreach(store, publicAccountId);
  if (breach === undefined) return null;

  return (
    <Alert variant="destructive" aria-live="assertive">
      <ShieldAlertIcon aria-hidden="true" />
      <AlertTitle>Trading risk breach is processing</AlertTitle>
      <AlertDescription>
        <span className="block">Detected {formatDateTime(breach.detectedAt)}.</span>
        <span className="mt-1 block overflow-wrap-anywhere">
          Rule IDs:{" "}
          {breach.triggeredRuleIds.length === 0
            ? "Not provided"
            : breach.triggeredRuleIds.join(", ")}
        </span>
        <span className="mt-1 block overflow-wrap-anywhere">
          Risk breach ID: <bdi>{breach.riskBreachId}</bdi>
        </span>
      </AlertDescription>
    </Alert>
  );
}
