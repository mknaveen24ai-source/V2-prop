import {
  ChartColumnIcon,
  CircleUserRoundIcon,
  GaugeIcon,
  HeadphonesIcon,
  HistoryIcon,
  MenuIcon,
  LandmarkIcon,
  PanelLeftIcon,
  ShoppingBasketIcon,
  ShieldCheckIcon,
  ShieldUserIcon,
  TrophyIcon,
  WalletCardsIcon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type MouseEvent,
  type ReactNode,
} from "react";
import { Link, useLocation } from "react-router-dom";
import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import { Separator } from "@propfirm/ui/components/separator";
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
import { ThemeToggle } from "@propfirm/ui/theme-toggle";
import { cn } from "@propfirm/ui/lib/utils";
import { Brand } from "./brand";

interface AppShellTrader {
  readonly displayNumber: string;
  readonly email: string;
  readonly name: string | null;
  readonly status: string;
}

interface AppShellProps {
  readonly children: ReactNode;
  readonly trader?: AppShellTrader;
  readonly accountContext?: ReactNode;
  readonly sectionLabel?: string;
}

interface NavigationItem {
  readonly label: string;
  readonly icon: ComponentType<{ readonly "aria-hidden"?: boolean }>;
  readonly to?: string;
}

const navigationItems: readonly NavigationItem[] = [
  { label: "Dashboard", icon: GaugeIcon, to: "/app" },
  { label: "Challenges", icon: TrophyIcon, to: "/app/challenges" },
  { label: "Competitions", icon: TrophyIcon, to: "/app/competitions" },
  { label: "Subscriptions", icon: ShoppingBasketIcon, to: "/app/subscriptions" },
  { label: "Affiliates", icon: ShoppingBasketIcon, to: "/app/affiliates" },
  { label: "Trading", icon: PanelLeftIcon, to: "/app/trading" },
  { label: "Trade History", icon: HistoryIcon, to: "/app/trade-history" },
  { label: "Analytics", icon: ChartColumnIcon, to: "/app/analytics" },
  { label: "KYC", icon: ShieldUserIcon, to: "/app/kyc" },
  { label: "Funded", icon: LandmarkIcon, to: "/app/funded" },
  { label: "Payouts", icon: WalletCardsIcon, to: "/app/payouts" },
  { label: "Profile", icon: CircleUserRoundIcon, to: "/app/profile" },
  { label: "Security", icon: ShieldCheckIcon, to: "/app/profile/security" },
  { label: "Support", icon: HeadphonesIcon, to: "/app/support" },
];

const navigationLinkClasses =
  "flex min-h-11 items-center gap-3 rounded-md px-3 text-sm font-medium outline-none transition-[color,background-color] duration-150 focus-visible:ring-2 focus-visible:ring-ring";

const desktopNavigationQuery = "(min-width: 64rem)";
const desktopNavigationId = "trader-desktop-navigation";
const mobileNavigationId = "trader-mobile-navigation";

function isDesktopViewport(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(desktopNavigationQuery).matches
  );
}

function Navigation({
  mobile = false,
  pathname,
}: {
  readonly mobile?: boolean;
  readonly pathname: string;
}) {
  return (
    <nav aria-label={mobile ? "Mobile trader navigation" : "Trader navigation"}>
      <ul className="flex flex-col gap-1">
        {navigationItems.map((item) => {
          const Icon = item.icon;
          const current =
            item.label === "Dashboard"
              ? pathname === "/app"
              : item.label === "Challenges"
                ? pathname.startsWith("/app/challenges") || pathname.startsWith("/app/checkouts")
                : item.label === "Competitions"
                  ? pathname.startsWith("/app/competitions")
                  : item.label === "Subscriptions"
                    ? pathname.startsWith("/app/subscriptions") ||
                      pathname.startsWith("/app/billing")
                    : item.label === "Affiliates"
                      ? pathname.startsWith("/app/affiliates")
                      : item.label === "Trading"
                        ? pathname.startsWith("/app/trading")
                        : item.label === "Trade History"
                          ? pathname.startsWith("/app/trade-history")
                          : item.label === "Analytics"
                            ? pathname === "/app/analytics"
                            : item.label === "KYC"
                              ? pathname.startsWith("/app/kyc")
                              : item.label === "Funded"
                                ? pathname.startsWith("/app/funded")
                                : item.label === "Payouts"
                                  ? pathname.startsWith("/app/payouts")
                                  : item.label === "Profile"
                                    ? pathname === "/app/profile"
                                    : item.label === "Security"
                                      ? pathname.startsWith("/app/profile/security")
                                      : item.label === "Support"
                                        ? pathname.startsWith("/app/support")
                                        : false;
          return (
            <li key={item.label}>
              {item.to === undefined ? (
                <span
                  aria-disabled="true"
                  className="flex min-h-11 items-center gap-3 rounded-md px-3 text-sm font-medium text-muted-foreground"
                >
                  <Icon aria-hidden={true} />
                  <span className="flex-1">{item.label}</span>
                  <span className="text-[0.6875rem] font-medium">Unavailable</span>
                </span>
              ) : mobile ? (
                <SheetClose asChild>
                  <Link
                    to={item.to}
                    aria-current={current ? "page" : undefined}
                    className={cn(
                      navigationLinkClasses,
                      current
                        ? "bg-accent font-semibold text-foreground"
                        : "text-foreground-secondary hover:bg-accent hover:text-foreground",
                    )}
                  >
                    <Icon aria-hidden={true} />
                    {item.label}
                  </Link>
                </SheetClose>
              ) : (
                <Link
                  to={item.to}
                  aria-current={current ? "page" : undefined}
                  className={cn(
                    navigationLinkClasses,
                    current
                      ? "bg-accent font-semibold text-foreground"
                      : "text-foreground-secondary hover:bg-accent hover:text-foreground",
                  )}
                >
                  <Icon aria-hidden={true} />
                  {item.label}
                </Link>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function TraderIdentity({
  trader,
  compact = false,
}: {
  trader: AppShellTrader;
  compact?: boolean;
}) {
  return (
    <div className="flex min-w-0 items-center gap-3" aria-label="Signed-in trader">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-background-secondary text-foreground-secondary">
        <CircleUserRoundIcon aria-hidden="true" />
      </span>
      <span className={compact ? "min-w-0" : "hidden min-w-0 sm:block"}>
        <span className="block truncate text-sm font-semibold">
          {trader.name ?? `Trader ${trader.displayNumber}`}
        </span>
        <span className="block max-w-56 truncate text-caption text-muted-foreground">
          <bdi>{trader.email}</bdi>
        </span>
      </span>
    </div>
  );
}

export function AppShell({
  children,
  trader,
  accountContext,
  sectionLabel = "Authenticated account overview",
}: AppShellProps) {
  const { pathname } = useLocation();
  const mainContent = useRef<HTMLElement>(null);
  const [isDesktop, setIsDesktop] = useState(isDesktopViewport);
  const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(false);
  const [mobileNavigationOpen, setMobileNavigationOpen] = useState(false);
  const desktopNavigationVisible = isDesktop && desktopSidebarOpen;
  const navigationOpen = isDesktop ? desktopSidebarOpen : mobileNavigationOpen;

  useLayoutEffect(() => {
    const root = document.documentElement;
    const previousScope = root.dataset["propVenturasThemeScope"];
    root.dataset["propVenturasThemeScope"] = "trader";

    return () => {
      if (root.dataset["propVenturasThemeScope"] !== "trader") return;
      if (previousScope === undefined) {
        delete root.dataset["propVenturasThemeScope"];
      } else {
        root.dataset["propVenturasThemeScope"] = previousScope;
      }
    };
  }, []);

  useEffect(() => {
    mainContent.current?.focus({ preventScroll: true });
  }, [pathname]);

  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mediaQuery = window.matchMedia(desktopNavigationQuery);
    const synchronizeNavigationMode = () => {
      const desktop = mediaQuery.matches;
      setIsDesktop(desktop);
      if (desktop) setMobileNavigationOpen(false);
      else setDesktopSidebarOpen(false);
    };

    synchronizeNavigationMode();
    mediaQuery.addEventListener("change", synchronizeNavigationMode);
    return () => mediaQuery.removeEventListener("change", synchronizeNavigationMode);
  }, []);

  function handleNavigationToggle(event: MouseEvent<HTMLButtonElement>) {
    if (!isDesktop) return;
    event.preventDefault();
    setDesktopSidebarOpen((open) => !open);
  }

  return (
    <Sheet open={mobileNavigationOpen} onOpenChange={setMobileNavigationOpen}>
      <div
        className={cn(
          "glass-shell min-h-screen bg-background lg:grid",
          desktopNavigationVisible
            ? "lg:grid-cols-[var(--sidebar-width)_minmax(0,1fr)]"
            : "lg:grid-cols-[0_minmax(0,1fr)]",
        )}
        data-desktop-sidebar={desktopNavigationVisible ? "open" : "closed"}
      >
        <aside
          id={desktopNavigationId}
          aria-label="Trader workspace"
          aria-hidden={!desktopNavigationVisible}
          inert={!desktopNavigationVisible}
          className={cn(
            "glass-sidebar hidden h-dvh min-w-0 overflow-hidden bg-background dark:bg-background-secondary lg:sticky lg:top-0 lg:flex lg:flex-col",
            desktopNavigationVisible ? "border-r border-border" : "pointer-events-none border-r-0",
          )}
        >
          <div className="flex h-full w-[var(--sidebar-width)] min-w-[var(--sidebar-width)] flex-col">
            <div className="flex h-16 items-center px-5">
              <Brand />
            </div>
            <Separator />
            <div className="flex flex-1 flex-col gap-6 overflow-y-auto px-3 py-5">
              <div className="flex items-center justify-between px-2">
                <span className="text-caption font-semibold text-muted-foreground">
                  Trader workspace
                </span>
                <Badge variant="outline">Secure</Badge>
              </div>
              <Navigation pathname={pathname} />
            </div>
            <div className="border-t border-border p-4">
              {trader === undefined ? (
                <p className="text-caption text-muted-foreground">
                  Loading authenticated workspace…
                </p>
              ) : (
                <TraderIdentity trader={trader} compact />
              )}
            </div>
          </div>
        </aside>

        <div className="min-w-0">
          <a
            href="#main-content"
            className="sr-only fixed left-3 top-3 z-[60] rounded-md bg-primary px-4 py-3 font-semibold text-primary-foreground focus:not-sr-only"
          >
            Skip to main content
          </a>

          <header className="glass-topbar sticky top-0 z-30 flex min-h-16 flex-wrap items-center justify-between gap-3 border-b border-border bg-background px-4 py-2 dark:bg-background-secondary sm:flex-nowrap sm:px-6 lg:px-8">
            <div className="flex min-w-0 items-center gap-2">
              <SheetTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={navigationOpen ? "Close navigation" : "Open navigation"}
                  aria-expanded={navigationOpen}
                  aria-controls={isDesktop ? desktopNavigationId : mobileNavigationId}
                  aria-haspopup={isDesktop ? undefined : "dialog"}
                  onClick={handleNavigationToggle}
                >
                  <MenuIcon aria-hidden="true" />
                </Button>
              </SheetTrigger>
              <Brand size="md" variant="mark" />
              <div className="min-w-0">
                <p className="hidden truncate text-sm font-semibold sm:block">Trader workspace</p>
                <p className="hidden truncate text-caption text-muted-foreground lg:block">
                  {sectionLabel}
                </p>
              </div>
            </div>

            {accountContext === undefined ? null : (
              <div className="order-3 w-full min-w-0 sm:order-none sm:ml-auto sm:w-auto">
                {accountContext}
              </div>
            )}

            <div className="flex shrink-0 items-center gap-1 sm:gap-2">
              {trader === undefined ? null : <TraderIdentity trader={trader} />}
              <ThemeToggle />
            </div>
          </header>
          <main ref={mainContent} id="main-content" className="min-w-0" tabIndex={-1}>
            {children}
          </main>
        </div>
      </div>

      <SheetContent
        id={mobileNavigationId}
        side="left"
        className="pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pt-[env(safe-area-inset-top)]"
      >
        <SheetHeader className="shrink-0">
          <SheetTitle>Trader navigation</SheetTitle>
          <SheetDescription>
            Move between authenticated dashboard, trading, analytics, challenge, profile, security,
            and support areas.
          </SheetDescription>
        </SheetHeader>
        <Separator />
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-5">
          <Navigation mobile pathname={pathname} />
        </div>
        {trader === undefined ? null : (
          <SheetFooter className="shrink-0 border-t border-border">
            <TraderIdentity trader={trader} compact />
          </SheetFooter>
        )}
      </SheetContent>
    </Sheet>
  );
}
