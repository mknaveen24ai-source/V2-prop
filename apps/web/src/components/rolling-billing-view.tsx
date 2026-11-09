import { Link } from "react-router-dom";
import type {
  RollingBillingDashboard,
  RollingObligationRecord,
  RollingSubscription,
} from "@propfirm/contracts/rolling-billing";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import { formatCurrencyForDisplay } from "../lib/decimal-display";
import { formatUtcBillingTime as utc } from "../lib/date-display";
import { humanize } from "../lib/lifecycle-presentation";
import { RollingCheckoutPanel } from "./rolling-checkout-panel";

const PLAN_LABEL = { ONE_STEP: "One-Step", TWO_STEP: "Two-Step" } as const;

function renewalBlockedReason(subscription: RollingSubscription): string | null {
  if (subscription.canRenew) return null;
  if (subscription.lifecycleState === "PERMANENTLY_CLOSED") {
    return "This account is permanently closed. Payment cannot reopen it; your billing history and support stay available.";
  }
  if (subscription.lifecycleState === "COMPLETED") {
    return "This account phase is completed. Renewal is not available.";
  }
  if (subscription.lifecycleState === "PENDING_ACTIVATION") {
    return "Renewal opens after verified activation.";
  }
  return "Renewal is not available for this account right now.";
}

function SubscriptionCard({ subscription }: { readonly subscription: RollingSubscription }) {
  const blocked = renewalBlockedReason(subscription);
  return (
    <Card>
      <CardHeader>
        <CardTitle asChild>
          <h2>
            {formatCurrencyForDisplay(subscription.accountSize, "USD")} ·{" "}
            {subscription.scope === "FUNDED" ? "Funded" : "Evaluation"} ·{" "}
            {PLAN_LABEL[subscription.plan]}
          </h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <dl className="grid grid-cols-2 gap-2">
          <dt>Weekly price</dt>
          <dd className="numeric">
            {subscription.unitPrice === null
              ? "Not priced"
              : `${formatCurrencyForDisplay(subscription.unitPrice, "USD")}${subscription.priceVersion === null ? "" : ` (version ${subscription.priceVersion})`}`}
          </dd>
          <dt>Coverage</dt>
          <dd>{humanize(subscription.coverage)}</dd>
          <dt>Paid through</dt>
          <dd>{utc(subscription.paidThrough)}</dd>
          <dt>Unpaid termination</dt>
          <dd>{utc(subscription.unpaidTerminationAt)}</dd>
          <dt>Account state</dt>
          <dd>
            {subscription.lifecycleState === null
              ? "Unavailable"
              : humanize(subscription.lifecycleState)}
          </dd>
        </dl>
        {subscription.blockers.length > 0 ? (
          <p>Account notices: {subscription.blockers.map(humanize).join(", ")}.</p>
        ) : null}
        {subscription.target.publicAccountId !== null ? (
          <p>Account {subscription.target.publicAccountId}</p>
        ) : null}
        {subscription.scope === "FUNDED" && subscription.coverage === "PENDING" ? (
          <p>Funded coverage starts only after payment and verified activation.</p>
        ) : null}
        {subscription.canRenew ? (
          <RollingCheckoutPanel
            intent={{ kind: "renewal", subscriptionId: subscription.subscriptionId }}
            offeredWeeks={subscription.purchasableWeeks}
          />
        ) : (
          <p role="status">{blocked}</p>
        )}
      </CardContent>
    </Card>
  );
}

function ObligationCard({ obligation }: { readonly obligation: RollingObligationRecord }) {
  const payment = obligation.payment;
  const grant = obligation.coverageGrant;
  return (
    <Card>
      <CardContent className="flex flex-col gap-2 pt-4">
        <p>
          {humanize(obligation.purpose)} · {formatCurrencyForDisplay(obligation.amount, "USD")} ·{" "}
          {payment?.status ? humanize(payment.status) : humanize(obligation.state)}
        </p>
        <p>
          {obligation.purchasedWeeks} {obligation.purchasedWeeks === 1 ? "week" : "weeks"} at{" "}
          {formatCurrencyForDisplay(obligation.unitPrice, "USD")} per week
          {obligation.discountSource === "NONE"
            ? ""
            : `, discount ${formatCurrencyForDisplay(obligation.discountAmount, "USD")}`}
          . This quote is fixed once the invoice is issued.
        </p>
        {grant ? (
          <p>
            Committed coverage: {utc(grant.startsAt)} through {utc(grant.endsAt)}.
          </p>
        ) : (
          <p>
            Estimated coverage end if paid now:{" "}
            {obligation.estimatedEndAt === null ? "not available" : utc(obligation.estimatedEndAt)}{" "}
            (an estimate, not a commitment).
          </p>
        )}
        <p>Invoice validity: {utc(obligation.invoiceValidUntil)}.</p>
        {obligation.invoiceIssuedAt && !obligation.settledAt ? (
          <p>
            Verification may arrive after the invoice expires. Coverage is granted only after the
            backend verifies the original invoice and settlement evidence.
          </p>
        ) : null}
        {payment ? (
          <Link className="underline" to={`/app/billing/payments/${payment.paymentId}`}>
            View payment
          </Link>
        ) : null}
      </CardContent>
    </Card>
  );
}

/** Rolling-aware billing page body. Calendar records appear only under an explicit historical label. */
export function RollingBillingView({
  data,
  page,
  loading,
  onPage,
}: {
  readonly data: RollingBillingDashboard;
  readonly page: number;
  readonly loading: boolean;
  readonly onPage: (page: number) => void;
}) {
  const { subscriptions, obligations } = data.rolling;
  const { legacySubscriptions, legacyPayments } = data.historical;
  return (
    <>
      <p>
        Billing snapshot: {utc(data.asOf)} · History page {page + 1}.
      </p>
      <div className="flex gap-2">
        <Button variant="outline" disabled={page === 0 || loading} onClick={() => onPage(page - 1)}>
          Newer records
        </Button>
        <Button
          variant="outline"
          disabled={data.nextPage === null || loading}
          onClick={() => data.nextPage !== null && onPage(data.nextPage)}
        >
          Older records
        </Button>
      </div>
      <p>
        Each week is 168 continuous hours. Renew any time: early renewals keep your remaining time.
        Trading also requires independent risk approval and an open instrument session.
      </p>
      {subscriptions.length === 0 && legacySubscriptions.length === 0 ? (
        <p>
          No subscriptions yet.{" "}
          <Link className="underline" to="/app/challenges">
            Choose a weekly evaluation
          </Link>
          .
        </p>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-2">
        {subscriptions.map((subscription) => (
          <SubscriptionCard key={subscription.subscriptionId} subscription={subscription} />
        ))}
      </div>
      <h2 className="text-xl font-semibold">Payment history and pending invoices</h2>
      <div className="flex flex-col gap-3">
        {obligations.length === 0 ? <p>No weekly invoices yet.</p> : null}
        {obligations.map((obligation) => (
          <ObligationCard key={obligation.obligationId} obligation={obligation} />
        ))}
      </div>
      {legacySubscriptions.length > 0 || legacyPayments.length > 0 ? (
        <section aria-label="Historical calendar billing" className="flex flex-col gap-3">
          <h2 className="text-xl font-semibold">Historical calendar billing (read only)</h2>
          <p>
            These records come from the earlier Monday-to-Sunday billing model. They are kept for
            your history and cannot be renewed.
          </p>
          {legacySubscriptions.map((subscription) => (
            <Card key={subscription.subscriptionId}>
              <CardContent className="pt-4">
                <p>
                  {formatCurrencyForDisplay(subscription.accountSize, "USD")} ·{" "}
                  {humanize(subscription.billingState)} · paid through{" "}
                  {utc(subscription.paidThrough)}
                </p>
              </CardContent>
            </Card>
          ))}
          {legacyPayments.map((payment) => (
            <Card key={payment.obligation_id}>
              <CardContent className="pt-4">
                <p>
                  {humanize(payment.purpose)} · {formatCurrencyForDisplay(payment.amount, "USD")} ·{" "}
                  {humanize(payment.payment_status ?? payment.obligation_state)}
                </p>
                <p>
                  Coverage: {utc(payment.period_start)} through {utc(payment.period_end)}.
                </p>
                {payment.payment_id ? (
                  <Link className="underline" to={`/app/billing/payments/${payment.payment_id}`}>
                    View payment
                  </Link>
                ) : null}
              </CardContent>
            </Card>
          ))}
        </section>
      ) : null}
    </>
  );
}
