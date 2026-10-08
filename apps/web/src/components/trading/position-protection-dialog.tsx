import * as React from "react";
import type { TraderPosition, TraderSymbolCatalogEntry } from "@propfirm/contracts/trading";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@propfirm/ui/components/dialog";
import { Button } from "@propfirm/ui/components/button";
import { Input } from "@propfirm/ui/components/input";
import { Field, FieldLabel } from "@propfirm/ui/components/field";
import { Alert, AlertDescription } from "@propfirm/ui/components/alert";
import { ApiClientError } from "../../lib/api-client";
type Levels = { stopLoss?: string | null; takeProfit?: string | null };
type Command = { levels: Levels; key: string };
export function PositionProtectionDialog({
  accountId,
  position,
  symbol,
  open,
  onOpenChange,
  onModify,
  returnFocus,
}: {
  accountId: string;
  position: TraderPosition | null;
  symbol: TraderSymbolCatalogEntry | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onModify: (accountId: string, positionId: string, levels: Levels, key: string) => Promise<void>;
  returnFocus: () => void;
}) {
  const [stopLoss, setStopLoss] = React.useState("");
  const [takeProfit, setTakeProfit] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const [retry, setRetry] = React.useState<Command | null>(null);
  const submitting = React.useRef(false);
  const commands = React.useRef(new Map<string, Command>());
  React.useEffect(() => {
    setStopLoss(position?.stopLoss ?? "");
    setTakeProfit(position?.takeProfit ?? "");
    setError(null);
    setRetry(commands.current.get(position?.id ?? "") ?? null);
  }, [open, position]);
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (!position || submitting.current) return;
    const levels: Levels = {
      ...(stopLoss !== (position.stopLoss ?? "") ? { stopLoss: stopLoss.trim() || null } : {}),
      ...(takeProfit !== (position.takeProfit ?? "")
        ? { takeProfit: takeProfit.trim() || null }
        : {}),
    };
    if (!retry && Object.keys(levels).length === 0) {
      setError("Change or clear a protection level.");
      return;
    }
    if (
      !retry &&
      Object.values(levels).some(
        (value) =>
          value !== null &&
          (!/^(?:0|[1-9]\d{0,15})(?:\.\d{1,8})?$/.test(value) || !/[1-9]/.test(value)),
      )
    ) {
      setError("Enter positive decimal prices, or clear a field to remove protection.");
      return;
    }
    submitting.current = true;
    setPending(true);
    setError(null);
    const command = retry ?? { levels, key: crypto.randomUUID() };
    commands.current.set(position.id, command);
    try {
      await onModify(accountId, position.id, command.levels, command.key);
      commands.current.delete(position.id);
      setRetry(null);
      onOpenChange(false);
    } catch (failure: unknown) {
      const uncertain =
        failure instanceof ApiClientError &&
        (failure.status === 0 || failure.status >= 500 || failure.code === "INVALID_RESPONSE");
      if (uncertain) setRetry(command);
      else {
        commands.current.delete(position.id);
        setRetry(null);
      }
      setError(
        `${failure instanceof Error ? failure.message : "Protection was not updated."}${uncertain ? " Retry the same command to check its result." : ""}`,
      );
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!submitting.current) onOpenChange(next);
      }}
    >
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
        onEscapeKeyDown={(event) => {
          if (submitting.current) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (submitting.current) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>Edit protection</DialogTitle>
          <DialogDescription>
            {position?.symbol} · {position?.side}. Prices are checked against the current executable
            mark. Clear a field to remove its level.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={(event) => void save(event)} className="space-y-4">
          <Field>
            <FieldLabel htmlFor="protection-stop">Stop loss</FieldLabel>
            <Input
              id="protection-stop"
              type="number"
              inputMode="decimal"
              step={symbol?.tickSize ?? "any"}
              value={stopLoss}
              onChange={(event) => setStopLoss(event.target.value)}
              disabled={pending || retry !== null}
              placeholder="No stop loss"
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="protection-target">Take profit</FieldLabel>
            <Input
              id="protection-target"
              type="number"
              inputMode="decimal"
              step={symbol?.tickSize ?? "any"}
              value={takeProfit}
              onChange={(event) => setTakeProfit(event.target.value)}
              disabled={pending || retry !== null}
              placeholder="No take profit"
            />
          </Field>
          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <Button
              variant="outline"
              type="button"
              disabled={pending}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={pending || !position}>
              {pending ? "Saving…" : retry ? "Retry protection update" : "Save protection"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
