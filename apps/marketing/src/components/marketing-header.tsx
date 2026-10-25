import { useState, useSyncExternalStore } from "react";
import { NavLink, Link } from "react-router-dom";
import { MenuIcon } from "lucide-react";
import { PropVenturasBrand } from "@propfirm/ui/brand";
import { Button } from "@propfirm/ui/components/button";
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
import { EARLY_ACCESS_URL, primaryPages } from "../data/site";
import { EarlyAccessDialog } from "./early-access-dialog";

const subscribeToHydration = () => () => undefined;
// The shared provider reads a local preference on the client. Render a stable
// control until hydration completes so a saved light theme never mismatches HTML.
function ThemeControl() {
  const hydrated = useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false,
  );
  return hydrated ? (
    <ThemeToggle />
  ) : (
    <Button disabled variant="ghost" size="icon" aria-label="Loading theme control" />
  );
}

export function MarketingHeader() {
  const [open, setOpen] = useState(false);
  return (
    <header className="site-header">
      <div className="container header-row">
        <Link to="/" aria-label="Prop Venturas home" className="brand-link">
          <PropVenturasBrand variant="wordmark" size="md" />
        </Link>
        <nav className="desktop-nav" aria-label="Primary navigation">
          {primaryPages.map((page) => (
            <NavLink
              key={page.path}
              to={page.path}
              className={({ isActive }) => cn("nav-link", isActive && "nav-active")}
            >
              {page.label}
            </NavLink>
          ))}
        </nav>
        <div className="header-actions">
          <ThemeControl />
          <div className="header-cta">
            <EarlyAccessDialog compact />
          </div>
          <Sheet open={open} onOpenChange={setOpen}>
            <SheetTrigger asChild>
              <Button
                variant="outline"
                size="icon"
                className="mobile-menu"
                aria-label="Open navigation"
              >
                <MenuIcon aria-hidden="true" />
              </Button>
            </SheetTrigger>
            <SheetContent
              onCloseAutoFocus={(event) => {
                // RouteFocus has already moved focus to the destination content.
                // Keep ordinary Escape/dismissal focus restoration on the menu trigger.
                if (document.activeElement?.id === "main-content") event.preventDefault();
              }}
            >
              <SheetHeader>
                <SheetTitle>Explore Prop Venturas</SheetTitle>
                <SheetDescription>Simulated trading, with clarity.</SheetDescription>
              </SheetHeader>
              <nav className="mobile-nav" aria-label="Mobile navigation">
                {[{ path: "/", label: "Home" }, ...primaryPages].map((page) => (
                  <SheetClose asChild key={page.path}>
                    <NavLink end to={page.path} className="nav-link">
                      {page.label}
                    </NavLink>
                  </SheetClose>
                ))}
              </nav>
              <SheetFooter>
                <Button asChild>
                  <a href={EARLY_ACCESS_URL}>Request Early Access</a>
                </Button>
                <p className="secondary-copy">
                  Opens your email app. Pre-launch; access is not guaranteed.
                </p>
              </SheetFooter>
            </SheetContent>
          </Sheet>
        </div>
      </div>
    </header>
  );
}
