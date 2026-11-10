import { useLayoutEffect, useState, type ReactNode } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import { LayoutDashboard, LogOut, Menu, ShieldCheck, Ticket, Trophy } from "lucide-react";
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
import { logout, sessions } from "../lib/support-api";
import { SupportApiError } from "../lib/api-client";
import { Notice } from "./ui";

const items = [
  { label: "Overview", path: "/", icon: LayoutDashboard },
  { label: "Tickets", path: "/tickets", icon: Ticket },
  { label: "Competitions", path: "/competitions", icon: Trophy },
  { label: "Security", path: "/security", icon: ShieldCheck },
] as const;
function Navigation({ onSelect }: { onSelect?: () => void }) {
  return (
    <nav aria-label="Support navigation" className="space-y-1">
      {items.map(({ label, path, icon: Icon }) => (
        <NavLink
          key={path}
          to={path}
          end={path === "/"}
          onClick={onSelect}
          className={({ isActive }) =>
            `flex min-h-11 items-center gap-3 rounded-md px-3 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring ${isActive ? "bg-accent text-foreground" : "text-foreground-secondary hover:bg-accent hover:text-foreground"}`
          }
        >
          <Icon size={18} aria-hidden="true" />
          {label}
        </NavLink>
      ))}
    </nav>
  );
}
export function SupportShell({ children }: { children: ReactNode }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => {
    // Opt this workspace into the glass layer (packages/ui/src/styles/glass.css) on <html> so
    // Radix portals inherit it.
    const root = document.documentElement;
    root.dataset["glass"] = "workspace";
    return () => {
      if (root.dataset["glass"] === "workspace") delete root.dataset["glass"];
    };
  }, []);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  async function signOut() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await logout();
      void navigate("/login", { replace: true });
    } catch (failure) {
      if (failure instanceof SupportApiError && failure.status === 0) {
        try {
          await sessions();
        } catch {
          /* Session-ended event handles definitive expiry. */
        }
        setError(
          "The sign-out outcome is uncertain. Session state was refreshed; review it before trying again.",
        );
      } else
        setError(
          failure instanceof Error
            ? failure.message
            : "Could not sign out. Check session state before trying again.",
        );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="glass-shell min-h-dvh bg-background text-foreground lg:grid lg:grid-cols-[15rem_minmax(0,1fr)]">
      <aside className="glass-sidebar hidden min-h-dvh border-r border-border bg-background-secondary px-4 py-6 lg:flex lg:flex-col">
        <Link to="/" className="mb-10 flex items-center justify-between gap-3 px-2">
          <PropVenturasBrand size="sm" />
          <span className="rounded border border-border-strong px-1.5 py-0.5 text-[10px] font-bold text-foreground-secondary">
            SUPPORT
          </span>
        </Link>
        <Navigation />
        <div className="mt-auto border-t border-border pt-4">
          <p className="px-3 pb-2 text-xs text-muted-foreground">Support Operations</p>
          <Button
            variant="ghost"
            className="w-full justify-start gap-2"
            onClick={() => void signOut()}
            disabled={busy}
          >
            <LogOut size={16} aria-hidden="true" />
            Sign out
          </Button>
        </div>
      </aside>
      <div className="min-w-0">
        <header className="glass-topbar flex h-16 items-center justify-between gap-3 border-b border-border bg-background-secondary px-4 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3 lg:hidden">
            <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
              <SheetTrigger asChild>
                <Button variant="ghost" size="icon" aria-label="Open navigation">
                  <Menu aria-hidden="true" />
                </Button>
              </SheetTrigger>
              <SheetContent side="right">
                <SheetHeader>
                  <SheetTitle>Support navigation</SheetTitle>
                  <SheetDescription>Prop Venturas Support Operations</SheetDescription>
                </SheetHeader>
                <div className="px-4">
                  <Navigation onSelect={() => setMobileOpen(false)} />
                </div>
                <div className="mt-auto p-4">
                  <Button
                    variant="outline"
                    className="w-full"
                    onClick={() => void signOut()}
                    disabled={busy}
                  >
                    Sign out
                  </Button>
                </div>
              </SheetContent>
            </Sheet>
            <PropVenturasBrand size="xs" />
          </div>
          <span className="hidden text-sm font-medium text-foreground-secondary lg:block">
            Support Operations
          </span>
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
