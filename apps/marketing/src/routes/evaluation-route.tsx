import { PageIntro, PrelaunchNotice, TextLink } from "../components/editorial";
import { EvaluationCards, EvaluationRules } from "../components/evaluation-cards";

export function EvaluationRoute() {
  return (
    <>
      <PageIntro category="One-step evaluation" title="One objective. Published parameters.">
        <p>
          Six virtual account sizes. One evaluation phase. A clear set of rules for the current
          new-sale configuration.
        </p>
      </PageIntro>
      <div className="container">
        <PrelaunchNotice />
      </div>
      <section className="section">
        <div className="container">
          <h2>
            The current
            <br />
            evaluation rules.
          </h2>
          <EvaluationRules />
          <div className="evaluation-explanation">
            <p>
              <strong>Daily drawdown:</strong> the documented model uses a closed-balance end-of-day
              reference at 00:00 UTC. Day-boundary rollover behavior still requires launch
              verification.
            </p>
            <p>
              <strong>Trailing maximum drawdown:</strong> the documented 4% maximum drawdown trails
              the evaluation high-water mark, with no lock.
            </p>
            <p>
              <strong>Consistency:</strong> the highest profitable day's share of total realized net
              profit must be at or below 40% at completion. Qualification also requires settled
              trades and no open positions or pending orders.
            </p>
            <p>
              <strong>Versioned rules:</strong> these figures describe current One-Step v2 new
              sales. Historical purchases keep their original purchased rules and snapshots.
            </p>
          </div>
        </div>
      </section>
      <section className="section muted-section">
        <div className="container">
          <div className="section-heading">
            <h2>
              Choose a scale
              <br />
              for your process.
            </h2>
            <p>
              These are virtual balances in a simulated environment. No purchase or checkout is
              available on this website.
            </p>
          </div>
          <EvaluationCards />
          <p className="catalog-footnote">
            All tiers are pre-launch. Requesting information by email does not reserve an account or
            guarantee access.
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
              The platform remains in development. Economic-calendar coverage, daily rollover and
              full operational readiness must be verified before a public launch.
            </p>
            <p>
              Any future participation, review, funded-stage eligibility or commercial arrangement
              will require confirmed terms. This page does not make a payout or funding guarantee.
            </p>
            <TextLink to="/risk-disclosure">Read the simulated trading risk disclosure</TextLink>
            <TextLink to="/terms">Read the pre-launch website terms</TextLink>
          </div>
        </div>
      </section>
    </>
  );
}
