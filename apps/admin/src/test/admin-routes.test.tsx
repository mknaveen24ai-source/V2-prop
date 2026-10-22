import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ThemeProvider } from "@propfirm/ui/theme";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { describe, expect, it } from "vitest";
import { App } from "../app/app";
import {
  adminSession,
  defaultHandler,
  fail,
  installFetch,
  ok,
  payment,
  trader,
  traderDetail,
} from "./fixtures";

function open(path: string) {
  return render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={[path]}>
          <App />
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}

describe("admin foundation", () => {
  it("boots the standalone route tree in dark mode and toggles light mode", async () => {
    installFetch(defaultHandler);
    open("/");
    expect(await screen.findByRole("heading", { name: "Admin dashboard" })).toBeInTheDocument();
    expect(document.documentElement.dataset["theme"]).toBe("dark");
    fireEvent.click(screen.getByRole("button", { name: "Switch to light theme" }));
    expect(document.documentElement.dataset["theme"]).toBe("light");
  });

  it("keeps routes on the admin origin and shows a real unknown-route state", () => {
    open("/admin/traders");
    expect(screen.getByRole("heading", { name: "Page not found" })).toBeInTheDocument();
    expect(screen.queryByText("Trader directory")).not.toBeInTheDocument();
  });

  it("offers mobile sheet navigation", async () => {
    installFetch(defaultHandler);
    open("/");
    await screen.findByRole("heading", { name: "Admin dashboard" });
    fireEvent.click(screen.getByRole("button", { name: "Open navigation" }));
    expect(await screen.findByRole("dialog", { name: "Admin navigation" })).toBeInTheDocument();
  });
});

describe("admin authentication", () => {
  it("enters the guarded app directly after an authenticated local password login", async () => {
    const { calls } = installFetch((url) =>
      url.pathname.endsWith("/auth/login")
        ? ok({ twoFactorRequired: false, authenticated: true })
        : defaultHandler(url),
    );
    open("/login");
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "admin@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "valid" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("heading", { name: "Admin dashboard" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Six-digit authenticator code")).not.toBeInTheDocument();
    expect(calls.some((call) => call.url.pathname.endsWith("/auth/verify-2fa"))).toBe(false);
    expect(calls.some((call) => call.url.pathname.endsWith("/auth/sessions"))).toBe(true);
  });

  it("shows an invalid login error and clears the password", async () => {
    installFetch((url) =>
      url.pathname.endsWith("/auth/login")
        ? fail(401, "ADMIN_LOGIN_INVALID", "Invalid credentials")
        : defaultHandler(url),
    );
    open("/login");
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "admin@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByText("Invalid credentials")).toBeInTheDocument();
    expect(screen.getByLabelText("Password")).toHaveValue("");
  });

  it("uses TOTP or recovery code exclusively, sends CSRF, and enters the guarded app", async () => {
    document.cookie = "pf_csrf=test-csrf";
    const { calls } = installFetch((url) => {
      if (url.pathname.endsWith("/auth/login"))
        return ok({ twoFactorRequired: true, challengeExpiresAt: "2026-09-19T12:00:00.000Z" });
      if (url.pathname.endsWith("/auth/verify-2fa")) return ok({ authenticated: true });
      return defaultHandler(url);
    });
    open("/login");
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "admin@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "valid" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByLabelText("Six-digit authenticator code")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Use recovery code" }));
    fireEvent.change(screen.getByLabelText("Recovery code"), {
      target: { value: "1234567890abcdef" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify and sign in" }));
    expect(await screen.findByRole("heading", { name: "Admin dashboard" })).toBeInTheDocument();
    const verify = calls.find((call) => call.url.pathname.endsWith("/auth/verify-2fa"));
    expect(JSON.parse(typeof verify?.init.body === "string" ? verify.init.body : "")).toEqual({
      recoveryCode: "1234567890abcdef",
    });
    expect((verify?.init.headers as Headers).get("x-csrf-token")).toBe("test-csrf");
  });

  it("submits exactly a six-digit TOTP without storing an auth token", async () => {
    const { calls } = installFetch((url) => {
      if (url.pathname.endsWith("/auth/login"))
        return ok({ twoFactorRequired: true, challengeExpiresAt: "2026-09-19T12:00:00.000Z" });
      if (url.pathname.endsWith("/auth/verify-2fa")) return ok({ authenticated: true });
      return defaultHandler(url);
    });
    open("/login");
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "admin@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "valid" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.change(await screen.findByLabelText("Six-digit authenticator code"), {
      target: { value: "123456" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Verify and sign in" }));
    expect(await screen.findByRole("heading", { name: "Admin dashboard" })).toBeInTheDocument();
    const verify = calls.find((call) => call.url.pathname.endsWith("/auth/verify-2fa"));
    expect(JSON.parse(typeof verify?.init.body === "string" ? verify.init.body : "")).toEqual({
      code: "123456",
    });
    expect(
      Object.keys(localStorage).every((key) => !key.includes("token") && !key.includes("admin")),
    ).toBe(true);
  });

  it("probes the session on direct navigation and redirects after 401 and failed refresh", async () => {
    const { calls } = installFetch((url) =>
      url.pathname.endsWith("/auth/sessions") || url.pathname.endsWith("/auth/refresh")
        ? fail(401, "AUTHENTICATION_REQUIRED", "Expired")
        : defaultHandler(url),
    );
    open("/traders");
    expect(
      await screen.findByRole("heading", { name: "Sign in to operations" }),
    ).toBeInTheDocument();
    expect(calls.filter((call) => call.url.pathname.endsWith("/auth/refresh"))).toHaveLength(1);
    expect(calls.every((call) => !call.url.pathname.endsWith("/users"))).toBe(true);
  });

  it("logs out through the admin endpoint", async () => {
    const { calls } = installFetch((url) =>
      url.pathname.endsWith("/auth/logout") ? ok({ loggedOut: true }) : defaultHandler(url),
    );
    open("/");
    await screen.findByRole("heading", { name: "Admin dashboard" });
    fireEvent.click(screen.getAllByRole("button", { name: "Sign out" })[0]!);
    expect(
      await screen.findByRole("heading", { name: "Sign in to operations" }),
    ).toBeInTheDocument();
    expect(calls.some((call) => call.url.pathname.endsWith("/auth/logout"))).toBe(true);
  });
});

describe("dashboard", () => {
  it("renders only real preview records and links", async () => {
    installFetch(defaultHandler);
    open("/");
    expect(await screen.findByText(trader.email)).toBeInTheDocument();
    expect(await screen.findByText(payment.paymentId)).toBeInTheDocument();
    expect(screen.getByText(/The admin API returned 1 session/)).toBeInTheDocument();
    expect(screen.queryByText(/revenue|platform P&L|trade volume/i)).not.toBeInTheDocument();
  });

  it("shows partial endpoint failure without synthetic data", async () => {
    installFetch((url) =>
      url.pathname.endsWith("/payments")
        ? fail(500, "ERROR", "Queue unavailable")
        : defaultHandler(url),
    );
    open("/");
    expect(await screen.findByText("Queue unavailable")).toBeInTheDocument();
    expect(await screen.findByText(trader.email)).toBeInTheDocument();
  });
});

describe("traders", () => {
  it("lists bounded summary rows without fake next-page controls", async () => {
    const { calls } = installFetch(defaultHandler);
    open("/traders");
    expect(await screen.findByText(trader.email)).toBeInTheDocument();
    expect(screen.getByText(/Showing up to 50 matching traders/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Next" })).not.toBeInTheDocument();
    expect(calls.filter((call) => call.url.pathname.endsWith("/users"))).toHaveLength(1);
    expect(calls.some((call) => call.url.pathname.endsWith(`/users/${trader.id}`))).toBe(false);
  });

  it("opens a trader from the table row by keyboard", async () => {
    installFetch(defaultHandler);
    open("/traders");
    const row = await screen.findByRole("row", { name: `Open trader ${trader.displayNumber}` });
    fireEvent.keyDown(row, { key: "Enter" });
    expect(await screen.findByText("Record counts")).toBeInTheDocument();
  });

  it("debounces POST search and sends CSRF", async () => {
    document.cookie = "pf_csrf=search-csrf";
    const { calls } = installFetch(defaultHandler);
    open("/traders");
    await screen.findByText(trader.email);
    fireEvent.change(screen.getByLabelText("Search traders"), { target: { value: "ava" } });
    expect(calls.filter((call) => call.url.pathname.endsWith("/users/search"))).toHaveLength(0);
    await waitFor(
      () =>
        expect(calls.filter((call) => call.url.pathname.endsWith("/users/search"))).toHaveLength(1),
      { timeout: 1200 },
    );
    const call = calls.find((item) => item.url.pathname.endsWith("/users/search"))!;
    expect(JSON.parse(typeof call.init.body === "string" ? call.init.body : "")).toMatchObject({
      query: "ava",
      limit: 50,
    });
    expect((call.init.headers as Headers).get("x-csrf-token")).toBe("search-csrf");
  });

  it("keeps the newest search when an older response arrives late", async () => {
    let resolveOld: ((response: Response) => void) | undefined;
    installFetch((url, init) => {
      if (url.pathname.endsWith("/users/search")) {
        const body: unknown = JSON.parse(typeof init.body === "string" ? init.body : "{}");
        return typeof body === "object" && body !== null && "query" in body && body.query === "old"
          ? new Promise<Response>((resolve) => {
              resolveOld = resolve;
            })
          : ok([]);
      }
      return defaultHandler(url);
    });
    open("/traders");
    await screen.findByText(trader.email);
    fireEvent.change(screen.getByLabelText("Search traders"), { target: { value: "old" } });
    await waitFor(() => expect(resolveOld).toBeDefined(), { timeout: 1200 });
    fireEvent.change(screen.getByLabelText("Search traders"), { target: { value: "new" } });
    await waitFor(
      () => expect(screen.getByText("No traders match these filters.")).toBeInTheDocument(),
      { timeout: 1200 },
    );
    resolveOld?.(ok([trader]));
    await waitFor(() => expect(screen.queryByText(trader.email)).not.toBeInTheDocument());
  });

  it("applies supported filters with a maximum limit of 100", async () => {
    const { calls } = installFetch(defaultHandler);
    open("/traders");
    await screen.findByText(trader.email);
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "ACTIVE" } });
    fireEvent.change(screen.getByLabelText("Result limit"), { target: { value: "100" } });
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.url.pathname.endsWith("/users") &&
            call.url.searchParams.get("limit") === "100" &&
            call.url.searchParams.get("status") === "ACTIVE",
        ),
      ).toBe(true),
    );
    expect(screen.getByText(/Showing up to 100 matching traders/)).toBeInTheDocument();
  });

  it("renders detail counts, long session fields, and only supported controls", async () => {
    installFetch(defaultHandler);
    open(`/traders/${trader.id}`);
    expect(await screen.findByText(`#${trader.displayNumber}`)).toBeInTheDocument();
    expect(await screen.findByText(/phone-1/)).toBeInTheDocument();
    expect(screen.getByText("Record counts")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /edit balance|delete user|pass challenge/i }),
    ).not.toBeInTheDocument();
  });

  it("requires a suspension reason and refreshes after the server succeeds", async () => {
    let active = true;
    const { calls } = installFetch((url) => {
      if (url.pathname.endsWith(`/users/${trader.id}/suspend`)) {
        active = false;
        return ok({ status: "SUSPENDED" });
      }
      if (url.pathname.endsWith(`/users/${trader.id}`))
        return ok({ ...traderDetail, status: active ? "ACTIVE" : "SUSPENDED" });
      return defaultHandler(url);
    });
    open(`/traders/${trader.id}`);
    fireEvent.click(await screen.findByRole("button", { name: "Suspend trader" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Suspend trader" });
    expect(within(dialog).getByRole("button", { name: "Suspend trader" })).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText(/Reason/), {
      target: { value: "Policy review" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Suspend trader" }));
    expect(await screen.findByRole("button", { name: "Reactivate trader" })).toBeInTheDocument();
    expect(calls.filter((call) => call.url.pathname.endsWith(`/users/${trader.id}`))).toHaveLength(
      2,
    );
  });

  it("reactivates and signs out trader sessions with reasons and authoritative refresh", async () => {
    let status = "SUSPENDED";
    const { calls } = installFetch((url) => {
      if (url.pathname.endsWith(`/users/${trader.id}/reactivate`)) {
        status = "ACTIVE";
        return ok({ status });
      }
      if (url.pathname.endsWith(`/users/${trader.id}/logout-all`)) return ok({ loggedOut: true });
      if (url.pathname.endsWith(`/users/${trader.id}`)) return ok({ ...traderDetail, status });
      return defaultHandler(url);
    });
    open(`/traders/${trader.id}`);
    fireEvent.click(await screen.findByRole("button", { name: "Reactivate trader" }));
    const reactivate = await screen.findByRole("alertdialog", { name: "Reactivate trader" });
    fireEvent.change(within(reactivate).getByLabelText(/Reason/), {
      target: { value: "Resolved" },
    });
    fireEvent.click(within(reactivate).getByRole("button", { name: "Reactivate trader" }));
    expect(await screen.findByRole("button", { name: "Suspend trader" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign out all trader sessions" }));
    const signout = await screen.findByRole("alertdialog", {
      name: "Sign out all trader sessions",
    });
    fireEvent.change(within(signout).getByLabelText(/Reason/), {
      target: { value: "Device lost" },
    });
    fireEvent.click(within(signout).getByRole("button", { name: "Sign out all sessions" }));
    await waitFor(() =>
      expect(
        calls.filter((call) => call.url.pathname.endsWith(`/users/${trader.id}/sessions`)),
      ).toHaveLength(2),
    );
    expect(
      calls.some(
        (call) =>
          call.url.pathname.endsWith(`/users/${trader.id}/logout-all`) &&
          call.init.method === "POST",
      ),
    ).toBe(true);
  });
});

describe("security", () => {
  it("renders sessions, revokes with confirmation, and re-fetches", async () => {
    document.cookie = "pf_csrf=security-csrf";
    const { calls } = installFetch((url) =>
      url.pathname.endsWith(`/auth/sessions/${adminSession.id}`)
        ? ok({ revoked: true })
        : defaultHandler(url),
    );
    open("/security");
    expect(await screen.findByText(adminSession.id)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Revoke session" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog", { name: "Revoke admin session" })).getByRole(
        "button",
        { name: "Revoke session" },
      ),
    );
    await waitFor(() =>
      expect(calls.filter((call) => call.url.pathname.endsWith("/auth/sessions"))).toHaveLength(3),
    );
    expect(
      calls.find((call) => call.url.pathname.endsWith(`/auth/sessions/${adminSession.id}`))?.init
        .method,
    ).toBe("DELETE");
    expect(
      (
        calls.find((call) => call.url.pathname.endsWith(`/auth/sessions/${adminSession.id}`))?.init
          .headers as Headers
      ).get("x-csrf-token"),
    ).toBe("security-csrf");
  });

  it("signs out all sessions after strong confirmation", async () => {
    const { calls } = installFetch((url) =>
      url.pathname.endsWith("/auth/logout-all") ? ok({ loggedOut: true }) : defaultHandler(url),
    );
    open("/security");
    await screen.findByRole("heading", { name: "Admin security" });
    fireEvent.click(screen.getByRole("button", { name: "Sign out all admin sessions" }));
    fireEvent.click(
      within(
        await screen.findByRole("alertdialog", { name: "Sign out all admin sessions" }),
      ).getByRole("button", { name: "Sign out all sessions" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Sign in to operations" }),
    ).toBeInTheDocument();
    expect(calls.some((call) => call.url.pathname.endsWith("/auth/logout-all"))).toBe(true);
  });
});
