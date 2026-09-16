import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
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
  it("renders the authenticated shell skeleton with trading explicitly unavailable", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(() => new Promise<Response>(() => undefined)),
    );
    renderRoute(<TraderShellRoute />);

    expect(screen.getAllByRole("link", { name: "PIPZORA home" })).toHaveLength(2);
    expect(document.querySelector('[data-pipzora-brand="wordmark"]')).toHaveTextContent("PIPZORA");
    expect(document.querySelector('[data-pipzora-brand="mark"]')).toBeInTheDocument();
    expect(screen.getByLabelText("Loading trader dashboard")).toBeInTheDocument();
    expect(screen.getByRole("navigation", { name: "Trader navigation" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open navigation" })).toBeInTheDocument();
    expect(screen.getByText("Trading").closest("span[aria-disabled='true']")).toBeInTheDocument();
    expect(document.title).toBe("Trader Dashboard — PIPZORA");
    expect(document.body).not.toHaveTextContent(/[®™]/);
  });
});
