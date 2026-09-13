import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { ThemeProvider } from "@propfirm/ui/theme";
import { LandingRoute } from "../routes/landing-route";
import { TraderShellRoute } from "../routes/trader-shell-route";

function renderRoute(route: ReactNode) {
  return render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter>{route}</MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}

describe("frontend shells", () => {
  it("renders the restrained landing foundation without product claims", () => {
    renderRoute(<LandingRoute />);

    expect(
      screen.getByRole("heading", { level: 1, name: "A foundation for focused decisions." }),
    ).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Public navigation" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Preview trader shell" })).toHaveAttribute(
      "href",
      "/app",
    );
  });

  it("renders desktop and mobile trader navigation with planned areas disabled", () => {
    renderRoute(<TraderShellRoute />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Dashboard foundation" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Trader navigation" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open navigation" })).toBeInTheDocument();
    expect(screen.getByText("Trading").closest("span[aria-disabled='true']")).toBeInTheDocument();
    expect(screen.getByText("No action wired")).toBeDisabled();
  });
});
