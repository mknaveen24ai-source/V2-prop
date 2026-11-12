import { Link } from "react-router-dom";
import { policyName, policyPath, type PolicyDocumentType } from "../lib/policy-api";
import { Brand } from "./brand";

const footerGroups = [
  {
    title: "Explore",
    links: [
      ["Challenges", "#challenges"],
      ["How it works", "#how-it-works"],
    ],
  },
  {
    title: "Prop Venturas",
    links: [
      ["Principles", "#principles"],
      ["Program rules", "#rules"],
      ["Questions", "#faq"],
    ],
  },
] as const;

const legalOrder = [
  "RISK_DISCLOSURE",
  "TERMS",
  "PRIVACY",
  "REFUND",
  "PAYOUT",
] as const satisfies readonly PolicyDocumentType[];

export function PublicFooter() {
  return (
    <footer className="landing-footer">
      <div className="landing-container">
        <div className="landing-footer-grid">
          <div className="landing-footer-brand">
            <Brand size="md" variant="lockup" />
            <p>Clear objectives. A focused trading experience. Progress with intention.</p>
          </div>
          {footerGroups.map((group) => (
            <nav key={group.title} aria-label={group.title + " footer links"}>
              <h2>{group.title}</h2>
              {group.links.map(([label, href]) => (
                <a key={href} href={href}>
                  {label}
                </a>
              ))}
            </nav>
          ))}
          <nav aria-label="Legal footer links">
            <h2>Legal</h2>
            {legalOrder.map((type) => (
              <Link key={type} to={policyPath(type)}>
                {policyName(type)}
              </Link>
            ))}
          </nav>
          <nav aria-label="Account footer links">
            <h2>Account</h2>
            <Link to="/login">Log in</Link>
            <Link to="/register">Create account</Link>
          </nav>
        </div>
        <p className="landing-footer-risk">
          Evaluation accounts are simulated trading accounts. Trading carries risk and past results
          do not guarantee future performance.
        </p>
        <div className="landing-footer-bottom">
          <span>© {new Date().getFullYear()} Prop Venturas</span>
          <span>Trading programs with published objectives and risk limits.</span>
          <a href="#main-content">Back to top ↑</a>
        </div>
      </div>
    </footer>
  );
}
