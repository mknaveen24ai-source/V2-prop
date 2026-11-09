import { Link } from "react-router-dom";
import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import { Photo, TextLink, DevelopmentStatus } from "../components/editorial";
import { EarlyAccessDialog } from "../components/early-access-dialog";
import { EvaluationCards, EvaluationRules } from "../components/evaluation-cards";

const questions = [
  [
    "Is Prop Venturas live?",
    "Prop Venturas is in development. This public website introduces the product; evaluations, account access and checkout are not publicly available here.",
  ],
  [
    "Is this real-money trading?",
    "No. The platform is designed for simulated trading with virtual account balances. Hypothetical results are not a promise of results in real markets.",
  ],
  [
    "What are the One-Step and Two-Step evaluations?",
    "One-Step has one phase with a 12% profit target. Two-Step has two phases, each with a 6% profit target. Both use a 2% daily drawdown limit referenced to verified end-of-day equity, a 4% trailing maximum drawdown without a lock, and an inclusive 35% consistency completion gate. Subscriptions run in 168-hour weeks. This describes the approved product configuration for a platform that is not publicly available; the published Terms govern any purchase.",
  ],
  [
    "How can I request early access?",
    "Choose Request Early Access and open the email draft to founder@propventuras.com. You review and send it in your email app. This site does not save requests or confirm membership of a waitlist.",
  ],
  [
    "Are the AI features available?",
    "No. The AI roadmap is planned, not yet live. Proposed integrations explain performance and risk after the event; they do not make real-time execution or risk decisions.",
  ],
] as const;

export function HomeRoute() {
  return (
    <>
      <section className="hero container">
        <div className="hero-copy">
          <Badge variant="outline">Pre-launch · Simulated trading</Badge>
          <h1>
            Simulated trading.
            <br />
            Built around
            <br />
            clarity.
          </h1>
          <p className="hero-lead">
            Clear objectives. Visible risk. A focused workspace for traders who take their process
            seriously.
          </p>
          <div className="hero-actions">
            <EarlyAccessDialog />
            <TextLink to="/platform">Explore the platform</TextLink>
          </div>
          <p className="hero-note">Under development. Public evaluations are not yet available.</p>
        </div>
        <figure className="hero-figure">
          <Photo
            name="hero"
            alt="Brutalist concrete architecture overlooking an alpine mountain range"
            hero
          />
          <figcaption>A considered perspective.</figcaption>
          <span className="photo-index" aria-hidden="true">
            PV / Perspective
          </span>
        </figure>
      </section>
      <section className="hero-rule-band container" aria-label="Evaluation introduction">
        <div>
          <p className="section-label">Two plans. Clear parameters.</p>
          <TextLink to="/evaluation">Explore evaluation rules</TextLink>
        </div>
        <EvaluationRules summary />
      </section>
      <section className="section">
        <div className="container editorial-grid">
          <div>
            <p className="section-label">The platform</p>
            <h2>
              Space to focus.
              <br />
              Context to act.
            </h2>
            <p>
              Bring the market view, simulated orders, positions and account objectives into one
              considered workspace.
            </p>
            <TextLink to="/platform">Inside the trader workspace</TextLink>
          </div>
          <div>
            <Photo
              name="district"
              alt="Geometric concrete building with repeating windows and terraces"
            />
            <div className="caption-row">
              <span>Structure in every view.</span>
              <span>Platform in development</span>
            </div>
            <ul className="feature-strip">
              <li>Simulated execution</li>
              <li>Position management</li>
              <li>Risk context</li>
            </ul>
          </div>
        </div>
      </section>
      <section className="section muted-section">
        <div className="container editorial-grid">
          <div>
            <p className="section-label">The evaluation model</p>
            <h2>
              A deliberate
              <br />
              path forward.
            </h2>
            <p>
              One-Step or Two-Step. Published objectives and risk limits. Progress reviewed against
              the rules attached to the account.
            </p>
            <TextLink to="/evaluation">Understand the evaluation plans</TextLink>
          </div>
          <ol className="process-list">
            <li>
              <span>01</span>
              <div>
                <h3>Understand the rules</h3>
                <p>
                  Review the target, drawdown limits and consistency requirement before taking a
                  simulated trade.
                </p>
              </div>
            </li>
            <li>
              <span>02</span>
              <div>
                <h3>Build your process</h3>
                <p>
                  Work within the evaluation parameters. Account context and closed-trade history
                  help you review progress.
                </p>
              </div>
            </li>
            <li>
              <span>03</span>
              <div>
                <h3>Review the outcome</h3>
                <p>
                  Meeting an objective is part of a wider account review. Future participation will
                  depend on published terms and availability.
                </p>
              </div>
            </li>
          </ol>
        </div>
      </section>
      <section className="section">
        <div className="container photo-editorial">
          <Photo name="stairs" alt="Precise angular concrete stairs rising through a building" />
          <div>
            <p className="section-label">Risk management</p>
            <h2>
              Discipline starts
              <br />
              with a boundary.
            </h2>
            <p>
              The evaluation design pairs a daily loss limit with a trailing maximum drawdown. Risk
              context belongs beside your account progress.
            </p>
            <p className="secondary-copy">
              The daily loss reference and day-boundary handling remain subject to launch
              verification.
            </p>
            <TextLink to="/risk-disclosure">Read the risk disclosure</TextLink>
          </div>
        </div>
      </section>
      <section className="section analytics-section">
        <div className="container editorial-grid">
          <div>
            <p className="section-label">Trader analytics</p>
            <h2>
              Review the trade.
              <br />
              Understand the pattern.
            </h2>
            <p>
              Closed-trade performance gives you a clearer view of your process, with net PnL, win
              rate, profit factor and daily results.
            </p>
            <TextLink to="/analytics">Explore trader analytics</TextLink>
          </div>
          <div className="analytics-outline">
            <p className="section-label">A view of the analytical workspace</p>
            <dl>
              <div>
                <dt>Performance</dt>
                <dd>Net PnL · Win rate · Profit factor</dd>
              </div>
              <div>
                <dt>Patterns</dt>
                <dd>Daily PnL · Symbol performance</dd>
              </div>
              <div>
                <dt>Context</dt>
                <dd>Long / short · Trading history</dd>
              </div>
            </dl>
            <p className="preview-caption">
              Conceptual overview — under development. No customer results shown.
            </p>
          </div>
        </div>
      </section>
      <section className="section" id="evaluations">
        <div className="container">
          <div className="section-heading">
            <div>
              <p className="section-label">Five sizes, two plans</p>
              <h2>
                Find your
                <br />
                starting point.
              </h2>
            </div>
            <p>
              Virtual account balances for the One-Step and Two-Step plans. Every tier shares the
              same risk parameters; the profit target depends on the plan.
              <br />
              <strong>Pre-launch — not publicly available.</strong>
            </p>
          </div>
          <EvaluationCards />
          <p className="catalog-footnote">
            Approved product configuration; availability is pre-launch. Email requests do not
            reserve or purchase an evaluation.
          </p>
        </div>
      </section>
      <DevelopmentStatus />
      <section className="section">
        <div className="container editorial-grid">
          <div>
            <p className="section-label">AI roadmap</p>
            <h2>
              More context.
              <br />
              Considered assistance.
            </h2>
          </div>
          <div className="body-stack">
            <Badge variant="outline">PLANNED — NOT YET LIVE</Badge>
            <p>
              Proposed Claude API integrations could turn post-trade data into readable summaries,
              risk explanations and behavior insights.
            </p>
            <p>
              Execution and risk decisions remain with the platform. AI assistance is an explanatory
              layer in the roadmap.
            </p>
            <TextLink to="/ai-roadmap">View the five proposed integrations</TextLink>
          </div>
        </div>
      </section>
      <section className="section muted-section">
        <div className="container editorial-grid">
          <div>
            <p className="section-label">Questions, answered</p>
            <h2>
              Start with
              <br />
              the essentials.
            </h2>
            <Button asChild variant="outline">
              <Link to="/contact">Ask a question</Link>
            </Button>
          </div>
          <div className="faq-list">
            {questions.map(([question, answer]) => (
              <details key={question}>
                <summary>
                  <h3>{question}</h3>
                  <span aria-hidden="true">+</span>
                </summary>
                <p>{answer}</p>
              </details>
            ))}
          </div>
        </div>
      </section>
    </>
  );
}
