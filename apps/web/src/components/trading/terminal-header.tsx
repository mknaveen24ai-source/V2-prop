import { RadioTowerIcon } from "lucide-react";
import { Badge } from "@propfirm/ui/components/badge";
import type { TradingConnectionState } from "../../lib/trading-realtime";

const CONNECTION_LABELS: Readonly<Record<TradingConnectionState, string>> = Object.freeze({
  offline: "Offline",
  connecting: "Connecting",
  authenticating: "Authenticating",
  live: "Live",
  reconnecting: "Reconnecting",
  "session-expired": "Session expired",
});

function connectionVariant(
  state: TradingConnectionState,
): "success" | "warning" | "danger" | "outline" {
  if (state === "live") return "success";
  if (state === "connecting" || state === "authenticating" || state === "reconnecting") {
    return "warning";
  }
  if (state === "session-expired") return "danger";
  return "outline";
}

export function TerminalHeader({ state }: { readonly state: TradingConnectionState }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <p className="text-caption font-semibold text-muted-foreground">Trading terminal</p>
        <h1 className="text-heading">Authoritative market workspace</h1>
        <p className="mt-1 max-w-3xl text-sm leading-6 text-foreground-secondary text-pretty">
          Live Engine quotes, account risk, and explicit order commands in one focused workspace.
        </p>
      </div>
      <Badge
        variant={connectionVariant(state)}
        className="min-h-8 gap-2 self-start px-3 sm:self-auto"
        role="status"
        aria-live="polite"
      >
        <RadioTowerIcon aria-hidden="true" />
        Realtime: {CONNECTION_LABELS[state]}
      </Badge>
    </div>
  );
}
