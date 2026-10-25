import type { ReactNode } from "react";
import { CheckIcon, LockKeyholeIcon, ShieldCheckIcon } from "lucide-react";
import { Badge } from "@propfirm/ui/components/badge";
import { PropVenturasBrand } from "@propfirm/ui/brand";
import { PublicHeader } from "./public-header";

interface PublicAuthLayoutProps {
  readonly children: ReactNode;
  readonly description: string;
  readonly footer?: ReactNode;
  readonly title: string;
}

const accessSteps = [
  ["Identity", "Your account details stay on the secure sign-in path."],
  ["Session", "Authentication is carried by protected browser cookies."],
  ["Workspace", "Successful sign-in continues to the trader workspace."],
] as const;

export function PublicAuthLayout({ children, description, footer, title }: PublicAuthLayoutProps) {
  return (
    <div className="auth-page min-h-screen bg-background">
      <a
        href="#auth-content"
        className="sr-only rounded-md bg-primary px-4 py-3 text-primary-foreground focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50"
      >
        Skip to form
      </a>
      <PublicHeader variant="auth" />
      <main
        id="auth-content"
        className="mx-auto grid min-h-[calc(100vh-4rem)] w-full max-w-[120rem] lg:grid-cols-[minmax(0,0.92fr)_minmax(30rem,1.08fr)]"
      >
        <section className="flex items-center px-5 py-12 sm:px-8 lg:px-12 lg:py-16 xl:px-20">
          <div className="mx-auto flex w-full max-w-[31rem] flex-col gap-8">
            <div className="flex flex-col items-start gap-4">
              <Badge variant="outline">Trader access</Badge>
              <div className="flex flex-col gap-3">
                <h1 className="text-heading max-w-[14ch]">{title}</h1>
                <p className="text-body max-w-[31rem] text-foreground-secondary">{description}</p>
              </div>
            </div>
            {children}
            {footer === undefined ? null : (
              <div className="text-sm leading-6 text-muted-foreground">{footer}</div>
            )}
          </div>
        </section>

        <aside
          aria-label="Secure account access overview"
          className="auth-context relative hidden overflow-hidden border-l border-border lg:flex lg:items-center lg:px-12 lg:py-16 xl:px-20"
        >
          <div className="relative z-10 mx-auto flex w-full max-w-[38rem] flex-col gap-12">
            <PropVenturasBrand decorative size="lg" variant="lockup" />

            <div className="flex items-center gap-3 text-foreground-secondary">
              <span className="inline-flex size-10 items-center justify-center rounded-md border border-border-strong bg-surface text-metallic">
                <LockKeyholeIcon className="size-4" aria-hidden="true" />
              </span>
              <span className="text-sm font-semibold">Protected account entry</span>
            </div>

            <div className="flex max-w-xl flex-col gap-4">
              <h2 className="text-[clamp(2rem,4vw,4.5rem)] font-semibold leading-[0.98] tracking-[-0.05em] text-balance">
                One secure path into your trading workspace.
              </h2>
              <p className="max-w-[34rem] text-base leading-7 text-foreground-secondary text-pretty">
                Focused forms, clear feedback, and a session boundary designed around protected
                browser access.
              </p>
            </div>

            <div className="auth-rail relative flex flex-col gap-1 pl-10">
              {accessSteps.map(([label, copy], index) => (
                <div
                  key={label}
                  className="auth-rail-step relative grid grid-cols-[6rem_1fr] gap-4 py-4"
                >
                  <span className="text-sm font-semibold text-foreground">{label}</span>
                  <span className="text-sm leading-6 text-foreground-secondary">{copy}</span>
                  <span className="auth-rail-marker absolute -left-10 top-4 inline-flex size-6 items-center justify-center rounded-full border border-border-strong bg-background-secondary text-metallic">
                    {index === 2 ? (
                      <ShieldCheckIcon className="size-3" aria-hidden="true" />
                    ) : (
                      <CheckIcon className="size-3" aria-hidden="true" />
                    )}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </aside>
      </main>
    </div>
  );
}
