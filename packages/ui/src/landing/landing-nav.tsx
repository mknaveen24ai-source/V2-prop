import { UserRound } from "lucide-react";
import type { ReactNode } from "react";
import type { LandingAction } from "./types.js";

export interface LandingNavItem {
  readonly label: string;
  readonly href: string;
  /** The current page: shows the Signal dot and sets aria-current="page". */
  readonly active?: boolean;
}

export interface LandingNavLinkProps {
  readonly className: string;
  readonly "aria-current"?: "page";
  readonly children: ReactNode;
}

export interface LandingNavProps {
  /**
   * The app's own brand link (for example <Brand/> in web, an <a> in marketing). Below 640px use
   * the `md` (or `compact`) wordmark so the horizon cut never renders under 24 px cap height.
   */
  readonly logo: ReactNode;
  readonly items: readonly LandingNavItem[];
  /** Renders one nav link; defaults to a plain anchor. Apps with client routing pass their Link. */
  readonly renderLink?: (item: LandingNavItem, props: LandingNavLinkProps) => ReactNode;
  /** The black "Create account" pill. */
  readonly action: LandingAction;
  readonly ariaLabel?: string;
  readonly className?: string;
}

function defaultRenderLink(item: LandingNavItem, props: LandingNavLinkProps): ReactNode {
  return (
    <a {...props} href={item.href}>
      {props.children}
    </a>
  );
}

/**
 * Landing header: from 960px it follows the hero's 62/38 split, with the logo and the nav
 * (orange dot under the active item) entirely in the Ink column and the black pill right-aligned
 * over the orange panel. On narrow screens the nav wraps onto its own full-width row. Pure
 * presentation; routing is supplied through `renderLink` and `action`.
 *
 * Layout breakpoints: 960-1359px stacks the nav under the logo (two rows); from 1360px logo, nav
 * and pill share one row. The 1360px breakpoint assumes a logo no wider than the `md` mark +
 * wordmark lockup (or the `sm`/`md` wordmark) and at most six short links; the last link then
 * clears the orange panel by at least 70px at 1360px. A wider logo or more links needs a larger
 * breakpoint (see landing.css).
 *
 * The header carries an explicit `role="banner"` so it stays the page banner landmark even when
 * it is rendered inside a `TradingHero` (a `<header>` nested in `<section>`/`<main>` otherwise
 * loses that role). Render at most one LandingNav per page.
 */
export function LandingNav({
  action,
  ariaLabel = "Primary",
  className,
  items,
  logo,
  renderLink = defaultRenderLink,
}: LandingNavProps) {
  return (
    <header className={className ? `pv-nav ${className}` : "pv-nav"} role="banner">
      <div className="pv-nav__logo">{logo}</div>
      <nav aria-label={ariaLabel} className="pv-nav__nav">
        <ul className="pv-nav__list">
          {items.map((item) => (
            <li key={item.href + item.label}>
              {renderLink(item, {
                className: item.active ? "pv-nav__link pv-nav__link--active" : "pv-nav__link",
                ...(item.active ? { "aria-current": "page" as const } : {}),
                children: item.label,
              })}
            </li>
          ))}
        </ul>
      </nav>
      <div className="pv-nav__cta">
        {action.render({
          className: "pv-nav__action",
          children: (
            <>
              <UserRound aria-hidden="true" className="pv-nav__action-icon" strokeWidth={1.75} />
              <span>{action.label}</span>
            </>
          ),
        })}
      </div>
    </header>
  );
}
