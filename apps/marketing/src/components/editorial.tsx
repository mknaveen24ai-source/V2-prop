import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ArrowRightIcon, ArrowUpRightIcon } from "lucide-react";
import { Badge } from "@propfirm/ui/components/badge";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { cn } from "@propfirm/ui/lib/utils";
import { TRADER_REGISTER_URL } from "../data/site";

export function PageIntro({
  category,
  title,
  children,
}: {
  readonly category: string;
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="page-intro container">
      <p className="section-label">{category}</p>
      <h1>{title}</h1>
      <div className="page-lead">{children}</div>
    </section>
  );
}

export function TextLink({ to, children }: { readonly to: string; readonly children: ReactNode }) {
  return (
    <Link className="text-link" to={to}>
      {children}
      <ArrowUpRightIcon aria-hidden="true" />
    </Link>
  );
}

export function Photo({
  name,
  alt,
  hero = false,
  className,
}: {
  readonly name: "hero" | "alpine" | "stairs" | "district" | "water";
  readonly alt: string;
  readonly hero?: boolean;
  readonly className?: string;
}) {
  return (
    <img
      className={cn("editorial-photo", className)}
      src={`/images/${name}-1280.webp`}
      srcSet={[640, 960, 1280, 1600]
        .map((width) => `/images/${name}-${width}.webp ${width}w`)
        .join(", ")}
      sizes="(max-width: 767px) calc(100vw - 2.5rem), (max-width: 1456px) 55vw, 736px"
      width="1672"
      height="941"
      alt={alt}
      loading={hero ? "eager" : "lazy"}
      fetchPriority={hero ? "high" : "auto"}
      decoding="async"
    />
  );
}

export function ContactCta() {
  return (
    <section className="contact-cta">
      <div className="container cta-grid">
        <div>
          <p className="section-label">Ready when you are</p>
          <h2>
            Take the next
            <br />
            step with a plan.
          </h2>
          <p>Choose an evaluation size, review the published rules and open your account.</p>
        </div>
        <div className="cta-action">
          <a className="pv-cta pv-cta--primary" href={TRADER_REGISTER_URL}>
            <span className="pv-cta__label">Buy an Account</span>
            <span aria-hidden="true" className="pv-cta__chip">
              <ArrowRightIcon className="pv-cta__arrow" strokeWidth={2} />
            </span>
          </a>
          <TextLink to="/contact">Contact Prop Venturas</TextLink>
          <p className="secondary-copy">
            Simulated trading with virtual balances. Hypothetical results are not a promise of
            results in real markets.
          </p>
        </div>
      </div>
    </section>
  );
}

export function PrelaunchNotice() {
  return (
    <Alert className="notice" role="note">
      <AlertTitle>Pre-launch — not publicly available</AlertTitle>
      <AlertDescription>
        The product is under development. This website is an introduction; it does not offer account
        access, evaluation purchases or live trading.
      </AlertDescription>
    </Alert>
  );
}

export function LegalNotice() {
  return (
    <Alert className="notice" role="note">
      <AlertTitle>Draft — founder and legal confirmation required before publication</AlertTitle>
      <AlertDescription>
        <strong>DRAFT — REQUIRES LEGAL REVIEW.</strong> This notice describes the current static
        website. Operator details, hosting practices and any future commercial terms must be
        confirmed before public release.
      </AlertDescription>
    </Alert>
  );
}

export function DevelopmentStatus() {
  return (
    <section className="section muted-section">
      <div className="container editorial-grid">
        <div>
          <p className="section-label">Where we are</p>
          <h2>
            A product in
            <br />
            development.
          </h2>
          <p>Clear about the work today. Careful about the promises tomorrow.</p>
        </div>
        <div className="status-list">
          <div>
            <Badge variant="outline">In development</Badge>
            <h3>Platform & analytics</h3>
            <p>
              Simulated order and position workflows, account risk context and closed-trade
              analytics are part of the product in development. Public access has not launched.
            </p>
          </div>
          <div>
            <Badge variant="outline">Launch verification pending</Badge>
            <h3>Evaluation operations</h3>
            <p>
              Current One-Step and Two-Step rules are documented. Daily drawdown rollover, news-data
              coverage and operational readiness still require launch verification.
            </p>
          </div>
          <div>
            <Badge variant="outline">Planned — not yet live</Badge>
            <h3>AI-assisted explanations</h3>
            <p>
              Proposed post-trade summaries and support assistance.{" "}
              <Link className="inline-link" to="/ai-roadmap">
                Read the AI roadmap
              </Link>
              .
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

export function LegalContents({
  label,
  sections,
}: {
  readonly label: string;
  readonly sections: ReadonlyArray<{ readonly id: string; readonly label: string }>;
}) {
  return (
    <nav className="legal-contents" aria-label={label}>
      <p>On this page</p>
      <ul>
        {sections.map((section) => (
          <li key={section.id}>
            <a href={`#${section.id}`}>{section.label}</a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
