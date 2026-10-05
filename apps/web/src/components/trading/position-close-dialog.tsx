import * as React from "react";
import type { TraderPosition } from "@propfirm/contracts/trading";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@propfirm/ui/components/alert-dialog";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { Field, FieldError, FieldLabel } from "@propfirm/ui/components/field";
import { Input } from "@propfirm/ui/components/input";
import { ApiClientError } from "../../lib/api-client";
import { validatePositionCloseVolume } from "../../lib/trading-api";

interface CloseCommand {
  readonly positionId: string;
  readonly volume: string;
  readonly idempotencyKey: string;
  readonly full: boolean;
}

export function PositionCloseDialog({
  accountId,
  position,
  currentPosition,
  open,
  onOpenChange,
  onClose,
  returnFocus,
}: {
  readonly accountId: string;
  readonly position: TraderPosition | null;
  readonly currentPosition: TraderPosition | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onClose: (
    accountId: string,
    positionId: string,
    volume: string,
    idempotencyKey: string,
  ) => Promise<void>;
  readonly returnFocus: () => void;
}) {
  const [mode, setMode] = React.useState<"full" | "partial">("full");
  const [partialVolume, setPartialVolume] = React.useState("");
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [retry, setRetry] = React.useState<CloseCommand | null>(null);
  const submitting = React.useRef(false);
  // Preserve uncertain commands even when the trader dismisses or selects another position.
  const commands = React.useRef(new Map<string, CloseCommand>());
  const selection = position === null ? "" : `${position.id}:${position.version}`;
  React.useEffect(() => {
    const retained = commands.current.get(position?.id ?? "") ?? null;
    setMode(retained?.full === false ? "partial" : "full");
    setPartialVolume(retained?.volume ?? "");
    setError(null);
    setRetry(retained);
  }, [selection, open, position?.id]);

  if (position === null) return null;
  const volume = mode === "full" ? position.openVolume : partialVolume;
  const validation = validatePositionCloseVolume(volume, position.openVolume);
  const stale =
    currentPosition === undefined ||
    currentPosition.status !== "OPEN" ||
    currentPosition.version !== position.version ||
    currentPosition.openVolume !== position.openVolume;
  const remaining =
    validation === null
      ? (() => {
          const units = (value: string) =>
            BigInt(value.replace(".", "").padEnd(value.split(".")[0]!.length + 8, "0"));
          const result = units(position.openVolume) - units(volume);
          return `${result / 100000000n}.${(result % 100000000n).toString().padStart(8, "0")}`;
        })()
      : null;
  const full = retry?.full ?? remaining === "0.00000000";

  async function confirm(event: React.MouseEvent<HTMLButtonElement>): Promise<void> {
    event.preventDefault();
    if (submitting.current || position === null) return;
    if (retry === null && (validation !== null || stale)) return;
    submitting.current = true;
    setPending(true);
    setError(null);
    let command: CloseCommand | undefined;
    try {
      command = retry ??
        commands.current.get(position.id) ?? {
          positionId: position.id,
          volume,
          idempotencyKey: crypto.randomUUID(),
          full,
        };
      commands.current.set(position.id, command);
      await onClose(accountId, command.positionId, command.volume, command.idempotencyKey);
      commands.current.delete(position.id);
      setRetry(null);
      onOpenChange(false);
    } catch (failure: unknown) {
      const uncertain =
        failure instanceof ApiClientError &&
        (failure.status === 0 || failure.status >= 500 || failure.code === "INVALID_RESPONSE");
      if (uncertain && command !== undefined) {
        setRetry(command);
        setError(
          `${failure.message} The close outcome is uncertain. Retry the same close to safely check its result.`,
        );
      } else {
        commands.current.delete(position.id);
        setRetry(null);
        setError(
          failure instanceof ApiClientError
            ? failure.message
            : "The position was not closed. Try again.",
        );
      }
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!submitting.current) onOpenChange(next);
      }}
    >
      <AlertDialogContent
        onEscapeKeyDown={(event) => {
          if (submitting.current) event.preventDefault();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Close position</AlertDialogTitle>
          <AlertDialogDescription>
            {position.symbol} · {position.side}. Market execution price may change.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <fieldset disabled={pending || retry !== null} className="flex gap-4 text-sm">
          <legend className="sr-only">Close type</legend>
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="radio"
              name="close-type"
              checked={mode === "full"}
              onChange={() => setMode("full")}
            />
            Close Full Position
          </label>
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="radio"
              name="close-type"
              checked={mode === "partial"}
              onChange={() => setMode("partial")}
            />
            Partial Close
          </label>
        </fieldset>
        {mode === "partial" ? (
          <Field data-invalid={validation !== null}>
            <FieldLabel htmlFor="position-close-volume">Close volume</FieldLabel>
            <Input
              id="position-close-volume"
              inputMode="decimal"
              autoComplete="off"
              value={partialVolume}
              disabled={pending || retry !== null}
              onChange={(event) => setPartialVolume(event.currentTarget.value)}
              aria-invalid={validation !== null}
              aria-describedby="position-close-volume-error"
            />
            <FieldError id="position-close-volume-error">{validation}</FieldError>
          </Field>
        ) : null}
        <div className="numeric space-y-1 text-sm" aria-live="polite">
          <p>Open volume: {position.openVolume}</p>
          <p>Requested close volume: {(retry?.volume ?? volume) || "—"}</p>
          <p>Action: {full ? "Full close" : "Partial close"}</p>
          {remaining === null || retry !== null ? null : (
            <p>Remaining volume preview: {remaining}</p>
          )}
        </div>
        {stale && retry === null ? (
          <p role="status" className="text-sm text-muted-foreground">
            Position state changed or is refreshing. Cancel and reopen Close from the latest
            position.
          </p>
        ) : null}
        {error === null ? null : (
          <Alert variant="destructive">
            <AlertTitle>Position close needs attention</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {retry !== null && error === null ? (
          <p role="status" className="text-sm text-muted-foreground">
            The previous close outcome is uncertain. Retry the original close before submitting
            another close for this position.
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={pending || (retry === null && (validation !== null || stale))}
            onClick={(event) => void confirm(event)}
          >
            {pending
              ? "Closing…"
              : retry !== null
                ? "Retry same close"
                : full
                  ? "Confirm full close"
                  : "Confirm partial close"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
