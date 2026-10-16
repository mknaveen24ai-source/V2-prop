import * as React from "react";
import type {
  CanonicalTradingSymbol,
  PlaceTraderOrderRequest,
  TraderOrder,
  TraderOrderSide,
  TraderOrderType,
  TraderSymbolCatalogEntry,
  TraderTradingAccount,
} from "@propfirm/contracts/trading";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@propfirm/ui/components/field";
import { Input } from "@propfirm/ui/components/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@propfirm/ui/components/select";
import { Spinner } from "@propfirm/ui/components/spinner";
import { cn } from "@propfirm/ui/lib/utils";
import { useTradingAccount, useTradingAccountStatus } from "../../hooks/use-trading-realtime";
import { ApiClientError } from "../../lib/api-client";
import { isPositiveOrderDecimal } from "../../lib/trading-api";
import type { TradingConnectionState, TradingRealtimeStore } from "../../lib/trading-realtime";
import { TradingAccountSelector } from "./trading-account-selector";

interface RetryCommand {
  readonly payload: PlaceTraderOrderRequest;
  readonly idempotencyKey: string;
}

interface OrderTicketProps {
  readonly exposureAllowed?: boolean;
  readonly accounts: readonly TraderTradingAccount[];
  readonly selectedAccountId: string;
  readonly onSelectAccount: (publicAccountId: string) => void;
  readonly symbols: readonly TraderSymbolCatalogEntry[];
  readonly selectedSymbol: CanonicalTradingSymbol;
  readonly onSelectSymbol: (symbol: CanonicalTradingSymbol) => void;
  readonly connection: TradingConnectionState;
  readonly store: TradingRealtimeStore;
  readonly onPlace: (
    publicAccountId: string,
    input: PlaceTraderOrderRequest,
    idempotencyKey: string,
  ) => Promise<TraderOrder>;
}

type FieldErrors = Readonly<{
  volume?: string;
  price?: string;
  stopLoss?: string;
  takeProfit?: string;
}>;

function orderResultMessage(order: TraderOrder): string {
  if (order.status === "ACCEPTED") {
    return "Order accepted by Engine. Awaiting execution state.";
  }
  if (order.status === "FILLED") return "The Engine reports this order as filled.";
  return `The Engine returned order status ${order.status}.`;
}

function uncertainOutcome(error: unknown): boolean {
  return error instanceof ApiClientError && (error.status === 0 || error.status >= 500);
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiClientError && error.code === "NEWS_RESTRICTED") {
    return "New funded exposure is blocked during the global high-impact news blackout. No strike is recorded.";
  }
  if (error instanceof ApiClientError && error.code === "NEWS_CALENDAR_UNAVAILABLE")
    return "New funded exposure is blocked until verified calendar coverage is restored. You can still close positions or cancel orders.";
  if (error instanceof ApiClientError && error.code === "NEWS_LIQUIDATION_PENDING")
    return "New funded exposure is blocked while news closures and cancellations reconcile. You can still reduce exposure.";
  if (error instanceof ApiClientError) return error.message;
  return "The order command could not be submitted.";
}

export function OrderTicket({
  exposureAllowed = true,
  accounts,
  selectedAccountId,
  onSelectAccount,
  symbols,
  selectedSymbol,
  onSelectSymbol,
  connection,
  store,
  onPlace,
}: OrderTicketProps) {
  const selectedAccount = accounts.find((account) => account.publicAccountId === selectedAccountId);
  const selectedEntry = symbols.find((entry) => entry.symbol === selectedSymbol);
  const realtimeStatus = useTradingAccountStatus(store, selectedAccountId);
  const realtimeAccount = useTradingAccount(store, selectedAccountId);
  const [side, setSide] = React.useState<TraderOrderSide>("BUY");
  const [orderType, setOrderType] = React.useState<TraderOrderType>("MARKET");
  const [volume, setVolume] = React.useState("");
  const [requestedPrice, setRequestedPrice] = React.useState("");
  const [stopLoss, setStopLoss] = React.useState("");
  const [takeProfit, setTakeProfit] = React.useState("");
  const [errors, setErrors] = React.useState<FieldErrors>({});
  const [submitting, setSubmitting] = React.useState(false);
  const [result, setResult] = React.useState<TraderOrder | null>(null);
  const [submissionError, setSubmissionError] = React.useState<string | null>(null);
  const [pendingRetry, setPendingRetry] = React.useState<RetryCommand | null>(null);
  const pendingRetryRef = React.useRef<RetryCommand | null>(null);
  const commandContext = React.useRef(0);

  const supportedOrderTypes = React.useMemo(() => {
    if (selectedAccount === undefined || selectedEntry === undefined) return [];
    const symbolTypes = new Set(selectedEntry.orderTypes);
    return selectedAccount.capabilities.orderTypes.filter((type) => symbolTypes.has(type));
  }, [selectedAccount, selectedEntry]);

  React.useEffect(() => {
    if (supportedOrderTypes.length === 0) return;
    if (!supportedOrderTypes.includes(orderType)) setOrderType(supportedOrderTypes[0] ?? "MARKET");
  }, [orderType, supportedOrderTypes]);

  React.useEffect(() => {
    commandContext.current += 1;
    pendingRetryRef.current = null;
    setPendingRetry(null);
    setResult(null);
    setSubmissionError(null);
  }, [selectedAccountId, selectedSymbol]);

  function edit(update: () => void): void {
    commandContext.current += 1;
    pendingRetryRef.current = null;
    update();
    setPendingRetry(null);
    setResult(null);
    setSubmissionError(null);
  }

  function validate(): FieldErrors {
    const next: { volume?: string; price?: string; stopLoss?: string; takeProfit?: string } = {};
    if (!isPositiveOrderDecimal(volume)) {
      next.volume = "Enter a positive decimal with up to 16 integer and 8 fractional digits.";
    }
    if (orderType !== "MARKET" && !isPositiveOrderDecimal(requestedPrice)) {
      next.price = "Enter the required positive requested price.";
    }
    if (stopLoss !== "" && !isPositiveOrderDecimal(stopLoss)) {
      next.stopLoss = "Enter a positive stop-loss decimal or leave it blank.";
    }
    if (takeProfit !== "" && !isPositiveOrderDecimal(takeProfit)) {
      next.takeProfit = "Enter a positive take-profit decimal or leave it blank.";
    }
    return next;
  }

  function buildPayload(): PlaceTraderOrderRequest {
    return Object.freeze({
      orderType,
      side,
      symbol: selectedSymbol,
      requestedVolume: volume,
      ...(orderType === "MARKET" ? {} : { requestedPrice }),
      ...(stopLoss === "" ? {} : { stopLoss }),
      ...(takeProfit === "" ? {} : { takeProfit }),
    });
  }

  async function runCommand(command: RetryCommand): Promise<void> {
    const context = commandContext.current;
    setSubmitting(true);
    setSubmissionError(null);
    try {
      const order = await onPlace(selectedAccountId, command.payload, command.idempotencyKey);
      if (context !== commandContext.current) return;
      setResult(order);
      pendingRetryRef.current = null;
      setPendingRetry(null);
    } catch (error: unknown) {
      if (context !== commandContext.current) return;
      if (uncertainOutcome(error)) {
        pendingRetryRef.current = command;
        setPendingRetry(command);
        setSubmissionError(
          "The order outcome is uncertain. Use Retry same order to reuse its idempotency key, or edit a command field before placing a new order.",
        );
      } else {
        pendingRetryRef.current = null;
        setPendingRetry(null);
        setSubmissionError(errorMessage(error));
      }
    } finally {
      setSubmitting(false);
    }
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (!canTrade || !exposureAllowed) return;
    const nextErrors = validate();
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    if (pendingRetryRef.current !== null) {
      setSubmissionError(
        "The unchanged order has an uncertain outcome. Retry the same order or edit a command field before placing a new order.",
      );
      return;
    }
    const command = Object.freeze({
      payload: buildPayload(),
      idempotencyKey: crypto.randomUUID(),
    });
    void runCommand(command);
  }

  function preventInputEnter(event: React.KeyboardEvent<HTMLFormElement>): void {
    if (event.key !== "Enter") return;
    if (event.target instanceof HTMLButtonElement) return;
    event.preventDefault();
  }

  if (selectedAccount === undefined || selectedEntry === undefined) return null;
  const accountStatus = realtimeStatus ?? selectedAccount.status;
  const commandBlocked = accountStatus === "LOCKED" || accountStatus === "BREACH_PROCESSING";
  const canTrade =
    connection === "live" && !commandBlocked && realtimeAccount?.riskAvailability === "AVAILABLE";
  const disabled =
    !exposureAllowed ||
    submitting ||
    !canTrade ||
    pendingRetry !== null ||
    supportedOrderTypes.length === 0 ||
    !supportedOrderTypes.includes(orderType);

  return (
    <Card className="gap-4 py-4" aria-labelledby="order-ticket-title">
      <CardHeader className="px-4">
        <CardTitle asChild>
          <h2 id="order-ticket-title">Order ticket</h2>
        </CardTitle>
        <p className="text-caption text-muted-foreground">
          Submit one explicit command to the Engine.
        </p>
        <p className="text-caption text-muted-foreground">
          {selectedAccount?.purpose === "FUNDED"
            ? "High-impact Forex Factory news and speeches block all funded instruments from 3 minutes before to 3 minutes after the scheduled start. Open positions are automatically closed at genuine executable market prices; pending entries are cancelled. No new trades during the window. Entry restrictions continue while closure or reconciliation is incomplete. Execution at the exact onset time is not guaranteed."
            : selectedAccount?.purpose === "CHALLENGE"
              ? "Evaluation accounts may open, close and hold trades through high-impact news and speeches, with no news strikes."
              : "News policy follows the selected account rules."}
        </p>
        {!canTrade && !commandBlocked && (
          <p className="text-caption text-muted-foreground">
            Trading is unavailable until authoritative account risk is ready.
          </p>
        )}
      </CardHeader>
      <CardContent className="px-4">
        <form
          className="flex flex-col gap-4"
          onSubmit={handleSubmit}
          onKeyDown={preventInputEnter}
          noValidate
        >
          <FieldGroup className="gap-4">
            <Field>
              <FieldLabel>Account</FieldLabel>
              <TradingAccountSelector
                accounts={accounts}
                selectedAccountId={selectedAccountId}
                onSelect={(accountId) => {
                  if (accountId !== selectedAccountId) edit(() => onSelectAccount(accountId));
                }}
                compact
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="order-symbol">Symbol</FieldLabel>
              <Select
                value={selectedSymbol}
                onValueChange={(value) => {
                  if (value !== selectedSymbol) {
                    edit(() => onSelectSymbol(value as CanonicalTradingSymbol));
                  }
                }}
              >
                <SelectTrigger id="order-symbol">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {symbols.map((entry) => (
                      <SelectItem key={entry.symbol} value={entry.symbol}>
                        {entry.symbol} · {entry.assetClass}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <FieldSet className="gap-2">
              <FieldLegend variant="label">Side</FieldLegend>
              <div className="grid grid-cols-2 gap-2">
                {(["BUY", "SELL"] as const).map((value) => (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={side === value}
                    onClick={() => {
                      if (value !== side) edit(() => setSide(value));
                    }}
                    className={cn(
                      "min-h-11 rounded-md border px-3 text-sm font-semibold outline-none transition-[color,background-color,border-color] duration-150 focus-visible:ring-2 focus-visible:ring-ring",
                      side === value
                        ? "border-border-strong bg-accent text-foreground"
                        : "border-border bg-background-secondary text-foreground-secondary hover:border-border-strong hover:text-foreground",
                    )}
                  >
                    {value}
                  </button>
                ))}
              </div>
            </FieldSet>
            <Field>
              <FieldLabel htmlFor="order-type">Order type</FieldLabel>
              <Select
                value={orderType}
                onValueChange={(value) => {
                  if (value !== orderType) edit(() => setOrderType(value as TraderOrderType));
                }}
              >
                <SelectTrigger id="order-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {supportedOrderTypes.map((type) => (
                      <SelectItem key={type} value={type}>
                        {type}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            <Field data-invalid={errors.volume !== undefined}>
              <FieldLabel htmlFor="order-volume">Volume</FieldLabel>
              <Input
                id="order-volume"
                inputMode="decimal"
                autoComplete="off"
                value={volume}
                aria-invalid={errors.volume !== undefined}
                aria-describedby={errors.volume === undefined ? undefined : "order-volume-error"}
                onChange={(event) => edit(() => setVolume(event.currentTarget.value))}
              />
              <FieldError id="order-volume-error">{errors.volume}</FieldError>
            </Field>
            {orderType === "MARKET" ? null : (
              <Field data-invalid={errors.price !== undefined}>
                <FieldLabel htmlFor="order-price">Requested price</FieldLabel>
                <Input
                  id="order-price"
                  inputMode="decimal"
                  autoComplete="off"
                  value={requestedPrice}
                  aria-invalid={errors.price !== undefined}
                  aria-describedby={errors.price === undefined ? undefined : "order-price-error"}
                  onChange={(event) => edit(() => setRequestedPrice(event.currentTarget.value))}
                />
                <FieldError id="order-price-error">{errors.price}</FieldError>
              </Field>
            )}
            <div className="grid grid-cols-2 gap-3">
              <Field data-invalid={errors.stopLoss !== undefined}>
                <FieldLabel htmlFor="order-stop-loss">Stop loss</FieldLabel>
                <Input
                  id="order-stop-loss"
                  inputMode="decimal"
                  autoComplete="off"
                  value={stopLoss}
                  aria-invalid={errors.stopLoss !== undefined}
                  aria-describedby={
                    errors.stopLoss === undefined ? undefined : "order-stop-loss-error"
                  }
                  onChange={(event) => edit(() => setStopLoss(event.currentTarget.value))}
                />
                <FieldError id="order-stop-loss-error">{errors.stopLoss}</FieldError>
              </Field>
              <Field data-invalid={errors.takeProfit !== undefined}>
                <FieldLabel htmlFor="order-take-profit">Take profit</FieldLabel>
                <Input
                  id="order-take-profit"
                  inputMode="decimal"
                  autoComplete="off"
                  value={takeProfit}
                  aria-invalid={errors.takeProfit !== undefined}
                  aria-describedby={
                    errors.takeProfit === undefined ? undefined : "order-take-profit-error"
                  }
                  onChange={(event) => edit(() => setTakeProfit(event.currentTarget.value))}
                />
                <FieldError id="order-take-profit-error">{errors.takeProfit}</FieldError>
              </Field>
            </div>
          </FieldGroup>

          {commandBlocked ? (
            <Alert variant="destructive">
              <AlertTitle>New orders are disabled</AlertTitle>
              <AlertDescription>
                The authoritative account status is {accountStatus}.
              </AlertDescription>
            </Alert>
          ) : connection !== "live" ? (
            <Alert>
              <AlertTitle>Realtime authentication required</AlertTitle>
              <AlertDescription>
                Order submission is available after the terminal reaches Live status.
              </AlertDescription>
            </Alert>
          ) : null}

          {submissionError === null ? null : (
            <Alert variant="destructive">
              <AlertTitle>Order command not confirmed</AlertTitle>
              <AlertDescription>{submissionError}</AlertDescription>
            </Alert>
          )}
          {result === null ? null : (
            <Alert>
              <AlertTitle>Engine response: {result.status}</AlertTitle>
              <AlertDescription>
                {orderResultMessage(result)} Command ID: <bdi>{result.clientCommandId}</bdi>
              </AlertDescription>
            </Alert>
          )}

          {pendingRetry === null ? null : (
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={() => void runCommand(pendingRetry)}
            >
              {submitting ? <Spinner data-icon="inline-start" /> : null}
              Retry same order
            </Button>
          )}
          <Button type="submit" disabled={disabled}>
            {submitting ? <Spinner data-icon="inline-start" /> : null}
            {pendingRetry === null
              ? `Place ${side === "BUY" ? "Buy" : "Sell"} ${orderType} Order`
              : "Edit to place a new order"}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
