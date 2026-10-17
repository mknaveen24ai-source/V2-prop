import { useState, type ReactNode } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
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
} from "lucide-react";
import { PipzoraBrand } from "@propfirm/ui/brand";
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
  { label: "Billing & Friday", path: "/billing", icon: WalletCards },
  { label: "Products", path: "/products", icon: Package },
  { label: "Products → Coupons", path: "/coupons", icon: Package },
  { label: "Inventory", path: "/inventory", icon: Boxes },
  { label: "Bundle orders", path: "/bundles", icon: Boxes },
  { label: "Analytics", path: "/analytics", icon: Activity },
  { label: "Model analytics", path: "/analytics/models", icon: TrendingUp },
  { label: "Challenge Reviews", path: "/challenge-reviews", icon: ClipboardCheck },
  { label: "KYC", path: "/kyc", icon: ClipboardCheck },
  { label: "Funded", path: "/funded", icon: TrendingUp },
  { label: "Payouts", path: "/payouts", icon: WalletCards },
  { label: "Competitions", path: "/competitions", icon: Trophy },
  { label: "System health", path: "/system-health", icon: HeartPulse },
  { label: "Security", path: "/security", icon: ShieldCheck },
  { label: "Audit", path: "/audit", icon: ScrollText },
  { label: "Admin users", path: "/admin-users", icon: UserCog },
  { label: "Governance", path: "/governance", icon: Scale },
  { label: "Break-glass", path: "/operations/break-glass", icon: Siren },
] as const;

function Navigation({ onSelect }: { onSelect?: () => void }) {
  return (
    <nav aria-label="Admin navigation" className="space-y-1">
      {items.map(({ label, path, icon: Icon }) => (
        <NavLink
          key={path}
          to={path}
          end={path === "/"}
          onClick={onSelect}
          className={({ isActive }) =>
            `flex min-h-11 items-center gap-3 rounded-md px-3 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring ${isActive ? "bg-accent text-foreground" : "text-foreground-secondary hover:bg-accent hover:text-foreground"}`
          }
        >
          <Icon size={17} aria-hidden="true" />
          {label}
        </NavLink>
      ))}
    </nav>
  );
}

export function AdminShell({ children }: { children: ReactNode }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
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
    <div className="min-h-dvh bg-background text-foreground lg:grid lg:grid-cols-[15rem_minmax(0,1fr)]">
      <aside className="hidden min-h-dvh border-r border-border bg-background-secondary px-4 py-6 lg:flex lg:flex-col">
        <Link
          to="/"
          className="mb-10 flex items-center justify-between gap-3 px-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <PipzoraBrand size="sm" />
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
            Sign out
          </Button>
        </div>
      </aside>
      <div className="min-w-0">
        <header className="flex h-16 items-center justify-between gap-3 border-b border-border bg-background-secondary px-4 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3 lg:hidden">
            <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
              <SheetTrigger asChild>
                <Button variant="ghost" size="icon" aria-label="Open navigation">
                  <Menu aria-hidden="true" />
                </Button>
              </SheetTrigger>
              <SheetContent side="right">
                <SheetHeader>
                  <SheetTitle>Admin navigation</SheetTitle>
                  <SheetDescription>PIPZORA Admin</SheetDescription>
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
            <PipzoraBrand size="xs" />
          </div>
          <div className="hidden text-sm font-medium text-foreground-secondary lg:block">
            Operations console
          </div>
          <ThemeToggle />
        </header>
        <main className="mx-auto w-full max-w-[100rem] min-w-0 space-y-6 p-4 sm:p-6 lg:p-8">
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
