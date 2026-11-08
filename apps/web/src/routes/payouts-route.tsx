import * as React from "react";
import { RefreshCwIcon, SendIcon, ShieldCheckIcon, WalletCardsIcon } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@propfirm/ui/components/empty";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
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
import { CommerceShell } from "../components/commerce-shell";
import { ContentContainer } from "../components/content-container";
import { PageHeader } from "../components/page-header";
import { PasswordField } from "../components/password-field";
import { useDocumentMeta } from "../hooks/use-document-meta";
import {
  getPayoutEligibility,
  listFundedAccounts,
  listPayouts,
  requestPayout,
  type PayoutEligibility,
  type PayoutRecord,
  type UniversalFundedAccount,
} from "../lib/account-operations-api";
import { formatCurrencyForDisplay, formatPercentDecimal } from "../lib/decimal-display";
import { formText } from "../lib/form-data";
import { payoutRequestState } from "../lib/payout-request-state";

type State =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "error" }>
  | Readonly<{
      status: "ready";
      accounts: readonly UniversalFundedAccount[];
      history: readonly PayoutRecord[];
    }>;

const DATE = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

function date(value: string): string {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? "Unavailable" : `${DATE.format(parsed)} UTC`;
}

export function PayoutsRoute() {
  useDocumentMeta(
    "Payouts — Prop Venturas",
    "Review rolling payout eligibility, request a payout, and track status.",
  );
  const [params, setParams] = useSearchParams();
  const [version, reload] = React.useReducer((value: number) => value + 1, 0);
  const [state, setState] = React.useState<State>({ status: "loading" });
  const [eligibility, setEligibility] = React.useState<PayoutEligibility | null>(null);
  const [eligibilityLoading, setEligibilityLoading] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const submitGuard = React.useRef(false);
  const idempotency = React.useRef<{ scope: string; key: string } | null>(null);
  const fundedAccountId = params.get("fundedAccountId");

  React.useEffect(() => {
    let active = true;
    setState({ status: "loading" });
    const accountsPromise = listFundedAccounts();
    const historyPromise = listPayouts();
    void Promise.all([accountsPromise, historyPromise])
      .then(([accounts, history]) => {
        if (!active) return;
        setState({ status: "ready", accounts, history });
      })
      .catch(() => {
        if (active) setState({ status: "error" });
      });
    return () => {
      active = false;
    };
  }, [version]);

  React.useEffect(() => {
    if (fundedAccountId !== null || state.status !== "ready" || state.accounts[0] === undefined) {
      return;
    }
    setParams({ fundedAccountId: state.accounts[0].fundedAccountId }, { replace: true });
  }, [fundedAccountId, setParams, state]);

  React.useEffect(() => {
    if (fundedAccountId === null) {
      setEligibility(null);
      return;
    }
    let active = true;
    setEligibilityLoading(true);
    void getPayoutEligibility(fundedAccountId)
      .then((value) => {
        if (active) setEligibility(value);
      })
      .catch(() => {
        if (active) setEligibility(null);
      })
      .finally(() => {
        if (active) setEligibilityLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fundedAccountId, version]);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitGuard.current || fundedAccountId === null) return;
    submitGuard.current = true;
    setSubmitting(true);
    setError(null);
    const form = new FormData(event.currentTarget);
    try {
      const amount = formText(form, "amount");
      // One retry identity per exact account and amount; a different intent gets a new key.
      const scope = `${fundedAccountId}:${amount}`;
      if (idempotency.current?.scope !== scope) {
        idempotency.current = { scope, key: crypto.randomUUID() };
      }
      await requestPayout(
        {
          fundedAccountId,
          requestedAmount: amount,
          password: formText(form, "password"),
          destination: {
            asset: "USDT",
            network: "TRON_TRC20",
            wallet: formText(form, "wallet"),
            confirmWallet: formText(form, "confirmWallet"),
          },
        },
        idempotency.current.key,
      );
      idempotency.current = null;
      event.currentTarget.reset();
      reload();
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "The payout request could not be submitted.",
      );
    } finally {
      submitGuard.current = false;
      setSubmitting(false);
    }
  }

  const accounts = state.status === "ready" ? state.accounts : [];
  const selected = accounts.find((account) => account.fundedAccountId === fundedAccountId);
  const requestState = payoutRequestState(
    eligibility !== null && eligibility.fundedAccountId === fundedAccountId ? eligibility : null,
    selected?.status === "ACTIVE",
    eligibilityLoading,
  );
  const canRequest = requestState.canRequest;
  const legacy = eligibility !== null && eligibility.model === undefined ? eligibility : null;

  return (
    <CommerceShell sectionLabel="Payout workspace">
      <ContentContainer className="flex flex-col gap-6 py-6 sm:gap-8 sm:py-8">
        <p>
          {legacy === null
            ? "Payout requests are available whenever your account is eligible. "
            : "New eligible payout requests open Saturday–Sunday UTC. "}
          Trader shares: 60%, 70%, 80%, 90%, then 100% for the fifth and all subsequent payouts.
          Historical and pending requests remain visible.
        </p>
        {requestState.proceedNotice === null ? null : (
          <Alert>
            <AlertTitle>Trading access is held</AlertTitle>
            <AlertDescription>{requestState.proceedNotice}</AlertDescription>
          </Alert>
        )}
        {legacy && !legacy.billingAllowed && (
          <p role="alert">Payouts are billing locked. Review subscriptions and funded recovery.</p>
        )}
        <PageHeader
          title="Weekly funded payouts"
          description="Eligibility is per funded account. Starting principal is never withdrawable."
          aside={
            <Badge variant="outline">
              {legacy === null ? "Rolling payouts" : "7-day rolling cycle"}
            </Badge>
          }
        />
        {state.status === "loading" ? (
          <div className="flex min-h-48 items-center justify-center" role="status">
            <Spinner />
            <span className="sr-only">Loading payouts</span>
          </div>
        ) : null}
        {state.status === "error" ? (
          <Alert>
            <RefreshCwIcon aria-hidden="true" />
            <AlertTitle>Payout workspace unavailable</AlertTitle>
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
              No eligibility was inferred.
              <Button type="button" variant="outline" onClick={reload}>
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}
        {state.status === "ready" && accounts.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <WalletCardsIcon aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>No Universal Funded account</EmptyTitle>
              <EmptyDescription>
                A funded account is required before payout eligibility can be calculated.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : null}

        {state.status === "ready" && accounts.length > 0 ? (
          <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_24rem]">
            <div className="flex flex-col gap-5">
              <Card className="border-border-strong">
                <CardHeader>
                  <CardTitle>Payout authority</CardTitle>
                  <CardDescription>
                    Select one funded account to inspect its live cycle.
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-5">
                  <Field>
                    <FieldLabel>Funded account</FieldLabel>
                    <Select
                      {...(fundedAccountId === null ? {} : { value: fundedAccountId })}
                      onValueChange={(value) => setParams({ fundedAccountId: value })}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Select an account" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {accounts.map((account) => (
                            <SelectItem
                              key={account.fundedAccountId}
                              value={account.fundedAccountId}
                            >
                              {account.publicAccountId} · {account.status.replaceAll("_", " ")}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </Field>
                  {eligibilityLoading ? (
                    <div className="flex min-h-28 items-center justify-center">
                      <Spinner />
                    </div>
                  ) : null}
                  {eligibility === null || eligibilityLoading ? null : (
                    <div className="grid gap-3 sm:grid-cols-3">
                      <div className="rounded-md border border-border bg-background-secondary p-4">
                        <p className="text-caption text-muted-foreground">Eligible profit</p>
                        <p className="numeric mt-2 text-xl font-semibold">
                          {formatCurrencyForDisplay(eligibility.eligibleGrossAmount, "USD")}
                        </p>
                      </div>
                      <div className="rounded-md border border-border bg-background-secondary p-4">
                        <p className="text-caption text-muted-foreground">Next split</p>
                        <p className="numeric mt-2 text-xl font-semibold">
                          {formatPercentDecimal(eligibility.nextTraderSplitPct)}
                        </p>
                      </div>
                      <div className="rounded-md border border-border bg-background-secondary p-4">
                        <p className="text-caption text-muted-foreground">
                          {legacy === null ? "Payout number" : "Cycle"}
                        </p>
                        <p className="mt-2 text-sm font-semibold">
                          {legacy === null && eligibility.model === "ROLLING"
                            ? `#${eligibility.nextPayoutNumber}`
                            : legacy?.cycleOpen
                              ? "Open now"
                              : `Opens ${legacy === null ? "" : date(legacy.eligibleAt)}`}
                        </p>
                      </div>
                    </div>
                  )}
                  {eligibility !== null && !eligibilityLoading && !canRequest ? (
                    <Alert>
                      <AlertTitle>Request not available</AlertTitle>
                      <AlertDescription>
                        {requestState.reason ?? "This account is not currently eligible."}
                      </AlertDescription>
                    </Alert>
                  ) : null}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>History</CardTitle>
                  <CardDescription>
                    Requested, review, processing, and paid states are backend-authoritative.
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-3">
                  {state.history.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No payout requests yet.</p>
                  ) : (
                    state.history.map((payout) => (
                      <div
                        key={payout.id}
                        className="grid gap-2 rounded-md border border-border bg-background-secondary p-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold">{payout.publicPayoutId}</p>
                          <p className="text-caption text-muted-foreground">
                            {date(payout.requestedAt)} · {payout.asset} on {payout.network}
                          </p>
                        </div>
                        <div className="flex items-center gap-3 sm:text-right">
                          <span className="numeric text-sm font-semibold">
                            {formatCurrencyForDisplay(payout.requestedGrossAmount, "USD")}
                          </span>
                          <Badge
                            variant={
                              payout.status === "PAID"
                                ? "success"
                                : payout.status === "REJECTED"
                                  ? "danger"
                                  : "outline"
                            }
                          >
                            {payout.status.replaceAll("_", " ")}
                          </Badge>
                        </div>
                      </div>
                    ))
                  )}
                </CardContent>
              </Card>
            </div>

            <Card className="h-fit border-border-strong xl:sticky xl:top-24">
              <CardHeader>
                <CardTitle>Request payout</CardTitle>
                <CardDescription>
                  USDT · TRON. Password re-entry and wallet confirmation are required.
                </CardDescription>
              </CardHeader>
              <form onSubmit={(event) => void submit(event)}>
                <CardContent>
                  <FieldGroup>
                    <Field>
                      <FieldLabel htmlFor="payout-amount">Gross profit amount</FieldLabel>
                      <Input
                        key={requestState.prefilledAmount ?? "partial"}
                        id="payout-amount"
                        name="amount"
                        required
                        {...(requestState.prefilledAmount === null
                          ? {}
                          : { defaultValue: requestState.prefilledAmount })}
                        readOnly={requestState.amountReadOnly}
                        inputMode="decimal"
                        pattern="(?:0|[1-9][0-9]*)\.[0-9]{8}"
                        placeholder={eligibility?.minimumGrossAmount}
                        disabled={!canRequest}
                      />
                      <FieldDescription>
                        {requestState.amountReadOnly
                          ? "Your first five payouts must be the full eligible amount shown, so this amount cannot be edited."
                          : eligibility === null
                            ? "Minimum gross payout: 2% of original funded size."
                            : `Minimum gross payout: ${formatCurrencyForDisplay(eligibility.minimumGrossAmount, "USD")} (2% of original funded size).`}
                      </FieldDescription>
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="payout-wallet">USDT TRON wallet</FieldLabel>
                      <Input
                        id="payout-wallet"
                        name="wallet"
                        required
                        minLength={8}
                        maxLength={256}
                        autoComplete="off"
                        disabled={!canRequest}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="payout-wallet-confirm">Confirm wallet</FieldLabel>
                      <Input
                        id="payout-wallet-confirm"
                        name="confirmWallet"
                        required
                        minLength={8}
                        maxLength={256}
                        autoComplete="off"
                        disabled={!canRequest}
                      />
                    </Field>
                    <PasswordField
                      id="payout-password"
                      name="password"
                      label="Password"
                      autoComplete="current-password"
                      required
                      disabled={!canRequest}
                    />
                    {error === null ? null : <FieldError>{error}</FieldError>}
                  </FieldGroup>
                </CardContent>
                <CardFooter className="flex-col items-stretch gap-3">
                  <Button type="submit" disabled={!canRequest || submitting}>
                    {submitting ? (
                      <Spinner data-icon="inline-start" />
                    ) : (
                      <SendIcon data-icon="inline-start" aria-hidden="true" />
                    )}
                    Submit payout request
                  </Button>
                  <p className="flex items-center gap-2 text-caption text-muted-foreground">
                    <ShieldCheckIcon aria-hidden="true" />
                    Wallet details are encrypted before storage.
                  </p>
                </CardFooter>
              </form>
            </Card>
          </div>
        ) : null}
      </ContentContainer>
    </CommerceShell>
  );
}
