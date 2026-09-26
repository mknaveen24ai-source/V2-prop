import type { ReactNode } from "react";
import { Badge } from "@propfirm/ui/components/badge";
import { formatCurrencyForDisplay, formatPercentDecimal } from "../lib/decimal-display";

export function CompetitionStatus({ value }: { readonly value: string }) {
  const variant =
    value === "ACTIVE" || value === "COMPLETED" || value === "FULFILLED"
      ? "success"
      : value === "CANCELLED" || value === "DISQUALIFIED" || value === "FAILED"
        ? "danger"
        : value === "FINALIZING" || value === "KYC_REQUIRED"
          ? "warning"
          : "outline";
  return <Badge variant={variant}>{value.replaceAll("_", " ")}</Badge>;
}

const DATE = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

export function competitionDate(value: string | null): string {
  if (value === null) return "Not scheduled";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "Unavailable" : `${DATE.format(parsed)} UTC`;
}

export function durationLabel(seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  return `${Math.max(1, hours)}h`;
}

export function rewardDescription(type: string, config: Readonly<Record<string, unknown>>): string {
  if (type === "CASH" && config["currency"] === "USD" && typeof config["amount"] === "string") {
    return formatCurrencyForDisplay(config["amount"], "USD");
  }
  if (type === "FREE_CHALLENGE") return "Free challenge";
  if (type === "CERTIFICATE" && typeof config["title"] === "string") return config["title"];
  if (type === "BADGE" && typeof config["key"] === "string") return config["key"];
  return type.replaceAll("_", " ");
}

export function CompetitionFact({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="min-w-0 rounded-md border border-border bg-background-secondary p-4">
      <dt className="text-caption font-semibold text-muted-foreground">{label}</dt>
      <dd className="mt-1 overflow-wrap-anywhere text-sm font-semibold text-foreground">
        {children}
      </dd>
    </div>
  );
}

export function Percent({ value }: { readonly value: string }) {
  return <span className="font-mono tabular-nums">{formatPercentDecimal(value)}</span>;
}

export function Money({ value }: { readonly value: string }) {
  return <span className="font-mono tabular-nums">{formatCurrencyForDisplay(value, "USD")}</span>;
}
