import { Link } from "react-router-dom";
import { PageIntro, PrelaunchNotice, LegalNotice } from "../components/editorial";
import { PublishedPolicyPage } from "../components/published-policy";
import { publishedPolicy } from "../data/policies";

export function RiskDisclosureRoute() {
  const policy = publishedPolicy("RISK_DISCLOSURE");
  if (policy !== null) return <PublishedPolicyPage policy={policy} category="Risk disclosure" />;
  return (
    <>
      <PageIntro
        category="Simulated trading risk disclosure"
        title="Know the limits of a simulation."
      >
        <p>Virtual balances. Hypothetical results. No guarantee of trading success.</p>
      </PageIntro>
      <div className="container">
        <PrelaunchNotice />
        <LegalNotice />
      </div>
      <article className="legal-body container">
        <section>
          <h2>Simulated trading</h2>
          <p>
            Prop Venturas is designed for trading in a simulated environment. Orders and positions
            represent simulated activity. This marketing website does not provide live brokerage
            execution or access to financial markets.
          </p>
        </section>
        <section>
          <h2>Virtual account balances</h2>
          <p>
            Displayed evaluation sizes are virtual account balances used in the simulation. They are
            not deposits, money held for you or amounts available to withdraw. This website does not
            offer purchases or make a promise of funding or payouts.
          </p>
        </section>
        <section>
          <h2>Hypothetical results</h2>
          <p>
            Simulated performance is hypothetical. It cannot fully account for the financial
            pressure, liquidity constraints, slippage, delays or other conditions experienced in
            real markets. Results in a simulation may differ substantially from live trading
            results.
          </p>
        </section>
        <section>
          <h2>No guarantee of success</h2>
          <p>
            Meeting an evaluation target, observing a strategy or reviewing analytics does not
            guarantee future profitability, evaluation completion or success in real markets. Past
            or hypothetical performance is not a reliable promise of future outcomes.
          </p>
        </section>
        <section>
          <h2>Rules and operational readiness</h2>
          <p>
            Current documented evaluation rules include loss limits and completion requirements.
            Their presence in this website does not establish that all operational behavior has
            passed launch verification. Daily drawdown rollover and news-data coverage remain
            subject to that verification.
          </p>
          <p>
            Published account rules and any future confirmed participation terms must be reviewed
            before taking part. Historical purchases retain their original rules.
          </p>
        </section>
        <section>
          <h2>AI and information</h2>
          <p>
            Proposed AI assistance is planned, not yet live, and would not make real-time execution
            or risk decisions. Any future AI-generated explanation can contain errors. Website
            information is not personalized financial advice.
          </p>
          <p>
            Review the <Link to="/evaluation">current evaluation model</Link> and{" "}
            <Link to="/terms">pre-launch website terms</Link>, or{" "}
            <Link to="/contact">contact Prop Venturas</Link> for clarification.
          </p>
        </section>
      </article>
    </>
  );
}
