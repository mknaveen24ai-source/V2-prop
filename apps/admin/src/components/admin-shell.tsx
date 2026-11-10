import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import {
  Boxes,
  ClipboardCheck,
  LayoutDashboard,
  Menu,
  Package,
  Scale,
  ScrollText,
  ShieldCheck,
  TrendingUp,
  Users,
  UserCog,
  WalletCards,
  Siren,
  Trophy,
  Activity,
  HeartPulse,
  Landmark,
  ChevronRight,
  LogOut,
} from "lucide-react";
import { PropVenturasBrand } from "@propfirm/ui/brand";
import { Button } from "@propfirm/ui/components/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@propfirm/ui/components/sheet";
import { ThemeToggle } from "@propfirm/ui/theme-toggle";
import { logout } from "../lib/admin-api";
import { Notice } from "./ui";

const items = [
  { label: "News calendar", path: "/news-calendar", icon: ScrollText },
  { label: "Overview", path: "/", icon: LayoutDashboard },
  { label: "Traders", path: "/traders", icon: Users },
  { label: "Trading accounts", path: "/accounts", icon: Landmark },
  { label: "Payments", path: "/payment-reviews", icon: WalletCards },
  { label: "Billing", path: "/billing", icon: WalletCards },
  { label: "Coupons", path: "/coupons", icon: Package },
  { label: "Affiliates", path: "/affiliates", icon: Users },
  { label: "Subscription prices", path: "/subscription-prices", icon: WalletCards },
  { label: "Inventory", path: "/inventory", icon: Boxes },
  { label: "Bundle orders", path: "/bundles", icon: Boxes },
  { label: "Analytics", path: "/analytics", icon: Activity },
  { label: "Weekly tier analytics", path: "/analytics/weekly-tiers", icon: TrendingUp },
  { label: "Challenge Reviews", path: "/challenge-reviews", icon: ClipboardCheck },
  { label: "KYC", path: "/kyc", icon: ClipboardCheck },
  { label: "Legal documents", path: "/policies", icon: Scale },
  { label: "Funded", path: "/funded", icon: TrendingUp },
  { label: "Payouts", path: "/payouts", icon: WalletCards },
  { label: "Risk flags", path: "/risk-flags", icon: Siren },
  { label: "Privacy requests", path: "/privacy", icon: ShieldCheck },
  { label: "Competitions", path: "/competitions", icon: Trophy },
  { label: "System health", path: "/system-health", icon: HeartPulse },
  { label: "Security", path: "/security", icon: ShieldCheck },
  { label: "Audit", path: "/audit", icon: ScrollText },
  { label: "Audit log", path: "/audit-log", icon: ScrollText },
  { label: "Admin users", path: "/admin-users", icon: UserCog },
  { label: "Governance", path: "/governance", icon: Scale },
  { label: "Break-glass", path: "/operations/break-glass", icon: Siren },
] as const;

function Navigation({ onSelect }: { onSelect?: () => void }) {
  const { pathname } = useLocation();
  return (
    <nav aria-label="Admin navigation" className="workspace-navigation space-y-1">
      {items.map(({ label, path, icon: Icon }) => (
        <div key={path}>
          {path === "/" || path === "/challenge-reviews" || path === "/system-health" ? (
            <p className="workspace-nav-label">
              {path === "/"
                ? "Workspace"
                : path === "/challenge-reviews"
                  ? "Reviews & funding"
                  : "Administration"}
            </p>
          ) : null}
          <NavLink
            to={path}
            end={
              path === "/" || (path === "/analytics" && pathname.startsWith("/analytics/models"))
            }
            onClick={onSelect}
            className={({ isActive }) =>
              `flex min-h-11 items-center gap-3 rounded-md px-3 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring ${isActive ? "bg-accent text-foreground" : "text-foreground-secondary hover:bg-accent hover:text-foreground"}`
            }
          >
            <Icon size={17} aria-hidden="true" />
            {label}
          </NavLink>
        </div>
      ))}
    </nav>
  );
}

export function AdminShell({ children }: { children: ReactNode }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const mainContent = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    // Opt this workspace into the glass layer (packages/ui/src/styles/glass.css) on <html> so
    // Radix portals inherit it.
    const root = document.documentElement;
    root.dataset["glass"] = "workspace";
    return () => {
      if (root.dataset["glass"] === "workspace") delete root.dataset["glass"];
    };
  }, []);
  useEffect(() => {
    mainContent.current?.focus({ preventScroll: true });
  }, [pathname]);
  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    setError(null);
    try {
      await logout();
      void navigate("/login", { replace: true });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not sign out.");
    } finally {
      setSigningOut(false);
    }
  }
  return (
    <div className="workspace-ui workspace-frame glass-shell min-h-dvh bg-background text-foreground">
      <a
        href="#admin-main-content"
        className="sr-only fixed left-3 top-3 z-[60] rounded-md bg-primary px-4 py-3 font-semibold text-primary-foreground focus:not-sr-only"
      >
        Skip to main content
      </a>
      <aside className="workspace-sidebar glass-sidebar hidden border-r border-border bg-background-secondary px-3 lg:flex lg:flex-col">
        <Link
          to="/"
          aria-label="Prop Venturas Admin home"
          className="workspace-brand flex items-center justify-between gap-3 px-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <PropVenturasBrand size="sm" />
          <span className="rounded border border-border-strong px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-foreground-secondary">
            ADMIN
          </span>
        </Link>
        <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          <Navigation />
        </div>
        <div className="mt-auto border-t border-border pt-4">
          <p className="px-3 pb-2 text-xs text-muted-foreground">Admin operations workspace</p>
          <Button
            variant="ghost"
            className="w-full justify-start"
            onClick={() => void signOut()}
            disabled={signingOut}
          >
            <LogOut size={16} aria-hidden="true" />
            Sign out
          </Button>
        </div>
      </aside>
      <div className="workspace-main min-w-0">
        <header className="workspace-topbar glass-topbar sticky top-0 z-30 flex min-h-16 items-center justify-between gap-3 border-b border-border bg-background-secondary px-4 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3 lg:hidden">
            <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
              <SheetTrigger asChild>
                <Button variant="ghost" size="icon" aria-label="Open navigation">
                  <Menu aria-hidden="true" />
                </Button>
              </SheetTrigger>
              <SheetContent side="right" className="workspace-ui workspace-drawer">
                <SheetHeader>
                  <SheetTitle>Admin navigation</SheetTitle>
                  <SheetDescription>Prop Venturas Admin</SheetDescription>
                </SheetHeader>
                <div className="px-4">
                  <Navigation onSelect={() => setMobileOpen(false)} />
                </div>
                <div className="mt-auto p-4">
                  <Button
                    variant="outline"
                    className="w-full"
                    onClick={() => void signOut()}
                    disabled={signingOut}
                  >
                    Sign out
                  </Button>
                </div>
              </SheetContent>
            </Sheet>
            <PropVenturasBrand size="xs" />
          </div>
          <div className="workspace-breadcrumb hidden lg:flex">
            <span>Workspace</span>
            <ChevronRight size={13} aria-hidden="true" />
            <span className="text-foreground">
              {items.find((item) => item.path === pathname)?.label ?? "Admin area"}
            </span>
          </div>
          <div className="workspace-toolbar flex items-center gap-3">
            <span className="hidden items-center gap-2 text-xs font-medium text-muted-foreground sm:flex">
              <span className="workspace-status-dot" />
              Admin area
            </span>
            <ThemeToggle />
            <span className="workspace-avatar" aria-label="Admin workspace">
              A
            </span>
          </div>
        </header>
        <main
          ref={mainContent}
          id="admin-main-content"
          tabIndex={-1}
          className="mx-auto w-full max-w-[100rem] min-w-0 space-y-6 p-4 sm:p-6 lg:p-8"
        >
          {error && (
            <Notice title="Sign out failed" variant="destructive">
              {error}
            </Notice>
          )}
          {children}
        </main>
      </div>
    </div>
  );
}
