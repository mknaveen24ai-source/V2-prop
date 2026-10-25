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
  it("renders the authenticated shell skeleton with trading navigation available", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>(() => new Promise<Response>(() => undefined)),
    );
    renderRoute(<TraderShellRoute />);

    expect(screen.getAllByRole("link", { name: "Prop Venturas home" })).toHaveLength(1);
    expect(document.querySelector('[data-prop-venturas-brand="wordmark"]')).toHaveTextContent(
      "Prop Venturas",
    );
    expect(document.querySelector('[data-prop-venturas-brand="mark"]')).toBeInTheDocument();
    expect(screen.getByLabelText("Loading trader dashboard")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Trader navigation" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open navigation" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(document.title).toBe("Trader Dashboard — Prop Venturas");
    expect(document.body).not.toHaveTextContent(/[®™]/);
  });
});
