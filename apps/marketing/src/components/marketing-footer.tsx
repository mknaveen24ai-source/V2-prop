import { Link } from "react-router-dom";
import { PropVenturasBrand } from "@propfirm/ui/brand";
import { Separator } from "@propfirm/ui/components/separator";
import { CONTACT_EMAIL, publicPages } from "../data/site";
import { ThemeControl } from "./theme-control";

export function MarketingFooter() {
  return (
    <footer className="site-footer">
      <div className="container">
        <div className="footer-grid">
          <div className="footer-brand">
            <PropVenturasBrand size="lg" />
            <p>
              Clear objectives.
              <br />A considered trading experience.
            </p>
            <p className="secondary-copy">Simulated trading only. Virtual balances.</p>
          </div>
          <nav aria-label="Product footer navigation">
            <h2>Explore</h2>
            {publicPages
              .filter((page) =>
                ["/platform", "/evaluation", "/analytics", "/ai-roadmap"].includes(page.path),
              )
              .map((page) => (
                <Link key={page.path} to={page.path}>
                  {page.label}
                </Link>
              ))}
          </nav>
          <nav aria-label="Company footer navigation">
            <h2>Prop Venturas</h2>
            <Link to="/about">About</Link>
            <Link to="/contact">Contact</Link>
            <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
          </nav>
          <nav aria-label="Legal footer navigation">
            <h2>Read before trading</h2>
            <Link to="/privacy">Privacy notice</Link>
            <Link to="/terms">Website terms</Link>
            <Link to="/risk-disclosure">Risk disclosure</Link>
            <Link to="/refund">Refund policy</Link>
            <Link to="/payout-terms">Payout terms</Link>
          </nav>
        </div>
        <Separator />
        <div className="footer-bottom">
          <span>© 2026 Prop Venturas</span>
          <p>Virtual balances. Hypothetical results. No guarantee of trading success.</p>
          <div className="footer-tools">
            <ThemeControl />
            <a href="#main-content">Back to top</a>
          </div>
        </div>
      </div>
    </footer>
  );
}
