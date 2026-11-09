import { Badge } from "@propfirm/ui/components/badge";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { PageIntro, PrelaunchNotice, TextLink } from "../components/editorial";

const features = [
  [
    "Simulated trading terminal",
    "A market chart, symbol selection and order ticket bring the trading workflow into one workspace.",
  ],
  [
    "Simulated order execution",
    "Market and pending-order workflows are processed by the platform's execution engine. This is a simulation, without live brokerage execution.",
  ],
  [
    "Position management",
    "Review open positions, close all or part of a position, and manage supported stop-loss and take-profit instructions.",
  ],
  [
    "Risk monitoring",
    "Review account objectives, equity context and configured loss limits. Operational risk and rollover readiness still require launch verification.",
  ],
  [
    "Trader workspace",
    "Account views, closed-trade history and performance analytics keep the evaluation context available alongside trading.",
  ],
  [
    "Evaluation workflow",
    "Track account progress and review status against the purchased rule version. Completing an objective does not promise public access or a payout.",
  ],
] as const;

export function PlatformRoute() {
  return (
    <>
      <PageIntro category="The platform" title="A workspace with a clear point of view.">
        <p>
          Market context, simulated execution, positions and risk. Designed to work together in a
          focused trader experience.
        </p>
      </PageIntro>
      <div className="container">
        <PrelaunchNotice />
      </div>
      <section className="section">
        <div className="container">
          <figure className="platform-preview">
            <figcaption>
              <Badge variant="outline">Illustrative Platform Preview — Under Development</Badge>
              <p>Conceptual layout only. No live prices, customer accounts or trading results.</p>
            </figcaption>
            <div className="preview-toolbar">
              <span>Prop Venturas / Trader workspace</span>
              <span>Simulated environment</span>
            </div>
            <div className="preview-workspace">
              <div className="preview-sidebar">
                <span>Market view</span>
                <span>Order ticket</span>
                <span>Positions</span>
                <span>Account context</span>
              </div>
              <div className="preview-market">
                <span className="section-label">Market context</span>
                <h2>
                  Market context.
                  <br />
                  Room to focus.
                </h2>
                <p>Chart and symbol selection area</p>
                <div className="preview-grid" aria-hidden="true" />
              </div>
              <div className="preview-context">
                <h3>Account objectives</h3>
                <dl>
                  <div>
                    <dt>Evaluation</dt>
                    <dd>One-Step or Two-Step</dd>
                  </div>
                  <div>
                    <dt>Risk limits</dt>
                    <dd>Always in context</dd>
                  </div>
                  <div>
                    <dt>Account state</dt>
                    <dd>Review alongside positions</dd>
                  </div>
                </dl>
                <p className="secondary-copy">
                  Conceptual interface. This is not an interactive trading terminal.
                </p>
              </div>
            </div>
          </figure>
        </div>
      </section>
      <section className="section muted-section">
        <div className="container">
          <div className="section-heading">
            <h2>
              Built into
              <br />
              the product.
            </h2>
            <p>
              These workflows form the product in development. Public availability remains pending.
            </p>
          </div>
          <div className="feature-card-grid">
            {features.map(([title, description]) => (
              <Card key={title}>
                <CardHeader>
                  <CardTitle asChild>
                    <h3>{title}</h3>
                  </CardTitle>
                  <CardDescription>Product in development</CardDescription>
                </CardHeader>
                <CardContent>
                  <p>{description}</p>
                </CardContent>
              </Card>
            ))}
          </div>
          <div className="section-links">
            <TextLink to="/evaluation">Review evaluation rules</TextLink>
            <TextLink to="/analytics">Explore performance analytics</TextLink>
          </div>
        </div>
      </section>
    </>
  );
}
