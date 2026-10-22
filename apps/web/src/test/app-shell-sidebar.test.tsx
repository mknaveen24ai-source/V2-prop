import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as React from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { ThemeProvider } from "@propfirm/ui/theme";
import { AppShell } from "../components/app-shell";
import { installDesktopMediaQuery } from "./match-media";

const navigationLabels = [
  "Dashboard",
  "Challenges",
  "Competitions",
  "Subscriptions",
  "Affiliates",
  "Trading",
  "Trade History",
  "Analytics",
  "KYC",
  "Funded",
  "Payouts",
  "Profile",
  "Security",
  "Support",
] as const;

function WorkspaceProbe() {
  const [volume, setVolume] = React.useState("");
  return (
    <label>
      Order volume
      <input value={volume} onChange={(event) => setVolume(event.currentTarget.value)} />
    </label>
  );
}

function renderShell(initialEntry = "/app/trading") {
  return render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={[initialEntry]}>
          <AppShell>
            <WorkspaceProbe />
          </AppShell>
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}

describe("collapsible trader sidebar", () => {
  it("starts with the desktop sidebar at zero layout width and outside the accessibility tree", () => {
    installDesktopMediaQuery(true);
    renderShell();

    const trigger = screen.getByRole("button", { name: "Open navigation" });
    const sidebar = document.querySelector<HTMLElement>("#trader-desktop-navigation");

    expect(sidebar).not.toBeNull();
    expect(sidebar).toHaveAttribute("aria-hidden", "true");
    expect(sidebar).toHaveAttribute("inert");
    expect(sidebar?.parentElement).toHaveAttribute("data-desktop-sidebar", "closed");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveAttribute("aria-controls", "trader-desktop-navigation");
    expect(screen.queryByRole("navigation", { name: "Trader navigation" })).not.toBeInTheDocument();
    expect(screen.getByRole("main")).toContainElement(screen.getByLabelText("Order volume"));
  });

  it("opens and closes every existing desktop destination without remounting workspace state", async () => {
    installDesktopMediaQuery(true);
    const user = userEvent.setup();
    renderShell();
    const volume = screen.getByLabelText("Order volume");
    const trigger = screen.getByRole("button", { name: "Open navigation" });

    await user.type(volume, "1.25000000");
    await user.click(trigger);

    const navigation = screen.getByRole("navigation", { name: "Trader navigation" });
    const sidebar = document.querySelector<HTMLElement>("#trader-desktop-navigation");
    expect(trigger).toHaveAccessibleName("Close navigation");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(sidebar).toHaveAttribute("aria-hidden", "false");
    expect(sidebar).not.toHaveAttribute("inert");
    expect(
      within(navigation)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(navigationLabels);
    expect(within(navigation).getByRole("link", { name: "Trading" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(volume).toHaveValue("1.25000000");

    await user.click(trigger);
    expect(trigger).toHaveAccessibleName("Open navigation");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("navigation", { name: "Trader navigation" })).not.toBeInTheDocument();
    expect(volume).toHaveValue("1.25000000");
  });

  it("opens a left-side modal drawer on smaller screens and closes after navigation", async () => {
    installDesktopMediaQuery(false);
    const user = userEvent.setup();
    renderShell();
    const trigger = screen.getByRole("button", { name: "Open navigation" });

    expect(trigger).toHaveAttribute("aria-controls", "trader-mobile-navigation");
    await user.click(trigger);

    const dialog = await screen.findByRole("dialog", { name: "Trader navigation" });
    expect(dialog).toHaveAttribute("id", "trader-mobile-navigation");
    expect(dialog).toHaveAttribute("data-side", "left");
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    await user.click(within(dialog).getByRole("link", { name: "Analytics" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("dismisses an open mobile drawer when the viewport crosses into desktop", async () => {
    const viewport = installDesktopMediaQuery(false);
    const user = userEvent.setup();
    renderShell();
    const trigger = screen.getByRole("button", { name: "Open navigation" });

    await user.click(trigger);
    expect(await screen.findByRole("dialog", { name: "Trader navigation" })).toBeVisible();

    act(() => viewport.setDesktop(true));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(trigger).toHaveAttribute("aria-controls", "trader-desktop-navigation");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });
});
