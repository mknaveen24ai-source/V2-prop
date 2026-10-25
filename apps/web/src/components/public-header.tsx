import { ArrowLeftIcon, ArrowRightIcon, MenuIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { Button, buttonVariants } from "@propfirm/ui/components/button";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@propfirm/ui/components/sheet";
import { cn } from "@propfirm/ui/lib/utils";
import { ThemeToggle } from "@propfirm/ui/theme-toggle";
import { Brand } from "./brand";
import { ContentContainer } from "./content-container";

interface PublicHeaderProps {
  readonly variant?: "landing" | "auth";
}

const publicLinks = [
  ["Programs", "#programs"],
  ["Platform", "#platform"],
  ["Rules", "#rules"],
  ["About", "#about"],
  ["FAQ", "#faq"],
] as const;

export function PublicHeader({ variant = "landing" }: PublicHeaderProps) {
  const isAuth = variant === "auth";

  return (
    <header
      className={
        isAuth ? "sticky top-0 z-40 border-b border-border bg-background" : "landing-header"
      }
    >
      <ContentContainer
        className={cn(
          "flex items-center justify-between gap-3",
          isAuth ? "h-16" : "landing-header-inner",
        )}
      >
        <Brand />

        {isAuth ? null : (
          <nav
            aria-label="Public navigation"
            className="landing-desktop-nav hidden items-center gap-1 lg:flex"
          >
            {publicLinks.map(([label, href]) => (
              <a key={href} className="landing-nav-link" href={href}>
                {label}
              </a>
            ))}
          </nav>
        )}

        <div className="flex items-center gap-1">
          <span className={isAuth ? "" : "landing-theme-control"}>
            <ThemeToggle />
          </span>
          {isAuth ? (
            <Button asChild variant="outline" className="hidden sm:inline-flex">
              <Link to="/">
                <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
                Back home
              </Link>
            </Button>
          ) : (
            <>
              <Link to="/login" className="landing-login hidden sm:inline-flex">
                Log in
              </Link>
              <a href="#programs" className="landing-header-cta hidden sm:inline-flex">
                View Programs <ArrowRightIcon aria-hidden="true" />
              </a>

              <Sheet>
                <SheetTrigger asChild>
                  <Button
                    type="button"
                    size="icon"
                    variant="outline"
                    className="landing-menu-trigger lg:hidden"
                    aria-label="Open navigation"
                  >
                    <MenuIcon aria-hidden="true" />
                  </Button>
                </SheetTrigger>
                <SheetContent>
                  <SheetHeader>
                    <SheetTitle>Navigate Prop Venturas</SheetTitle>
                    <SheetDescription>
                      Explore the platform or continue to secure trader access.
                    </SheetDescription>
                  </SheetHeader>
                  <nav aria-label="Mobile public navigation" className="flex flex-col gap-1 px-5">
                    {publicLinks.map(([label, href]) => (
                      <SheetClose key={href} asChild>
                        <a
                          href={href}
                          className="flex min-h-11 items-center px-3 text-base font-semibold text-foreground-secondary outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {label}
                        </a>
                      </SheetClose>
                    ))}
                  </nav>
                  <SheetFooter>
                    <SheetClose asChild>
                      <Link
                        to="/login"
                        className={cn(buttonVariants({ variant: "outline" }), "w-full")}
                      >
                        Log in
                      </Link>
                    </SheetClose>
                    <SheetClose asChild>
                      <a href="#programs" className={cn(buttonVariants(), "w-full")}>
                        View Programs
                        <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
                      </a>
                    </SheetClose>
                  </SheetFooter>
                </SheetContent>
              </Sheet>
            </>
          )}
        </div>
      </ContentContainer>
    </header>
  );
}
