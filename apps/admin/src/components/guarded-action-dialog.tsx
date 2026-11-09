import { useEffect, useState, type ReactNode, type RefObject } from "react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@propfirm/ui/components/alert-dialog";
import { Button } from "@propfirm/ui/components/button";
import { Input } from "@propfirm/ui/components/input";
import { Textarea } from "@propfirm/ui/components/textarea";
import { errorMessage } from "../hooks/use-resource";

export interface GuardedActionInput {
  readonly reason: string;
  readonly password: string;
  readonly totpCode: string;
}

/**
 * Reason plus fresh password and authenticator code for a scoped-reauthentication action. The
 * secrets are held only while the dialog is open and are cleared on every attempt and on close:
 * a reauth proof is single use, so a retry always collects them again.
 */
export function GuardedActionDialog({
  open,
  onOpenChange,
  title,
  description,
  actionLabel,
  onConfirm,
  returnFocusRef,
  minReasonLength = 3,
  maxReasonLength = 1000,
  destructive = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  actionLabel: string;
  onConfirm: (input: GuardedActionInput) => Promise<boolean>;
  returnFocusRef?: RefObject<HTMLElement | null>;
  minReasonLength?: number;
  maxReasonLength?: number;
  destructive?: boolean;
}) {
  const [reason, setReason] = useState("");
  const [password, setPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!open) {
      setReason("");
      setPassword("");
      setTotpCode("");
      setError(null);
    }
  }, [open]);
  async function submit() {
    const value = reason.trim();
    if (value.length < minReasonLength || value.length > maxReasonLength) {
      setError(`Enter a reason between ${minReasonLength} and ${maxReasonLength} characters.`);
      return;
    }
    if (password.length === 0 || !/^\d{6}$/.test(totpCode)) {
      setError("Enter your current password and the six-digit authenticator code.");
      return;
    }
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      if (await onConfirm({ reason: value, password, totpCode })) onOpenChange(false);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPassword("");
      setTotpCode("");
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
        <div className="space-y-3">
          <label className="block space-y-1 text-sm font-medium">
            Reason
            <Textarea
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={maxReasonLength}
              disabled={pending}
              required
            />
          </label>
          <label className="block space-y-1 text-sm font-medium">
            Admin password
            <Input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={pending}
              required
            />
          </label>
          <label className="block space-y-1 text-sm font-medium">
            Authenticator code
            <Input
              inputMode="numeric"
              maxLength={6}
              value={totpCode}
              onChange={(event) => setTotpCode(event.target.value)}
              disabled={pending}
              required
            />
          </label>
          {error && (
            <p role="alert" className="text-sm text-danger">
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
            disabled={pending}
          >
            {pending ? "Working…" : actionLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
