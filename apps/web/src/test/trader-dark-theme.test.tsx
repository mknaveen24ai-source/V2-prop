import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { ThemeProvider } from "@propfirm/ui/theme";
import { AppShell } from "../components/app-shell";

const webStyles = readFileSync(resolve(process.cwd(), "src/styles/app.css"), "utf8");
const glassStyles = readFileSync(
  resolve(process.cwd(), "../../packages/ui/src/styles/glass.css"),
  "utf8",
);

describe("authenticated trader dark theme", () => {
  it("activates the trader theme scope for the shell and restores the previous scope", () => {
    document.documentElement.dataset["propVenturasThemeScope"] = "public";

    const { unmount } = render(
      <ThemeProvider>
        <TooltipProvider>
          <MemoryRouter>
            <AppShell>
              <p>Workspace content</p>
            </AppShell>
          </MemoryRouter>
        </TooltipProvider>
      </ThemeProvider>,
    );

    expect(document.documentElement).toHaveAttribute("data-prop-venturas-theme-scope", "trader");
    expect(screen.getByLabelText("Trader workspace")).toHaveClass("dark:bg-background-secondary");
    expect(document.querySelector("header")).toHaveClass("dark:bg-background-secondary");

    unmount();
    expect(document.documentElement).toHaveAttribute("data-prop-venturas-theme-scope", "public");
    delete document.documentElement.dataset["propVenturasThemeScope"];
  });

  it("maps the founder-approved palette only into the authenticated dark scope", () => {
    const normalizedStyles = webStyles.toLowerCase();
    const approvedTokens = {
      "--trader-dark-canvas": "#090909",
      "--trader-dark-shell": "#111111",
      "--trader-dark-panel": "#171717",
      "--trader-dark-elevated": "#202020",
      "--trader-dark-border": "#292929",
      "--trader-accent": "#D94A00",
      "--trader-accent-hover": "#F05A12",
      "--trader-accent-deep": "#B83E00",
      "--trader-accent-soft": "#F05A12",
      "--trader-text-primary": "#FFFFFF",
      "--trader-text-secondary": "#A3A3A3",
      "--trader-text-muted": "#8A8A8A",
    } as const;

    for (const [token, value] of Object.entries(approvedTokens)) {
      expect(normalizedStyles).toContain(`${token}: ${value.toLowerCase()};`);
    }

    expect(webStyles).toContain(
      'html[data-theme="dark"][data-prop-venturas-theme-scope="trader"] {',
    );
    expect(webStyles).toContain("--background: var(--trader-dark-canvas);");
    expect(webStyles).toContain("--background-secondary: var(--trader-dark-shell);");
    expect(webStyles).toContain("--card: var(--trader-dark-panel);");
    expect(webStyles).toContain("--popover: var(--trader-dark-elevated);");
    expect(webStyles).toContain("--border: var(--trader-dark-border);");
    expect(webStyles).toContain("--primary: var(--trader-accent);");
    expect(webStyles).toContain("--primary-foreground: var(--trader-dark-canvas);");
    expect(webStyles).toContain("--ring: var(--trader-accent-soft);");
    expect(webStyles).toContain('@import "../../../../packages/ui/src/styles/glass.css";');
    expect(glassStyles).toContain('html[data-prop-venturas-theme-scope="trader"]');
    expect(glassStyles).toMatch(
      /\[data-slot="sheet-content"\][^{]*\{[^}]*background:\s*var\(--glass-sheen\),\s*var\(--glass-bg-strong\)/u,
    );
    expect(webStyles).toMatch(
      /\[data-slot="button"\]\[data-variant="default"\]:active:not\(:disabled\)\s*\{[^}]*color:\s*var\(--trader-text-primary\);/u,
    );
    expect(webStyles).not.toContain(
      'html[data-theme="light"][data-prop-venturas-theme-scope="trader"]',
    );
  });
});
