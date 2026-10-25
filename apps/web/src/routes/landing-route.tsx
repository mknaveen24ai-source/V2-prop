import { useState } from "react";
import { ArrowRightIcon, PlusIcon } from "lucide-react";
import { ChallengeProducts } from "../components/challenge-products";
import { LandingImage } from "../components/marketing/landing-image";
import { PublicFooter } from "../components/public-footer";
import { PublicHeader } from "../components/public-header";
import { useDocumentMeta } from "../hooks/use-document-meta";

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
    "Each available program below shows its daily loss and maximum drawdown limits as returned by the live catalog.",
  ],
  [
    "How do I begin?",
    "Review the live programs and their rules, then create a trader account to continue to the challenge catalog.",
  ],
  [
    "Where can I review my account progress?",
    "Sign in to the trader workspace to view your challenge, account, and risk context.",
  ],
] as const;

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

function ArrowLink({ href, children }: { readonly href: string; readonly children: string }) {
  return (
    <a className="landing-text-link" href={href}>
      {children}
      <ArrowRightIcon aria-hidden="true" />
    </a>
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
    "Prop Venturas — A Higher Standard for Traders",
    "Explore Prop Venturas trading programs with clear objectives, published risk limits, and a focused trader workspace.",
  );
  return (
    <div className="landing-page">
      <a className="landing-skip" href="#main-content">
        Skip to content
      </a>
      <PublicHeader />
      <main id="main-content">
        <section className="landing-hero" aria-labelledby="landing-hero-title">
          <div className="landing-container landing-hero-grid">
            <div className="landing-hero-copy">
              <SectionLabel number="01 / 10">Prop Venturas trading programs</SectionLabel>
              <h1 id="landing-hero-title" className="landing-hero-title">
                <span>A HIGHER</span>
                <span>STANDARD</span>
                <span>
                  FOR <em>TRADERS.</em>
                </span>
              </h1>
              <p className="landing-lead">
                A trading program designed for disciplined traders who want clear objectives,
                professional tools and a structured path to progress.
              </p>
              <div className="landing-hero-actions">
                <a className="landing-primary-cta" href="#programs">
                  View Programs <ArrowRightIcon aria-hidden="true" />
                </a>
                <ArrowLink href="#platform">Explore Platform</ArrowLink>
              </div>
              <p className="landing-hero-meta">DISCIPLINE / EXECUTION / PROGRESS</p>
            </div>
            <figure className="landing-hero-photo">
              <LandingImage
                name="hero"
                alt="Brutalist concrete architecture overlooking an alpine mountain range"
                sizes="(max-width: 767px) 100vw, (max-width: 1199px) 54vw, 58vw"
                loading="eager"
                fetchPriority="high"
              />
              <figcaption>ARCHITECTURE / ALTITUDE / FOCUS</figcaption>
            </figure>
          </div>
        </section>

        <section
          className="landing-section landing-positioning"
          aria-labelledby="positioning-title"
        >
          <div className="landing-container landing-positioning-grid">
            <SectionLabel number="02 / 10">Our point of view</SectionLabel>
            <div>
              <h2 id="positioning-title" className="landing-display">
                BUILT AROUND
                <br />
                CLARITY.
                <br />
                <span>NOT NOISE.</span>
              </h2>
              <p className="landing-section-lead">
                Rules should be understandable. Progress should be visible. The product should stay
                out of the trader&apos;s way.
              </p>
            </div>
          </div>
        </section>

        <section
          id="how-it-works"
          className="landing-section landing-process"
          aria-labelledby="process-title"
        >
          <div className="landing-container">
            <div className="landing-heading-row">
              <SectionLabel number="03 / 10">The path</SectionLabel>
              <h2 id="process-title" className="landing-heading">
                A STRUCTURED
                <br />
                WAY FORWARD.
              </h2>
            </div>
            <div className="landing-process-grid">
              <div className="landing-process-image">
                <LandingImage
                  name="stairs"
                  alt="Angular concrete stairs rising through a brutalist building"
                  sizes="(max-width: 767px) 100vw, 43vw"
                />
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
          </div>
        </section>

        <section
          id="platform"
          className="landing-section landing-platform"
          aria-labelledby="platform-title"
        >
          <div className="landing-container">
            <div className="landing-platform-intro">
              <SectionLabel number="04 / 10">Trading experience</SectionLabel>
              <h2 id="platform-title" className="landing-display">
                TRADING,
                <br />
                WITHOUT THE
                <br />
                DISTRACTION.
              </h2>
              <p className="landing-section-lead">
                A focused workspace for markets, execution, account objectives and performance
                context.
              </p>
            </div>
            <div className="landing-platform-image">
              <LandingImage
                name="workspace"
                alt="Dark trading workspace with multiple monitors"
                sizes="(max-width: 767px) 100vw, 90vw"
              />
              <p>ATMOSPHERE / TRADING WORKSPACE</p>
            </div>
            <ul className="landing-feature-list" aria-label="Workspace areas">
              {["Market view", "Execution", "Account objectives", "Performance context"].map(
                (feature, index) => (
                  <li key={feature}>
                    <span>{String(index + 1).padStart(2, "0")}</span>
                    {feature}
                  </li>
                ),
              )}
            </ul>
          </div>
        </section>

        <section
          id="programs"
          className="landing-section landing-programs"
          aria-labelledby="programs-title"
        >
          <div className="landing-container">
            <div className="landing-heading-row">
              <SectionLabel number="05 / 10">Programs</SectionLabel>
              <div>
                <h2
                  id="programs-title"
                  aria-label="Find your starting point."
                  className="landing-heading"
                >
                  FIND YOUR
                  <br />
                  STARTING POINT.
                </h2>
                <p className="landing-section-lead">
                  Compare current evaluation options and the rules attached to each program.
                </p>
              </div>
            </div>
            <ChallengeProducts />
          </div>
        </section>

        <section className="landing-alpine" aria-labelledby="alpine-title">
          <LandingImage
            name="alpine"
            alt="Snow-covered alpine mountain peaks under a dark sky"
            sizes="100vw"
          />
          <div className="landing-container landing-alpine-content">
            <SectionLabel number="06 / 10">The long view</SectionLabel>
            <h2 id="alpine-title" className="landing-display">
              DISCIPLINE
              <br />
              COMPOUNDS.
            </h2>
          </div>
        </section>

        <section
          id="about"
          className="landing-section landing-principles"
          aria-labelledby="principles-title"
        >
          <div className="landing-container">
            <div className="landing-heading-row">
              <SectionLabel number="07 / 10">Principles</SectionLabel>
              <h2 id="principles-title" className="landing-heading">
                WHAT WE
                <br />
                BUILD AROUND.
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
          <div className="landing-container landing-trust-grid">
            <div className="landing-trust-copy">
              <SectionLabel number="08 / 10">Transparency</SectionLabel>
              <h2 id="trust-title" className="landing-heading">
                KNOW THE RULES
                <br />
                BEFORE YOU TRADE.
              </h2>
              <p className="landing-section-lead">
                Evaluation targets and loss limits are shown alongside each available evaluation.
                Review them before choosing a program.
              </p>
              <ArrowLink href="#programs">Review program rules</ArrowLink>
            </div>
            <LandingImage
              name="district"
              alt="Geometric facades of modern financial district buildings"
              sizes="(max-width: 767px) 100vw, 48vw"
            />
          </div>
        </section>

        <section id="faq" className="landing-section landing-faq" aria-labelledby="faq-title">
          <div className="landing-container landing-faq-grid">
            <div>
              <SectionLabel number="09 / 10">Questions</SectionLabel>
              <h2 id="faq-title" className="landing-heading">
                THE ESSENTIALS.
              </h2>
            </div>
            <FaqPreview />
          </div>
        </section>

        <section className="landing-final" aria-labelledby="final-title">
          <LandingImage name="water" alt="" sizes="100vw" />
          <div className="landing-container landing-final-content">
            <SectionLabel number="10 / 10">Begin with purpose</SectionLabel>
            <h2 id="final-title" className="landing-display">
              TRADE WITH
              <br />
              INTENTION.
            </h2>
            <a className="landing-primary-cta" href="#programs">
              View Programs <ArrowRightIcon aria-hidden="true" />
            </a>
          </div>
        </section>
      </main>
      <PublicFooter />
    </div>
  );
}
