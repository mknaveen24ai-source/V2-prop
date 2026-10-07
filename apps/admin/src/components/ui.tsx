import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@propfirm/ui/components/alert-dialog";
import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import { Input } from "@propfirm/ui/components/input";
import { Skeleton } from "@propfirm/ui/components/skeleton";
import { Textarea } from "@propfirm/ui/components/textarea";
import { errorMessage } from "../hooks/use-resource";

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
    <Alert variant={variant}>
      <AlertTitle>{title}</AlertTitle>
      {children ? <AlertDescription>{children}</AlertDescription> : null}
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
      <div role="status" aria-label="Loading data" className="space-y-3">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-24 w-full" />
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

export function Status({ value }: { value: string }) {
  const variant =
    value === "ACTIVE" || value === "CONFIRMED" || value === "APPROVED"
      ? "success"
      : value === "SUSPENDED" || value === "FAILED" || value === "REJECTED"
        ? "danger"
        : value === "MISMATCH_REVIEW"
          ? "warning"
          : "outline";
  return <Badge variant={variant}>{value.replaceAll("_", " ")}</Badge>;
}

export function DateValue({ value }: { value: string | null }) {
  if (value === null) return <span className="text-muted-foreground">Not available</span>;
  const parsed = new Date(value);
  return (
    <time dateTime={value} title={Number.isNaN(parsed.valueOf()) ? value : parsed.toLocaleString()}>
      {Number.isNaN(parsed.valueOf()) ? value : parsed.toLocaleString()}
    </time>
  );
}

export function FactGrid({ facts }: { facts: readonly { label: string; value: ReactNode }[] }) {
  return (
    <dl className="grid gap-px overflow-hidden rounded-lg border border-border bg-border sm:grid-cols-2 xl:grid-cols-3">
      {facts.map((fact) => (
        <div key={fact.label} className="min-w-0 bg-card p-4">
          <dt className="text-xs font-medium text-muted-foreground">{fact.label}</dt>
          <dd className="admin-break mt-1 text-sm font-medium text-foreground">
            {fact.value ?? "Not available"}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function ReasonDialog({
  open,
  onOpenChange,
  title,
  description,
  actionLabel,
  onConfirm,
  destructive = false,
  returnFocusRef,
  initialReason = "",
  minReasonLength = 1,
  maxReasonLength = 2000,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  actionLabel: string;
  onConfirm: (reason: string) => Promise<boolean>;
  destructive?: boolean;
  returnFocusRef?: RefObject<HTMLElement | null>;
  initialReason?: string;
  minReasonLength?: number;
  maxReasonLength?: number;
}) {
  const [reason, setReason] = useState(initialReason);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!open) {
      setReason(initialReason);
      setError(null);
    }
  }, [open, initialReason]);
  async function submit() {
    const value = reason.trim();
    if (value.length < minReasonLength || value.length > maxReasonLength) {
      setError(`Enter a reason between ${minReasonLength} and ${maxReasonLength} characters.`);
      return;
    }
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      if (await onConfirm(value)) onOpenChange(false);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  }
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <AlertDialogContent
        className="admin-short-dialog max-h-[calc(100dvh-2rem)] overflow-y-auto"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target = returnFocusRef?.current;
          if (target?.isConnected) target.focus();
          else document.querySelector<HTMLElement>("main button:not([disabled])")?.focus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-2">
          <label htmlFor="action-reason" className="text-sm font-medium">
            Reason <span aria-hidden="true">*</span>
          </label>
          <Textarea
            id="action-reason"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            maxLength={maxReasonLength}
            aria-invalid={error !== null}
            aria-describedby={error ? "action-reason-error" : undefined}
            disabled={pending}
            required
          />
          {error && (
            <p id="action-reason-error" role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <Button
            type="button"
            variant={destructive ? "destructive" : "default"}
            onClick={() => void submit()}
            disabled={pending || reason.trim().length === 0}
          >
            {pending ? "Working…" : actionLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  actionLabel,
  onConfirm,
  returnFocusRef,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  actionLabel: string;
  onConfirm: () => Promise<void>;
  returnFocusRef?: RefObject<HTMLElement | null>;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit() {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  }
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next);
      }}
    >
      <AlertDialogContent
        className="admin-short-dialog max-h-[calc(100dvh-2rem)] overflow-y-auto"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const target = returnFocusRef?.current;
          if (target?.isConnected) target.focus();
          else document.querySelector<HTMLElement>("main button:not([disabled])")?.focus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <Notice title="Action failed" variant="destructive">
            {error}
          </Notice>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <Button variant="destructive" disabled={pending} onClick={() => void submit()}>
            {pending ? "Working…" : actionLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function SearchInput({
  value,
  onChange,
  label,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder?: string;
}) {
  return (
    <div className="space-y-2">
      <label htmlFor="admin-search" className="text-sm font-medium">
        {label}
      </label>
      <Input
        id="admin-search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
      />
    </div>
  );
}
