import { PageIntro, TextLink } from "../components/editorial";
import { EvaluationRules, EvaluationSelector } from "../components/evaluation-cards";

export function EvaluationRoute() {
  return (
    <>
      <PageIntro category="Evaluation plans" title="Two plans. Published parameters.">
        <p>
          Five virtual account sizes on two plans: One-Step and Two-Step. A clear set of rules for
          the approved product configuration, billed per 168-hour week.
        </p>
      </PageIntro>
      <EvaluationSelector
        eyebrow="Challenges"
        heading="Choose your account size."
        description={
          <p>
            Pick a plan and a virtual balance. Weekly fees come from the published price table and
            every size shares the same risk parameters; only the profit target depends on the plan.
          </p>
        }
      />
      <section className="section" id="rules" tabIndex={-1}>
        <div className="container">
          <h2>
            The current
            <br />
            evaluation rules.
          </h2>
          <EvaluationRules />
          <div className="evaluation-explanation">
            <p>
              <strong>Plans:</strong> One-Step has one phase with a 12% profit target. Two-Step has
              two phases, each with a 6% profit target. The second phase restarts from the original
              starting balance and carries the remaining paid time.
            </p>
            <p>
              <strong>Daily drawdown:</strong> the 2% daily limit is referenced to verified
              end-of-day equity at 00:00 UTC, with no intraday daily high-water mark. Day-boundary
              rollover behavior still requires launch verification.
            </p>
            <p>
              <strong>Trailing maximum drawdown:</strong> the 4% maximum drawdown trails the
              evaluation high-water mark, with no lock.
            </p>
            <p>
              <strong>Consistency:</strong> the highest profitable day's share of total realized net
              profit must be at or below 35%, inclusive.
            </p>
            <p>
              <strong>Qualification:</strong> when a phase target is met and the applicable checks
              pass, the platform records the result, cancels pending orders and closes open
              positions at genuine executable prices.
            </p>
            <p>
              <strong>Time and closure:</strong> subscription expiry blocks new trading and
              liquidates open positions at genuine prices. An account unpaid for 240 hours after
              expiry closes permanently, as does an account with no qualifying order or trade for
              240 hours. Unused prepaid time is forfeited when an account closes, subject to the
              published terms.
            </p>
            <p>
              <strong>Funded accounts:</strong> evaluation time does not transfer. Funded requires a
              separately purchased subscription and approval, KYC and capacity checks. Funded
              maximum drawdown is a static 98% floor of the original starting balance, with no
              Funded daily or trailing drawdown.
            </p>
            <p>
              <strong>Funded payouts:</strong> eligible requests are available any day with an
              active subscription and a realized balance of at least 102% of the starting balance.
              Trader shares progress through 60%, 70%, 80%, 90% and 100%, advancing only after a
              payout is paid. The first five payouts settle all eligible profit; later partial
              requests must be at least 2% of the original principal. An accepted payout locks
              trading until an authorized Admin proceeds, and risk, KYC and review requirements
              apply.
            </p>
            <p>
              This page describes the approved product configuration. Read the Website terms and
              Refund policy before you buy.
            </p>
          </div>
        </div>
      </section>
      <section className="section muted-section">
        <div className="container">
          <div className="section-heading">
            <h2>
              Weekly pricing,
              <br />
              renewal and sessions.
            </h2>
            <p>
              These are virtual balances in a simulated environment. Buy an Account opens the trader
              app, where you create your account.
            </p>
          </div>
          <p>
            Prices are per 168-hour week. Purchase or renew any day, one to four weeks at a time.
            Renewing early adds time to your existing expiry; an eligible late renewal starts at
            confirmed activation without charging missed days. Payment cannot clear risk
            restrictions.
          </p>
          <p>
            Trading follows approved CFD sessions. New exposure is blocked 15 minutes before an
            instrument's verified Friday close. Cryptocurrency payment is a payment method only.
          </p>
          <p className="catalog-footnote">
            Fees are approved product configuration. Read the Risk disclosure, Website terms and
            Refund policy before you buy.
          </p>
        </div>
      </section>
      <section className="section">
        <div className="container editorial-grid">
          <div>
            <p className="section-label">Before you begin</p>
            <h2>Know the context.</h2>
          </div>
          <div className="body-stack">
            <p>
              Economic-calendar coverage and daily rollover handling remain subject to launch
              verification, as noted above.
            </p>
            <p>
              Funded-stage eligibility, review and payouts follow the published terms and approval
              checks. This page does not make a payout or funding guarantee.
            </p>
            <TextLink to="/risk-disclosure">Read the simulated trading risk disclosure</TextLink>
            <TextLink to="/terms">Read the website terms</TextLink>
          </div>
        </div>
      </section>
    </>
  );
}
