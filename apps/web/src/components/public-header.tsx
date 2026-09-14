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
  ["Challenges", "#challenges"],
  ["Platform", "#platform"],
  ["How it works", "#how-it-works"],
  ["Support", "#support"],
] as const;

export function PublicHeader({ variant = "landing" }: PublicHeaderProps) {
  const isAuth = variant === "auth";

  return (
    <header className="sticky top-0 z-40 border-b border-border bg-background">
      <ContentContainer className="flex h-16 items-center justify-between gap-3">
        <Brand />

        {isAuth ? null : (
          <nav aria-label="Public navigation" className="hidden items-center gap-1 lg:flex">
            {publicLinks.map(([label, href]) => (
              <Button key={href} asChild variant="ghost" size="sm">
                <a href={href}>{label}</a>
              </Button>
            ))}
          </nav>
        )}

        <div className="flex items-center gap-1">
          <ThemeToggle />
          {isAuth ? (
            <Button asChild variant="outline" className="hidden sm:inline-flex">
              <Link to="/">
                <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
                Back home
              </Link>
            </Button>
          ) : (
            <>
              <Button asChild variant="ghost" className="hidden sm:inline-flex">
                <Link to="/login">Log in</Link>
              </Button>
              <Button asChild className="hidden sm:inline-flex">
                <Link to="/register">
                  Get started
                  <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
                </Link>
              </Button>

              <Sheet>
                <SheetTrigger asChild>
                  <Button
                    type="button"
                    size="icon"
                    variant="outline"
                    className="lg:hidden"
                    aria-label="Open navigation"
                  >
                    <MenuIcon aria-hidden="true" />
                  </Button>
                </SheetTrigger>
                <SheetContent>
                  <SheetHeader>
                    <SheetTitle>Navigate PropFirm</SheetTitle>
                    <SheetDescription>
                      Explore the platform or continue to secure trader access.
                    </SheetDescription>
                  </SheetHeader>
                  <nav aria-label="Mobile public navigation" className="flex flex-col gap-1 px-5">
                    {publicLinks.map(([label, href]) => (
                      <SheetClose key={href} asChild>
                        <a
                          href={href}
                          className="flex min-h-11 items-center rounded-md px-3 text-sm font-semibold text-foreground-secondary outline-none transition-[color,background-color] duration-150 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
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
                      <Link to="/register" className={cn(buttonVariants(), "w-full")}>
                        Get started
                        <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
                      </Link>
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
