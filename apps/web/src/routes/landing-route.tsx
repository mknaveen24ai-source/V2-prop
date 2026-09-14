import {
  ArrowRightIcon,
  CheckCircle2Icon,
  CircleGaugeIcon,
  FingerprintIcon,
  Layers3Icon,
  LockKeyholeIcon,
  ScanLineIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { Link } from "react-router-dom";
import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import { PipzoraBrand } from "@propfirm/ui/brand";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { ChallengeProducts } from "../components/challenge-products";
import { ContentContainer } from "../components/content-container";
import { HeroPlatformPreview } from "../components/hero-platform-preview";
import { PublicFooter } from "../components/public-footer";
import { PublicHeader } from "../components/public-header";
import { useDocumentMeta } from "../hooks/use-document-meta";

const capabilities = [
  ["Real-time risk", CircleGaugeIcon],
  ["Transparent rules", ScanLineIcon],
  ["Secure account access", LockKeyholeIcon],
  ["Structured challenges", Layers3Icon],
] as const;

const steps = [
  ["Choose a challenge", "Compare the live product catalog and its published rule fields."],
  ["Trade within defined rules", "Work against the risk parameters attached to your challenge."],
  ["Track progress", "Keep phase status, objectives, and account context visible."],
  ["Complete the objective", "Move through the challenge path as each phase is evaluated."],
] as const;

const controlPoints = [
  [
    "Protected sign-in",
    "Trader sessions use secure, cookie-based authentication instead of browser-stored tokens.",
    FingerprintIcon,
  ],
  [
    "Risk visibility",
    "Account rules and monitored risk state are designed to stay separate from presentation logic.",
    ShieldCheckIcon,
  ],
  [
    "Clear account boundary",
    "Public exploration and protected trader access remain distinct paths through the platform.",
    LockKeyholeIcon,
  ],
] as const;

function SectionHeading({
  description,
  title,
}: {
  readonly description: string;
  readonly title: string;
}) {
  return (
    <div className="grid gap-4 md:grid-cols-[minmax(0,0.8fr)_minmax(20rem,1.2fr)] md:items-end">
      <h2 className="text-heading max-w-[15ch]">{title}</h2>
      <p className="text-body max-w-[42rem] text-foreground-secondary md:justify-self-end">
        {description}
      </p>
    </div>
  );
}

export function LandingRoute() {
  useDocumentMeta(
    "PIPZORA — Fund Traders Further",
    "Explore PIPZORA, a prop trading platform for structured trading challenges, clear rules, and risk visibility.",
  );

  return (
    <div className="landing-page min-h-screen overflow-hidden bg-background">
      <a
        href="#main-content"
        className="sr-only rounded-md bg-primary px-4 py-3 text-primary-foreground focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50"
      >
        Skip to content
      </a>
      <PublicHeader />

      <main id="main-content">
        <section className="landing-hero relative">
          <ContentContainer className="grid items-center gap-14 py-16 sm:py-20 lg:grid-cols-[minmax(0,0.88fr)_minmax(28rem,1.12fr)] lg:gap-16 lg:py-24 xl:py-28">
            <div className="landing-intro flex max-w-[46rem] flex-col items-start gap-8">
              <PipzoraBrand decorative size="xl" variant="lockup" />
              <Badge variant="outline">Structured trading challenges</Badge>
              <div className="flex flex-col gap-6">
                <h1 className="text-display max-w-[10ch]">Trade the plan. See every limit.</h1>
                <p className="text-body max-w-[39rem] text-foreground-secondary sm:text-lg sm:leading-8">
                  Choose a structured challenge, trade within defined risk parameters, and keep
                  account progress in view through one secure trader experience.
                </p>
              </div>
              <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row">
                <Button asChild size="lg">
                  <a href="#challenges">
                    Explore challenges
                    <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
                  </a>
                </Button>
                <Button asChild size="lg" variant="outline">
                  <Link to="/login">Open trader workspace</Link>
                </Button>
              </div>
              <p className="max-w-md text-caption text-muted-foreground">
                Challenge availability and rule fields below come directly from the platform API.
              </p>
            </div>

            <HeroPlatformPreview />
          </ContentContainer>
        </section>

        <section
          aria-label="Platform capabilities"
          className="border-y border-border bg-background-secondary"
        >
          <ContentContainer className="grid grid-cols-2 gap-px py-px lg:grid-cols-4">
            {capabilities.map(([label, Icon]) => (
              <div
                key={label}
                className="flex min-h-24 items-center gap-3 bg-background-secondary px-2 py-5 sm:px-5"
              >
                <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-md border border-border bg-surface text-metallic">
                  <Icon className="size-4" aria-hidden="true" />
                </span>
                <span className="text-sm font-semibold leading-5">{label}</span>
              </div>
            ))}
          </ContentContainer>
        </section>

        <section id="how-it-works" className="scroll-mt-20 py-20 sm:py-24 lg:py-32">
          <ContentContainer className="flex flex-col gap-12 lg:gap-16">
            <SectionHeading
              title="A disciplined path from selection to objective."
              description="Each step keeps the challenge, its rule set, and its current state understandable without adding noise to the trading process."
            />
            <ol className="process-grid grid gap-px overflow-hidden rounded-lg border border-border bg-border md:grid-cols-2 xl:grid-cols-4">
              {steps.map(([title, description], index) => (
                <li
                  key={title}
                  className="flex min-h-60 flex-col justify-between gap-8 bg-surface p-6 lg:p-7"
                >
                  <span className="numeric text-sm font-semibold text-metallic">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  <div className="flex flex-col gap-3">
                    <h3 className="text-lg font-semibold tracking-[-0.025em]">{title}</h3>
                    <p className="text-sm leading-6 text-foreground-secondary text-pretty">
                      {description}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </ContentContainer>
        </section>

        <section
          id="platform"
          className="scroll-mt-20 border-y border-border bg-background-secondary py-20 sm:py-24 lg:py-32"
        >
          <ContentContainer className="grid gap-14 lg:grid-cols-[minmax(18rem,0.7fr)_minmax(0,1.3fr)] lg:gap-20">
            <div className="flex flex-col items-start gap-6 lg:sticky lg:top-28 lg:self-start">
              <Badge variant="outline">Platform experience</Badge>
              <h2 className="text-heading max-w-[13ch]">Context before action.</h2>
              <p className="text-body max-w-md text-foreground-secondary">
                The platform direction brings risk, challenge progress, and account state into one
                measured interface—without turning presentation into financial authority.
              </p>
              <Button asChild variant="outline">
                <Link to="/login">
                  Continue to trader access
                  <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
                </Link>
              </Button>
            </div>

            <div className="platform-composition grid gap-4 md:grid-cols-2">
              <Card className="platform-main-card overflow-hidden border-border-strong md:row-span-2">
                <CardHeader>
                  <CardTitle asChild>
                    <h3>Risk visibility</h3>
                  </CardTitle>
                  <CardDescription>
                    Rule context remains visible beside progress—not buried after the fact.
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-1 flex-col justify-between gap-12">
                  <div className="risk-axis relative min-h-64 overflow-hidden rounded-md border border-border bg-background p-5">
                    <div
                      className="absolute inset-y-5 left-1/2 w-px bg-border"
                      aria-hidden="true"
                    />
                    <div className="relative grid h-full min-h-52 grid-rows-3">
                      {["Defined rule", "Current state", "Review point"].map((label, index) => (
                        <div key={label} className="flex items-center justify-between gap-4">
                          <span className="text-caption text-muted-foreground">{label}</span>
                          <span className="relative inline-flex items-center gap-2 text-sm font-semibold">
                            <span
                              className="size-2 rounded-full border border-metallic bg-background"
                              aria-hidden="true"
                            />
                            {index === 0 ? "Published" : index === 1 ? "Visible" : "Structured"}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                  <p className="text-caption text-muted-foreground">
                    Illustrative interface only. Values appear when supplied by an approved account
                    contract.
                  </p>
                </CardContent>
              </Card>

              <Card className="border-border-strong">
                <CardHeader>
                  <CardTitle asChild>
                    <h3>Challenge progress</h3>
                  </CardTitle>
                  <CardDescription>
                    A phase-by-phase view keeps the next objective legible.
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-4">
                  {["Challenge selected", "Trading phase", "Objective review"].map(
                    (label, index) => (
                      <div key={label} className="grid grid-cols-[1.5rem_1fr] items-center gap-3">
                        <span className="inline-flex size-6 items-center justify-center rounded-full border border-border-strong bg-background text-metallic">
                          {index === 0 ? (
                            <CheckCircle2Icon className="size-3" aria-hidden="true" />
                          ) : (
                            <span className="size-1 rounded-full bg-metallic" />
                          )}
                        </span>
                        <span className="text-sm font-medium text-foreground-secondary">
                          {label}
                        </span>
                      </div>
                    ),
                  )}
                </CardContent>
              </Card>

              <Card className="border-border-strong">
                <CardHeader>
                  <CardTitle asChild>
                    <h3>Workspace direction</h3>
                  </CardTitle>
                  <CardDescription>
                    A focused shell for account context and future approved trading surfaces.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-[4rem_1fr] gap-3 rounded-md border border-border bg-background p-3">
                    <div
                      className="flex flex-col gap-2 border-r border-border pr-3"
                      aria-hidden="true"
                    >
                      <span className="h-2 rounded-full bg-metallic" />
                      <span className="h-2 rounded-full bg-border" />
                      <span className="h-2 rounded-full bg-border" />
                    </div>
                    <div className="flex flex-col gap-3" aria-hidden="true">
                      <span className="h-8 rounded-md bg-surface-elevated" />
                      <span className="h-16 rounded-md border border-border bg-background-secondary" />
                    </div>
                  </div>
                </CardContent>
              </Card>
            </div>
          </ContentContainer>
        </section>

        <section id="challenges" className="scroll-mt-20 py-20 sm:py-24 lg:py-32">
          <ContentContainer className="flex flex-col gap-12 lg:gap-16">
            <SectionHeading
              title="Choose from the live challenge catalog."
              description="Only products returned by the public platform API appear here. Prices, account sizes, phase targets, and risk fields are never filled with placeholders."
            />
            <ChallengeProducts />
          </ContentContainer>
        </section>

        <section
          id="support"
          className="scroll-mt-20 border-y border-border bg-background-secondary py-20 sm:py-24 lg:py-32"
        >
          <ContentContainer className="grid gap-14 lg:grid-cols-[minmax(0,1fr)_minmax(22rem,0.72fr)] lg:items-start lg:gap-20">
            <div className="flex flex-col gap-8">
              <div className="flex flex-col gap-5">
                <Badge variant="outline" className="self-start">
                  Security and control
                </Badge>
                <h2 className="text-heading max-w-[15ch]">Designed around clear boundaries.</h2>
                <p className="text-body max-w-[42rem] text-foreground-secondary">
                  Public product discovery, protected sessions, and account monitoring each have a
                  defined role in the platform architecture.
                </p>
              </div>
              <div className="grid gap-6 sm:grid-cols-3">
                {controlPoints.map(([title, description, Icon]) => (
                  <div key={title} className="flex flex-col gap-4">
                    <Icon className="size-5 text-metallic" aria-hidden="true" />
                    <div className="flex flex-col gap-2">
                      <h3 className="text-sm font-semibold">{title}</h3>
                      <p className="text-sm leading-6 text-foreground-secondary text-pretty">
                        {description}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <Card className="border-border-strong">
              <CardHeader>
                <CardTitle asChild>
                  <h3>Need a clear next step?</h3>
                </CardTitle>
                <CardDescription>
                  Review challenge rules first, or use the password recovery flow when account
                  access is the issue.
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <Button asChild>
                  <a href="#challenges">Review challenges</a>
                </Button>
                <Button asChild variant="outline">
                  <Link to="/forgot-password">Recover account access</Link>
                </Button>
              </CardContent>
            </Card>
          </ContentContainer>
        </section>

        <section className="relative py-20 sm:py-24 lg:py-32">
          <ContentContainer>
            <div className="final-cta relative overflow-hidden rounded-xl border border-border-strong bg-surface px-6 py-12 sm:px-10 sm:py-16 lg:px-16">
              <div className="relative z-10 flex max-w-3xl flex-col items-start gap-7">
                <h2 className="text-heading max-w-[15ch]">Start with the rules in view.</h2>
                <p className="text-body max-w-[42rem] text-foreground-secondary">
                  Create a trader account to prepare for a structured challenge, or compare the live
                  catalog before you begin.
                </p>
                <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row">
                  <Button asChild size="lg">
                    <Link to="/register">
                      Create trader account
                      <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
                    </Link>
                  </Button>
                  <Button asChild size="lg" variant="outline">
                    <a href="#challenges">Compare challenges</a>
                  </Button>
                </div>
              </div>
            </div>
          </ContentContainer>
        </section>
      </main>

      <PublicFooter />
    </div>
  );
}
