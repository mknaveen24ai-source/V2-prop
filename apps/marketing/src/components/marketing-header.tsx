import { useSyncExternalStore } from "react";
import { Link, useLocation } from "react-router-dom";
import { PropVenturasMark, PropVenturasWordmark } from "@propfirm/ui/brand";
import { LandingNav, type LandingNavItem } from "@propfirm/ui/landing";
import { TRADER_REGISTER_URL } from "../data/site";

const subscribeToHydration = () => () => undefined;

/**
 * False for the prerender and for the hydrating client render, true afterwards. Prerendered HTML
 * has no URL fragment and React does not patch attribute mismatches while hydrating, so the
 * fragment may only refine the active link once the client has taken over.
 */
function useHydrated() {
  return useSyncExternalStore(
    subscribeToHydration,
    () => true,
    () => false,
  );
}

/**
 * Site-wide header. Every item maps to an existing public marketing route or an in-page anchor
 * (Rules and FAQ), so the five links stay visible on narrow screens as a second row rather than
 * hiding behind a menu. On the home route the header floats over the hero.
 */
export function MarketingHeader() {
  const location = useLocation();
  const pathname = location.pathname.replace(/\/+$/, "") || "/";
  const hash = useHydrated() ? location.hash : "";
  const items: readonly LandingNavItem[] = [
    { label: "Home", href: "/", active: pathname === "/" && hash !== "#faq" },
    {
      label: "Challenges",
      href: "/evaluation",
      active: pathname === "/evaluation" && hash !== "#rules",
    },
    { label: "Payouts", href: "/payout-terms", active: pathname === "/payout-terms" },
    {
      label: "Rules",
      href: "/evaluation#rules",
      active: pathname === "/evaluation" && hash === "#rules",
    },
    { label: "FAQ", href: "/#faq", active: pathname === "/" && hash === "#faq" },
  ];
  return (
    <LandingNav
      ariaLabel="Primary navigation"
      className={pathname === "/" ? "site-header site-header--overlay" : "site-header"}
      items={items}
      logo={
        <Link aria-label="Prop Venturas home" className="brand-link" to="/">
          <PropVenturasMark decorative size="md" />
          <PropVenturasWordmark decorative size="md" />
        </Link>
      }
      renderLink={(item, props) => (
        <Link {...props} to={item.href}>
          {props.children}
        </Link>
      )}
      action={{
        label: "Create account",
        render: ({ className, children }) => (
          <a className={className} href={TRADER_REGISTER_URL}>
            {children}
          </a>
        ),
      }}
    />
  );
}
