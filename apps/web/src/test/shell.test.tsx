import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { ThemeProvider } from "@propfirm/ui/theme";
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
  it("renders desktop and mobile trader navigation with planned areas disabled", () => {
    renderRoute(<TraderShellRoute />);

    expect(screen.getAllByRole("link", { name: "PIPZORA home" })).toHaveLength(2);
    expect(document.querySelector('[data-pipzora-brand="wordmark"]')).toHaveTextContent("PIPZORA");
    expect(document.querySelector('[data-pipzora-brand="mark"]')).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 1, name: "Dashboard foundation" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Trader navigation" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open navigation" })).toBeInTheDocument();
    expect(screen.getByText("Trading").closest("span[aria-disabled='true']")).toBeInTheDocument();
    expect(screen.getByText("No action wired")).toBeDisabled();
    expect(document.title).toBe("Trader Workspace — PIPZORA");
    expect(document.body).not.toHaveTextContent(/[®™]/);
  });
});
