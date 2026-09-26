import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { describe, expect, it } from "vitest";
import { App } from "../app/app";
import { installFetch, ok } from "./fixtures";

function LocationProbe() {
  const location = useLocation();
  return (
    <output data-testid="location">{`${location.pathname}${location.search}${location.hash}`}</output>
  );
}

function open(path: string) {
  return render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={[path]}>
          <LocationProbe />
          <App />
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}

describe("Admin invitation route", () => {
  it("consumes a fragment token, sets up TOTP, and shows one-time recovery codes", async () => {
    const token = "i".repeat(43);
    const { calls } = installFetch((url) => {
      if (url.pathname.endsWith("/invitations/setup"))
        return ok({
          email: "invited@example.test",
          totpSecret: "AUTHENTICATORKEY",
          expiresAt: "2026-10-01T00:00:00.000Z",
        });
      if (url.pathname.endsWith("/invitations/complete"))
        return ok({ activated: true, recoveryCodes: ["recovery-code-1", "recovery-code-2"] });
      throw new Error(`Unexpected request: ${url.pathname}`);
    });
    open(`/invitation#token=${token}`);

    expect(await screen.findByText("invited@example.test")).toBeVisible();
    await waitFor(() => expect(screen.getByTestId("location")).toHaveTextContent("/invitation"));
    expect(screen.getByTestId("location")).not.toHaveTextContent(token);
    expect(screen.getByText("AUTHENTICATORKEY")).toBeVisible();
    fireEvent.change(screen.getByLabelText("New password"), {
      target: { value: "strong-password-123" },
    });
    fireEvent.change(screen.getByLabelText("Confirm password"), {
      target: { value: "strong-password-123" },
    });
    fireEvent.change(screen.getByLabelText("Authenticator code"), { target: { value: "123456" } });
    fireEvent.click(screen.getByRole("button", { name: "Set up Admin account" }));

    expect(await screen.findByText("recovery-code-1")).toBeVisible();
    expect(screen.getByText("recovery-code-2")).toBeVisible();
    expect(calls.map((call) => call.url.pathname)).toEqual([
      "/api/v1/admin/invitations/setup",
      "/api/v1/admin/invitations/complete",
    ]);
    expect(calls.every((call) => call.url.search === "" && call.url.hash === "")).toBe(true);
    expect(JSON.parse(calls[1]?.init.body as string)).toMatchObject({ token, totpCode: "123456" });
  });

  it("shows a missing-link error without calling the API", async () => {
    const { calls } = installFetch(() => {
      throw new Error("Unexpected request");
    });
    open("/invitation");
    expect(await screen.findByText("This invitation link is missing its token.")).toBeVisible();
    expect(calls).toHaveLength(0);
  });
});
