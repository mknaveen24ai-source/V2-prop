import * as React from "react";
import { Clock3Icon, RefreshCwIcon, ShieldIcon, WalletCardsIcon } from "lucide-react";
import { Link } from "react-router-dom";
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
import { Spinner } from "@propfirm/ui/components/spinner";
import { CommerceShell } from "../components/commerce-shell";
import { ContentContainer } from "../components/content-container";
import { PageHeader } from "../components/page-header";
import { useDocumentMeta } from "../hooks/use-document-meta";
import {
  getPayoutEligibility,
  listFundedAccounts,
  type PayoutEligibility,
  type UniversalFundedAccount,
} from "../lib/account-operations-api";
import { formatCurrencyForDisplay, formatPercentDecimal } from "../lib/decimal-display";
import { AccountLifecyclePanel } from "../components/account-lifecycle-panel";
import { DEFAULT_PURCHASE_WEEKS, RollingCheckoutPanel } from "../components/rolling-checkout-panel";

type State =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "error" }>
  | Readonly<{
      status: "ready";
      accounts: readonly UniversalFundedAccount[];
      /** `null` = this account's eligibility could not be read (for example a quarantined legacy account). */
      eligibility: Readonly<Record<string, PayoutEligibility | null>>;
    }>;

const DATE = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});

function timestamp(value: string | null): string {
  if (value === null) return "Not started";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Unavailable" : `${DATE.format(date)} UTC`;
}

export function FundedRoute() {
  useDocumentMeta(
    "Universal Funded — Prop Venturas",
    "Review Prop Venturas Universal Funded account risk, inactivity, and payout authority.",
  );
  const [version, reload] = React.useReducer((value: number) => value + 1, 0);
  const [state, setState] = React.useState<State>({ status: "loading" });

  React.useEffect(() => {
    let active = true;
    setState({ status: "loading" });
    void listFundedAccounts()
      .then(async (accounts) => {
        const entries = await Promise.all(
          accounts
            .filter((account) => account.status === "ACTIVE")
            .map(
              async (account) =>
                [
                  account.fundedAccountId,
                  // One account the API refuses (409 PAYOUT_LIFECYCLE_UNMAPPED) must not hide the others.
                  await getPayoutEligibility(account.fundedAccountId).catch(() => null),
                ] as const,
            ),
        );
        if (active)
          setState({ status: "ready", accounts, eligibility: Object.fromEntries(entries) });
      })
      .catch(() => {
        if (active) setState({ status: "error" });
      });
    return () => {
      active = false;
    };
  }, [version]);

  return (
    <CommerceShell sectionLabel="Universal Funded accounts">
      <ContentContainer className="flex flex-col gap-6 py-6 sm:gap-8 sm:py-8">
        <Link className="underline" to="/app/subscriptions">
          Review weekly billing and funded unlocking
        </Link>
        <PageHeader
          title="Universal Funded"
          description="Static risk, inactivity, and rolling payout data come directly from account authority."
          aside={<Badge variant="outline">2% static floor</Badge>}
        />
        {state.status === "loading" ? (
          <div className="flex min-h-48 items-center justify-center" role="status">
            <Spinner />
            <span className="sr-only">Loading funded accounts</span>
          </div>
        ) : null}
        {state.status === "error" ? (
          <Alert>
            <RefreshCwIcon aria-hidden="true" />
            <AlertTitle>Funded accounts unavailable</AlertTitle>
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
              No balances were substituted.
              <Button type="button" variant="outline" onClick={reload}>
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}
        {state.status === "ready" && state.accounts.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <ShieldIcon aria-hidden="true" />
              </EmptyMedia>
              <EmptyTitle>No funded account yet</EmptyTitle>
              <EmptyDescription>
                Pass a challenge and complete KYC to enter the activation flow.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : null}
        {state.status === "ready" ? (
          <div className="grid gap-5 xl:grid-cols-2">
            {state.accounts.map((account) => {
              const payout = state.eligibility[account.fundedAccountId];
              const payoutExplanationId = `payout-unavailable-${account.fundedAccountId}`;
              return (
                <Card key={account.fundedAccountId} className="border-border-strong">
                  <CardHeader>
                    <div className="min-w-0">
                      <CardTitle asChild>
                        <h2 className="truncate">{account.publicAccountId}</h2>
                      </CardTitle>
                      <CardDescription>
                        Universal · {formatCurrencyForDisplay(account.originalFundedSize, "USD")}
                      </CardDescription>
                    </div>
                    <Badge variant={account.status === "ACTIVE" ? "success" : "warning"}>
                      {account.status.replaceAll("_", " ")}
                    </Badge>
                  </CardHeader>
                  <CardContent className="flex flex-col gap-5">
                    <div className="grid gap-3 sm:grid-cols-3">
                      <div className="rounded-md border border-border bg-background-secondary p-4">
                        <p className="text-caption text-muted-foreground">Balance</p>
                        <p className="numeric mt-2 text-xl font-semibold">
                          {account.balance === null
                            ? "—"
                            : formatCurrencyForDisplay(account.balance, "USD")}
                        </p>
                      </div>
                      <div className="rounded-md border border-border bg-background-secondary p-4">
                        <p className="text-caption text-muted-foreground">Equity</p>
                        <p className="numeric mt-2 text-xl font-semibold">
                          {account.equity === null
                            ? "—"
                            : formatCurrencyForDisplay(account.equity, "USD")}
                        </p>
                      </div>
                      <div className="rounded-md border border-border bg-background-secondary p-4">
                        <p className="text-caption text-muted-foreground">Static floor</p>
                        <p className="numeric mt-2 text-xl font-semibold">
                          {account.staticFloor === null
                            ? "—"
                            : formatCurrencyForDisplay(account.staticFloor, "USD")}
                        </p>
                      </div>
                    </div>
                    <div className="grid gap-3 text-sm sm:grid-cols-2">
                      <div className="flex items-start gap-3">
                        <Clock3Icon aria-hidden="true" />
                        <div>
                          <p className="font-semibold">Inactivity deadline</p>
                          <p className="text-muted-foreground">
                            {timestamp(account.inactivityDeadlineAt)}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-start gap-3">
                        <WalletCardsIcon aria-hidden="true" />
                        <div>
                          <p className="font-semibold">Payout cycle</p>
                          <p className="text-muted-foreground">
                            {payout === undefined
                              ? "Available after activation"
                              : payout === null
                                ? "Payout cycle unavailable for this account"
                                : `${formatPercentDecimal(payout.nextTraderSplitPct)} split · payout #${payout.nextPayoutNumber}${payout.proceedHold.held ? " · Proceed review required" : ""}`}
                          </p>
                        </div>
                      </div>
                    </div>
                    {account.status === "ACTIVE" ? (
                      <AccountLifecyclePanel
                        publicAccountId={account.publicAccountId}
                        variant="compact"
                      />
                    ) : null}
                    {account.status === "FUNDED_ACTIVATION_PENDING" ? (
                      <RollingCheckoutPanel
                        intent={{
                          kind: "funded-activation",
                          fundedAccountId: account.fundedAccountId,
                        }}
                        offeredWeeks={DEFAULT_PURCHASE_WEEKS}
                      />
                    ) : null}
                  </CardContent>
                  <CardFooter className="flex-wrap">
                    {account.status === "ACTIVE" ? (
                      <Button asChild>
                        <Link
                          to={`/app/payouts?fundedAccountId=${encodeURIComponent(account.fundedAccountId)}`}
                        >
                          Open payout workspace
                        </Link>
                      </Button>
                    ) : (
                      <div className="flex flex-col items-start gap-2">
                        <Button type="button" aria-describedby={payoutExplanationId} disabled>
                          Open payout workspace
                        </Button>
                        <p id={payoutExplanationId} className="text-caption text-muted-foreground">
                          Payout workspace becomes available when this account is eligible.
                        </p>
                      </div>
                    )}
                    {account.tradingAccountId === null ? null : (
                      <Button asChild variant="outline">
                        <Link to="/app/trading">Trade this account</Link>
                      </Button>
                    )}
                  </CardFooter>
                </Card>
              );
            })}
          </div>
        ) : null}
      </ContentContainer>
    </CommerceShell>
  );
}
