import { useState } from "react";
import { Link } from "react-router-dom";
import { BRAND_LOADER_REVEAL_DELAY_MS, BrandLoader, TradingHero } from "@propfirm/ui/landing";
import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import { Photo, TextLink } from "../components/editorial";
import { EvaluationRules, EvaluationSelector } from "../components/evaluation-cards";
import { TRADER_REGISTER_URL } from "../data/site";

const TOWERS = {
  src: "/images/hero-towers-1280.webp",
  srcSet: [640, 960, 1280, 1600].map((w) => `/images/hero-towers-${w}.webp ${w}w`).join(", "),
  sizes: "(min-width: 960px) 38vw, 100vw",
} as const;
const KING = {
  src: "/images/hero-king-960.webp",
  srcSet: "/images/hero-king-480.webp 480w, /images/hero-king-960.webp 960w",
  sizes: "(min-width: 960px) 20vw, 60vw",
  objectPosition: "50% 50%",
} as const;

const questions = [
  [
    "How do I get started?",
    "Choose Buy an Account or Create account to open the trader app and register. Plans and weekly fees are listed on this page. Read the Risk disclosure, Website terms and Refund policy before you buy.",
  ],
  [
    "Is this real-money trading?",
    "No. The platform is designed for simulated trading with virtual account balances. Hypothetical results are not a promise of results in real markets.",
  ],
  [
    "What are the One-Step and Two-Step evaluations?",
    "One-Step has one phase with a 12% profit target. Two-Step has two phases, each with a 6% profit target. Both use a 2% daily drawdown limit referenced to verified end-of-day equity, a 4% trailing maximum drawdown without a lock, and an inclusive 35% consistency completion gate. Subscriptions run in 168-hour weeks. This describes the approved product configuration; read the Website terms and Refund policy before you buy.",
  ],
  [
    "Can I ask a question before I buy?",
    "Yes. Use the Contact page to email founder@propventuras.com. You review and send the message in your email app; this site does not store messages or confirm a reply time.",
  ],
  [
    "Are the AI features available?",
    "No. The AI roadmap is planned, not yet live. Proposed integrations explain performance and risk after the event; they do not make real-time execution or risk decisions.",
  ],
] as const;

export function HomeRoute() {
  // The prerendered page always includes the loader and the delayed reveal. The loader removes
  // itself before first paint when it already played this session or reduced motion is set; in
  // that case it reports done almost immediately and the reveal delay is dropped too.
  const [revealDelay, setRevealDelay] = useState(BRAND_LOADER_REVEAL_DELAY_MS);
  const [mountedAt] = useState(() => Date.now());
  return (
    <>
      <BrandLoader
        onDone={() => {
          if (Date.now() - mountedAt < 250) setRevealDelay(0);
        }}
      />
      <TradingHero
        revealDelayMs={revealDelay}
        headline={{ lines: ["To be exceptional,", "you have to be the"], accent: "exception." }}
        description={
          <>
            <p>
              Most traders follow the crowd. The funded few follow a process — patience, precision,
              and respect for risk.
            </p>
            <p className="hero-note">
              Simulated trading with virtual balances. Hypothetical results; no guarantee of
              success. <Link to="/risk-disclosure">Risk disclosure</Link> ·{" "}
              <Link to="/terms">Website terms</Link> · <Link to="/refund">Refund policy</Link>
            </p>
          </>
        }
        primaryAction={{
          label: "Buy an Account",
          render: ({ className, children }) => (
            <a className={className} href={TRADER_REGISTER_URL}>
              {children}
            </a>
          ),
        }}
        secondaryAction={{
          label: "View challenges",
          render: ({ className, children }) => (
            <Link className={className} to="/evaluation">
              {children}
            </Link>
          ),
        }}
        ticker={["Forex", "Gold", "Indices", "Crypto"]}
        towers={TOWERS}
        king={{ ...KING, alt: "" }}
        card={{ tagline: ["Trade like", "a king"] }}
      />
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
              <span>Simulated trading platform</span>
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
                  Meeting an objective is part of a wider account review. Participation and any
                  funded stage follow the published terms.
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
            <p className="preview-caption">Conceptual overview. No customer results shown.</p>
          </div>
        </div>
      </section>
      <div id="evaluations">
        <EvaluationSelector
          eyebrow="Five sizes, two plans"
          heading="Find your starting point."
          description={
            <p>
              Virtual account balances for the One-Step and Two-Step plans. Every size shares the
              same risk parameters; the profit target depends on the plan.
            </p>
          }
        />
      </div>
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
      <section className="section muted-section" id="faq" tabIndex={-1}>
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
