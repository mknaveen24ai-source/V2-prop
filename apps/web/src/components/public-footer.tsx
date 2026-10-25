import { Link } from "react-router-dom";
import { Brand } from "./brand";

const footerGroups = [
  {
    title: "Explore",
    links: [
      ["Programs", "#programs"],
      ["Platform", "#platform"],
      ["How it works", "#how-it-works"],
    ],
  },
  {
    title: "Prop Venturas",
    links: [
      ["Principles", "#about"],
      ["Program rules", "#rules"],
      ["Questions", "#faq"],
    ],
  },
] as const;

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
          <nav aria-label="Account footer links">
            <h2>Account</h2>
            <Link to="/login">Log in</Link>
            <Link to="/register">Create account</Link>
          </nav>
        </div>
        <div className="landing-footer-bottom">
          <span>© {new Date().getFullYear()} Prop Venturas</span>
          <span>Trading programs with published objectives and risk limits.</span>
          <a href="#main-content">Back to top ↑</a>
        </div>
      </div>
    </footer>
  );
}
