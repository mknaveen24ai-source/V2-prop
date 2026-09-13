import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { THEME_STORAGE_KEY, ThemeProvider, useTheme } from "@propfirm/ui/theme";
import { ThemeToggle } from "@propfirm/ui/theme-toggle";

function ThemeProbe() {
  const { theme } = useTheme();
  return <output aria-label="Active theme">{theme}</output>;
}

function renderTheme() {
  return render(
    <ThemeProvider>
      <TooltipProvider>
        <ThemeProbe />
        <ThemeToggle />
      </TooltipProvider>
    </ThemeProvider>,
  );
}

describe("ThemeProvider", () => {
  it("uses dark on a fresh visit without writing an implicit preference", () => {
    window.localStorage.clear();

    renderTheme();

    expect(screen.getByLabelText("Active theme")).toHaveTextContent("dark");
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });

  it("restores an explicit saved dark preference", () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, "dark");

    renderTheme();

    expect(screen.getByLabelText("Active theme")).toHaveTextContent("dark");
    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
  });

  it("restores an explicit saved light preference", () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, "light");

    renderTheme();

    expect(screen.getByLabelText("Active theme")).toHaveTextContent("light");
    expect(document.documentElement).toHaveAttribute("data-theme", "light");
  });

  it("toggles both themes and persists each explicit choice", async () => {
    const user = userEvent.setup();
    renderTheme();

    const toLight = screen.getByRole("button", { name: "Switch to light theme" });
    await user.click(toLight);

    expect(document.documentElement).toHaveAttribute("data-theme", "light");
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("light");

    const toDark = screen.getByRole("button", { name: "Switch to dark theme" });
    await user.click(toDark);

    expect(document.documentElement).toHaveAttribute("data-theme", "dark");
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
  });
});
