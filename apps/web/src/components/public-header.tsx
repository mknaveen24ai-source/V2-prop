import { ArrowLeftIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { LandingNav, type LandingNavItem } from "@propfirm/ui/landing";
import { cn } from "@propfirm/ui/lib/utils";
import { ThemeToggle } from "@propfirm/ui/theme-toggle";
import { policyPath } from "../lib/policy-api";
import { Brand } from "./brand";
import { ContentContainer } from "./content-container";

interface PublicHeaderProps {
  readonly variant?: "landing" | "auth";
  /** Landing only: a visitor with a trader session goes to the workspace instead of /register. */
  readonly signedIn?: boolean;
}

/**
 * Landing navigation. Every target exists: Home and the in-page anchors live on the landing
 * itself, Payouts opens the public payout policy, and Sign in opens the login route.
 */
const landingNavItems: readonly LandingNavItem[] = [
  { label: "Home", href: "/", active: true },
  { label: "Challenges", href: "#challenges" },
  { label: "Payouts", href: policyPath("PAYOUT") },
  { label: "Rules", href: "#rules" },
  { label: "FAQ", href: "#faq" },
  { label: "Sign in", href: "/login" },
];

function isRoute(href: string): boolean {
  return href.startsWith("/");
}

export function PublicHeader({ variant = "landing", signedIn = false }: PublicHeaderProps) {
  if (variant === "auth") {
    return (
      <header className="sticky top-0 z-40 border-b border-border bg-background">
        <ContentContainer className={cn("flex h-16 items-center justify-between gap-3")}>
          <Brand />
          <div className="flex items-center gap-1">
            <ThemeToggle />
            <Button asChild variant="outline" className="hidden sm:inline-flex">
              <Link to="/">
                <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
                Back home
              </Link>
            </Button>
          </div>
        </ContentContainer>
      </header>
    );
  }

  return (
    <LandingNav
      className="landing-nav"
      ariaLabel="Public navigation"
      logo={<Brand size="sm" />}
      items={landingNavItems}
      renderLink={(item, props) =>
        isRoute(item.href) ? (
          <Link {...props} to={item.href}>
            {props.children}
          </Link>
        ) : (
          <a {...props} href={item.href}>
            {props.children}
          </a>
        )
      }
      action={{
        label: signedIn ? "Dashboard" : "Create account",
        render: ({ className, children }) => (
          <Link className={className} to={signedIn ? "/app" : "/register"}>
            {children}
          </Link>
        ),
      }}
    />
  );
}
