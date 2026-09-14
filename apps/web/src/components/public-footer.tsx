import { Link } from "react-router-dom";
import { Brand } from "./brand";
import { ContentContainer } from "./content-container";

const footerLinks = [
  ["Platform", "#platform"],
  ["Challenges", "#challenges"],
  ["Support", "#support"],
] as const;

export function PublicFooter() {
  return (
    <footer className="border-t border-border bg-background-secondary">
      <ContentContainer className="grid gap-10 py-10 sm:grid-cols-[1fr_auto] sm:items-end lg:py-14">
        <div className="flex max-w-md flex-col items-start gap-4">
          <Brand />
          <p className="text-sm leading-6 text-foreground-secondary text-pretty">
            Structured trading challenges, transparent rule visibility, and protected trader access
            in one focused platform.
          </p>
        </div>
        <div className="flex flex-col items-start gap-5 sm:items-end">
          <nav aria-label="Footer navigation" className="flex flex-wrap gap-x-6 gap-y-3">
            {footerLinks.map(([label, href]) => (
              <a
                key={href}
                href={href}
                className="min-h-11 content-center text-sm font-medium text-foreground-secondary underline-offset-4 transition-colors duration-150 hover:text-foreground hover:underline"
              >
                {label}
              </a>
            ))}
            <Link
              to="/login"
              className="min-h-11 content-center text-sm font-medium text-foreground-secondary underline-offset-4 transition-colors duration-150 hover:text-foreground hover:underline"
            >
              Trader login
            </Link>
          </nav>
          <p className="text-caption text-muted-foreground">© 2026 PropFirm V2</p>
        </div>
      </ContentContainer>
    </footer>
  );
}
