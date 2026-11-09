import { useRef, useState } from "react";
import {
  isAffiliateWithdrawalSendUnknown,
  type AffiliateOwnRead,
  type AffiliateWithdrawalView,
} from "@propfirm/contracts/rolling-billing";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import { Input } from "@propfirm/ui/components/input";
import { PasswordField } from "./password-field";
import { formText } from "../lib/form-data";
import { formatUtcBillingTime as utc } from "../lib/date-display";
import { formatCurrencyForDisplay, formatPercentDecimal } from "../lib/decimal-display";
import {
  isRollingBillingUnavailable,
  requestAffiliateWithdrawal,
  toExactUsdAmount,
} from "../lib/rolling-billing-api";
import { useRollingCapability } from "../lib/rolling-capability";

function Money({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="rounded-md border border-border bg-background-secondary p-4">
      <p className="text-caption text-muted-foreground">{label}</p>
      <p className="numeric mt-2 text-xl font-semibold">{formatCurrencyForDisplay(value, "USD")}</p>
    </div>
  );
}

function WithdrawalRow({ withdrawal }: { readonly withdrawal: AffiliateWithdrawalView }) {
  const unknown = isAffiliateWithdrawalSendUnknown(withdrawal);
  return (
    <Card>
      <CardContent className="flex flex-col gap-1 pt-4">
        <p>
          {formatCurrencyForDisplay(withdrawal.amount, "USD")} ·{" "}
          {withdrawal.status.toLowerCase().replaceAll("_", " ")} · {withdrawal.destinationAsset} on{" "}
          {withdrawal.destinationNetwork} (wallet ending {withdrawal.walletHashTail})
        </p>
        <p>Requested {utc(withdrawal.requestedAt)}</p>
        {unknown ? (
          <p role="status">
            The outcome of this transfer is being confirmed by our team. Do not submit it again. The
            amount stays reserved until the transfer is confirmed or proven not sent.
          </p>
        ) : null}
        {withdrawal.status === "REJECTED" && withdrawal.decisionReason ? (
          <p>Reason: {withdrawal.decisionReason}</p>
        ) : null}
      </CardContent>
    </Card>
  );
}

function WithdrawalForm({ available }: { readonly available: string }) {
  const capability = useRollingCapability("affiliateWithdrawals");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const guard = useRef(false);
  const key = useRef<string | null>(null);
  if (capability !== "AVAILABLE") {
    return (
      <p role="status">
        Withdrawal requests are not available yet. Your balance is unchanged and nothing was
        requested.
      </p>
    );
  }
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (guard.current) return;
    const form = new FormData(event.currentTarget);
    const text = (name: string) => formText(form, name);
    const amount = toExactUsdAmount(text("amount"));
    if (amount === null) {
      setMessage("Enter an exact USD amount with up to eight decimals.");
      return;
    }
    guard.current = true;
    setBusy(true);
    setMessage(null);
    try {
      key.current ??= crypto.randomUUID();
      const result = await requestAffiliateWithdrawal(
        {
          amount,
          password: text("password"),
          destination: {
            asset: "USDT",
            network: "TRON_TRC20",
            wallet: text("wallet"),
            confirmWallet: text("confirmWallet"),
          },
        },
        key.current,
      );
      key.current = null;
      setMessage(
        `Withdrawal ${result.replayed ? "already " : ""}requested for ${formatCurrencyForDisplay(result.withdrawal.amount, "USD")}. It is not paid until reviewed and confirmed.`,
      );
    } catch (error) {
      setMessage(
        isRollingBillingUnavailable(error)
          ? "Withdrawal requests are not available yet. Nothing was requested."
          : "The request could not be confirmed. Check the list below before trying again.",
      );
    } finally {
      guard.current = false;
      setBusy(false);
    }
  }
  return (
    <form className="flex max-w-md flex-col gap-3" onSubmit={(event) => void submit(event)}>
      <p>
        Withdrawals can be requested any day for at least{" "}
        {formatCurrencyForDisplay("100.00000000", "USD")}. Available now:{" "}
        {formatCurrencyForDisplay(available, "USD")}. USDT on TRON. Requesting does not send funds.
      </p>
      <label htmlFor="aff-amount">Amount (USD)</label>
      <Input id="aff-amount" name="amount" required inputMode="decimal" autoComplete="off" />
      <label htmlFor="aff-wallet">USDT TRON wallet</label>
      <Input
        id="aff-wallet"
        name="wallet"
        required
        minLength={8}
        maxLength={256}
        autoComplete="off"
      />
      <label htmlFor="aff-wallet-confirm">Confirm wallet</label>
      <Input
        id="aff-wallet-confirm"
        name="confirmWallet"
        required
        minLength={8}
        maxLength={256}
        autoComplete="off"
      />
      <PasswordField
        id="aff-password"
        name="password"
        label="Password"
        autoComplete="current-password"
        required
      />
      {message ? <p role="alert">{message}</p> : null}
      <Button type="submit" disabled={busy}>
        {busy ? "Requesting…" : "Request withdrawal"}
      </Button>
    </form>
  );
}

/** Affiliate screen for the rolling model: permanent tier, balances and recognised commissions. */
export function RollingAffiliateView({
  data,
  page,
  onPage,
}: {
  readonly data: AffiliateOwnRead;
  readonly page: number;
  readonly onPage: (page: number) => void;
}) {
  return (
    <>
      <p>Snapshot {utc(data.asOf)}. Amounts are in USD; times are UTC.</p>
      <section aria-label="Commission tier" className="flex flex-col gap-2">
        <h2 className="text-xl font-semibold">Your tier</h2>
        <p>
          Tier {data.tier.achievedTier} of 7 · {data.tier.lifetimeRenewals} lifetime renewals. Your
          tier is permanent and never resets monthly.
        </p>
        <p>
          Ordinary renewal commission now: {formatPercentDecimal(data.tier.currentOrdinaryRate)}.{" "}
          {data.tier.nextThreshold === null
            ? "You are at the top tier."
            : `Next tier at ${data.tier.nextThreshold} lifetime renewals.`}
        </p>
        <p>
          First purchase {formatPercentDecimal(data.protectedRates.firstPurchase)} · Funded
          reactivation {formatPercentDecimal(data.protectedRates.reactivation)}. Rates are fixed on
          each invoice when it is issued.
        </p>
      </section>
      <section aria-label="Commission balance" className="flex flex-col gap-3">
        <h2 className="text-xl font-semibold">Balance</h2>
        <div className="grid gap-3 sm:grid-cols-4">
          <Money label="Available" value={data.balance.available} />
          <Money label="Reserved" value={data.balance.reserved} />
          <Money label="Paid" value={data.balance.paid} />
          <Money label="Recognized" value={data.balance.recognized} />
        </div>
        <p>
          Minimum withdrawal {formatCurrencyForDisplay(data.withdrawalMinimum, "USD")}. The server
          decides whether a request is accepted.
        </p>
      </section>
      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>Your affiliate codes</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {data.codes.length ? (
            data.codes.map((code) => (
              <p key={code.code}>
                {code.code} · {code.status.toLowerCase()}
              </p>
            ))
          ) : (
            <p>No affiliate code is attached to your account.</p>
          )}
          <p>
            Attached referral code: {data.attribution?.code ?? "None"}
            {data.attribution?.expiresAt ? `, valid until ${utc(data.attribution.expiresAt)}` : ""}.
          </p>
        </CardContent>
      </Card>
      <section aria-label="Withdrawals" className="flex flex-col gap-3">
        <h2 className="text-xl font-semibold">Withdrawals</h2>
        <WithdrawalForm available={data.balance.available} />
        {data.withdrawals.length === 0 ? <p>No withdrawals yet.</p> : null}
        {data.withdrawals.map((withdrawal) => (
          <WithdrawalRow key={withdrawal.id} withdrawal={withdrawal} />
        ))}
      </section>
      <h2 className="text-xl font-semibold">Recorded commission history</h2>
      <p>History page {page + 1}.</p>
      <div className="flex gap-2">
        <Button variant="outline" disabled={page === 0} onClick={() => onPage(page - 1)}>
          Newer records
        </Button>
        <Button
          variant="outline"
          disabled={data.nextPage === null}
          onClick={() => data.nextPage !== null && onPage(data.nextPage)}
        >
          Older records
        </Button>
      </div>
      {data.commissions.length ? (
        data.commissions.map((event) => (
          <Card key={event.id}>
            <CardContent className="flex flex-col gap-1 pt-4">
              <p>
                {formatCurrencyForDisplay(event.commissionAmount, "USD")} ·{" "}
                {formatPercentDecimal(event.effectiveRate)} of{" "}
                {formatCurrencyForDisplay(event.netBasis, "USD")} net collected
              </p>
              <p>
                {event.category.toLowerCase().replaceAll("_", " ")} · {event.allocatedWeeks}{" "}
                {event.allocatedWeeks === 1 ? "week" : "weeks"} · {utc(event.recognizedAt)}
              </p>
              <p>Payment {event.paymentId}</p>
            </CardContent>
          </Card>
        ))
      ) : (
        <p>No commissions have been recorded.</p>
      )}
    </>
  );
}
