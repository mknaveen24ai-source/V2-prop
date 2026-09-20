import type { ReactNode } from "react";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import { Skeleton } from "@propfirm/ui/components/skeleton";

export function Notice({
  title,
  children,
  variant = "default",
}: {
  title: string;
  children?: ReactNode;
  variant?: "default" | "destructive" | "success";
}) {
  return (
    <Alert variant={variant} role={variant === "destructive" ? "alert" : "status"}>
      <AlertTitle>{title}</AlertTitle>
      {children && <AlertDescription>{children}</AlertDescription>}
    </Alert>
  );
}
export function ResourcePanel({
  loading,
  error,
  onRetry,
  children,
}: {
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  children: ReactNode;
}) {
  if (loading)
    return (
      <div role="status" aria-label="Loading support data" className="space-y-3">
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-28 w-full" />
      </div>
    );
  if (error)
    return (
      <div className="space-y-3">
        <Notice title="Could not load data" variant="destructive">
          {error}
        </Notice>
        <Button variant="outline" onClick={onRetry}>
          Retry
        </Button>
      </div>
    );
  return <>{children}</>;
}
export function DateValue({ value }: { value: string | null }) {
  if (!value) return <span className="text-muted-foreground">Not available</span>;
  const parsed = new Date(value);
  return (
    <time dateTime={value}>{Number.isNaN(parsed.valueOf()) ? value : parsed.toLocaleString()}</time>
  );
}
export function StatusBadge({ value }: { value: string }) {
  const variant =
    value === "URGENT" || value === "ESCALATED"
      ? "danger"
      : value === "RESOLVED"
        ? "success"
        : value.startsWith("WAITING")
          ? "warning"
          : "outline";
  return <Badge variant={variant}>{value.replaceAll("_", " ")}</Badge>;
}
export function PageTitle({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
        {description && <p className="mt-1 text-sm text-foreground-secondary">{description}</p>}
      </div>
      {actions}
    </div>
  );
}
