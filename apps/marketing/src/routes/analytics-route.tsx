import { PageIntro, TextLink } from "../components/editorial";
import { Badge } from "@propfirm/ui/components/badge";

const measures = [
  ["Net PnL", "Review realized closed-trade results after recorded execution costs."],
  ["Win rate", "See the proportion of winning trades in the selected closed-trade period."],
  [
    "Profit factor",
    "Compare aggregate gains and losses, with unavailable ratios shown as unavailable.",
  ],
  ["Average trade", "Review the average net outcome of the selected closed trades."],
  ["Daily PnL", "Review results grouped by trading day."],
  ["Trading history", "Inspect closed positions and their execution-derived outcomes."],
  ["Symbol performance", "Compare closed-trade performance across symbols."],
  ["Long / short comparison", "Review results by trade direction."],
] as const;

export function AnalyticsRoute() {
  return (
    <>
      <PageIntro category="Trader analytics" title="A better view of your process.">
        <p>
          A trade ends. The review begins. Performance analytics bring closed-trade outcomes into a
          readable account view.
        </p>
      </PageIntro>
      <section className="section">
        <div className="container editorial-grid">
          <div className="body-stack">
            <Badge variant="outline">In development</Badge>
            <h2>
              Context behind
              <br />
              the result.
            </h2>
            <p>
              The product supports account, period and symbol filters for closed-trade analytics.
              Public access has not launched.
            </p>
            <p>
              Metrics describe recorded trades within the simulated environment. They do not predict
              future performance or results in real markets.
            </p>
            <TextLink to="/platform">Explore the trader workspace</TextLink>
          </div>
          <div className="analytics-outline">
            <p className="section-label">Illustrative analytical structure</p>
            <dl>
              <div>
                <dt>Select</dt>
                <dd>Account · Period · Symbol</dd>
              </div>
              <div>
                <dt>Review</dt>
                <dd>Performance · Daily outcomes</dd>
              </div>
              <div>
                <dt>Compare</dt>
                <dd>Symbols · Trade direction</dd>
              </div>
            </dl>
            <p className="preview-caption">
              Conceptual overview — no numerical examples or customer results.
            </p>
          </div>
        </div>
      </section>
      <section className="section muted-section">
        <div className="container">
          <div className="section-heading">
            <h2>
              Measure what
              <br />
              you can review.
            </h2>
            <p>
              Closed-trade analytics bring these measures into an account, period and symbol view.
            </p>
          </div>
          <dl className="analytics-measures">
            {measures.map(([label, description]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{description}</dd>
              </div>
            ))}
          </dl>
        </div>
      </section>
    </>
  );
}
