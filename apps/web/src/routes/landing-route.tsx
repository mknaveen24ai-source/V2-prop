import { useState } from "react";
import { ArrowRightIcon, PlusIcon } from "lucide-react";
import { Link } from "react-router-dom";
import {
  BRAND_LOADER_REVEAL_DELAY_MS,
  BRAND_LOADER_SESSION_KEY,
  BrandLoader,
  TradingHero,
} from "@propfirm/ui/landing";
import { LandingCatalog } from "../components/marketing/landing-catalog";
import { useVisitorSession } from "../components/marketing/use-visitor-session";
import { PublicFooter } from "../components/public-footer";
import { PublicHeader } from "../components/public-header";
import { useDocumentMeta } from "../hooks/use-document-meta";
import { policyPath } from "../lib/policy-api";

const steps = [
  ["Choose a program", "Compare the available evaluations and their published rules."],
  ["Trade within clear objectives", "Use the objectives and risk limits attached to your program."],
  [
    "Progress when objectives are met",
    "Follow your evaluation and its account status in your workspace.",
  ],
  ["Manage the funded stage", "Keep account and risk context visible as your status changes."],
] as const;

const principles = [
  ["Clarity", "Understand the objective before the first trade."],
  ["Discipline", "A repeatable process starts with defined rules."],
  ["Control", "Risk context stays visible instead of hidden."],
  ["Progress", "Track your evaluation objective and progress."],
] as const;

const questions = [
  [
    "How does an evaluation work?",
    "Choose an available program, then trade against its published evaluation objective and risk limits. Your account workspace shows the evaluation progress.",
  ],
  [
    "Where can I see the loss limits?",
    "Each account size in the challenge selector shows its daily loss and maximum drawdown limits as returned by the live catalog.",
  ],
  [
    "How do I begin?",
    "Choose an account size, then create a trader account to continue to checkout.",
  ],
  [
    "Where can I review my account progress?",
    "Sign in to the trader workspace to view your challenge, account, and risk context.",
  ],
] as const;

const heroImages = {
  towers: {
    src: "/images/hero-towers-1280.webp",
    srcSet:
      "/images/hero-towers-640.webp 640w, /images/hero-towers-960.webp 960w, /images/hero-towers-1280.webp 1280w, /images/hero-towers-1600.webp 1600w",
    sizes: "(min-width: 960px) 38vw, 100vw",
    alt: "",
    objectPosition: "46% 50%",
  },
  king: {
    src: "/images/hero-king-960.webp",
    srcSet: "/images/hero-king-480.webp 480w, /images/hero-king-960.webp 960w",
    sizes: "(min-width: 960px) 20vw, 60vw",
    alt: "",
  },
} as const;

/**
 * The loader plays once per browser session (kit default). The hero reveal waits for it only when
 * it will actually play, so a skipped loader (reduced motion, already played) never delays content.
 */
function loaderWillPlay(): boolean {
  try {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
    return window.sessionStorage.getItem(BRAND_LOADER_SESSION_KEY) !== "1";
  } catch {
    return true;
  }
}

function SectionLabel({
  number,
  children,
}: {
  readonly number: string;
  readonly children: string;
}) {
  return (
    <p className="landing-kicker">
      <span>{number}</span>
      <span>{children}</span>
    </p>
  );
}

function FaqPreview() {
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  return (
    <div className="landing-faq-list">
      {questions.map(([question, answer], index) => {
        const isOpen = openIndex === index;
        const answerId = "landing-faq-answer-" + index;
        return (
          <div className="landing-faq-item" key={question}>
            <h3>
              <button
                type="button"
                aria-expanded={isOpen}
                aria-controls={answerId}
                onClick={() => setOpenIndex(isOpen ? null : index)}
              >
                <span>{question}</span>
                <PlusIcon aria-hidden="true" className={isOpen ? "is-open" : ""} />
              </button>
            </h3>
            <div id={answerId} hidden={!isOpen} className="landing-faq-answer">
              <p>{answer}</p>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function LandingRoute() {
  useDocumentMeta(
    "Prop Venturas — Fund Traders Further",
    "Choose a weekly Prop Venturas evaluation account with published objectives, clear risk limits, and a focused trader workspace.",
  );
  const signedIn = useVisitorSession();
  const [revealDelayMs] = useState(() => (loaderWillPlay() ? BRAND_LOADER_REVEAL_DELAY_MS : 0));
  const buyTarget = signedIn ? "/app/challenges" : "/register";

  return (
    <div className="landing-page">
      <a className="landing-skip" href="#main-content">
        Skip to content
      </a>
      <BrandLoader />
      <main id="main-content">
        <TradingHero
          header={<PublicHeader signedIn={signedIn} />}
          headline={{
            lines: ["To be exceptional,", "you have to be the"],
            accent: "exception.",
          }}
          description={
            <p>
              Most traders follow the crowd. The funded few follow a process — patience, precision,
              and respect for risk.
            </p>
          }
          primaryAction={{
            label: "Buy an Account",
            render: ({ className, children }) => (
              <Link className={className} to={buyTarget}>
                {children}
              </Link>
            ),
          }}
          secondaryAction={{
            label: "View challenges",
            render: ({ className, children }) => (
              <a className={className} href="#challenges">
                {children}
              </a>
            ),
          }}
          ticker={["Forex", "Gold", "Indices", "Crypto"]}
          towers={heroImages.towers}
          king={heroImages.king}
          revealDelayMs={revealDelayMs}
        />

        <LandingCatalog signedIn={signedIn} />

        <section
          id="how-it-works"
          className="landing-section landing-process"
          aria-labelledby="process-title"
        >
          <div className="landing-container landing-split">
            <div>
              <SectionLabel number="01">The path</SectionLabel>
              <h2 id="process-title" className="landing-heading">
                A structured way forward.
              </h2>
            </div>
            <ol className="landing-step-list">
              {steps.map(([title, description], index) => (
                <li key={title}>
                  <span className="landing-row-number">{String(index + 1).padStart(2, "0")}</span>
                  <div>
                    <h3>{title}</h3>
                    <p>{description}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section
          id="principles"
          className="landing-section landing-principles"
          aria-labelledby="principles-title"
        >
          <div className="landing-container">
            <div className="landing-section-head">
              <SectionLabel number="02">Principles</SectionLabel>
              <h2 id="principles-title" className="landing-heading">
                What we build around.
              </h2>
            </div>
            <div className="landing-principle-grid">
              {principles.map(([title, description], index) => (
                <div key={title}>
                  <span className="landing-row-number">{String(index + 1).padStart(2, "0")}</span>
                  <h3>{title}</h3>
                  <p>{description}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section id="rules" className="landing-section landing-trust" aria-labelledby="trust-title">
          <div className="landing-container landing-split">
            <div>
              <SectionLabel number="03">Transparency</SectionLabel>
              <h2 id="trust-title" className="landing-heading">
                Know the rules before you trade.
              </h2>
            </div>
            <div>
              <p className="landing-section-lead">
                Evaluation targets and loss limits are shown alongside each available account size.
                Review them, and the policies that govern the program, before you buy.
              </p>
              <div className="landing-link-row">
                <a className="landing-text-link" href="#challenges">
                  Review account rules
                  <ArrowRightIcon aria-hidden="true" />
                </a>
                <Link className="landing-text-link" to={policyPath("RISK_DISCLOSURE")}>
                  Risk Disclosure
                  <ArrowRightIcon aria-hidden="true" />
                </Link>
              </div>
            </div>
          </div>
        </section>

        <section id="faq" className="landing-section landing-faq" aria-labelledby="faq-title">
          <div className="landing-container landing-split">
            <div>
              <SectionLabel number="04">Questions</SectionLabel>
              <h2 id="faq-title" className="landing-heading">
                The essentials.
              </h2>
            </div>
            <FaqPreview />
          </div>
        </section>

        <section className="landing-final" aria-labelledby="final-title">
          <div className="landing-container landing-final-content">
            <h2 id="final-title" className="landing-heading">
              Trade with intention.
            </h2>
            <Link className="pv-cta pv-cta--primary" to={buyTarget}>
              <span className="pv-cta__label">Buy an Account</span>
              <span aria-hidden="true" className="pv-cta__chip">
                <ArrowRightIcon className="pv-cta__arrow" strokeWidth={2} />
              </span>
            </Link>
          </div>
        </section>
      </main>
      <PublicFooter />
    </div>
  );
}
