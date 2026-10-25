import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@propfirm/ui/components/tooltip";
import { ThemeProvider } from "@propfirm/ui/theme";
import { ForgotPasswordRoute } from "../routes/forgot-password-route";
import { LoginRoute } from "../routes/login-route";
import { RegisterRoute } from "../routes/register-route";
import { ResetPasswordRoute } from "../routes/reset-password-route";
import { VerifyEmailRoute } from "../routes/verify-email-route";

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json");
  return new Response(JSON.stringify(body), { ...init, headers });
}

function success(flag: string): Response {
  return jsonResponse({ data: { [flag]: true }, meta: { requestId: "test-request" } });
}

function renderRoutes(initialEntry: string) {
  return render(
    <ThemeProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={[initialEntry]}>
          <Routes>
            <Route path="/login" element={<LoginRoute />} />
            <Route path="/register" element={<RegisterRoute />} />
            <Route path="/verify-email" element={<VerifyEmailRoute />} />
            <Route path="/forgot-password" element={<ForgotPasswordRoute />} />
            <Route path="/reset-password" element={<ResetPasswordRoute />} />
            <Route path="/app" element={<h1>Trader destination</h1>} />
          </Routes>
        </MemoryRouter>
      </TooltipProvider>
    </ThemeProvider>,
  );
}

describe("public trader auth routes", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test");
  });

  it.each([
    ["/login", "Login — Prop Venturas"],
    ["/register", "Create Account — Prop Venturas"],
    ["/verify-email", "Verify Email — Prop Venturas"],
    ["/forgot-password", "Reset Access — Prop Venturas"],
    ["/reset-password", "Reset Password — Prop Venturas"],
  ])("renders shared Prop Venturas identity and metadata on %s", (path, title) => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>());
    renderRoutes(path);

    expect(screen.getByRole("link", { name: "Prop Venturas home" })).toHaveTextContent(
      "Prop Venturas",
    );
    const overview = screen.getByRole("complementary", {
      name: "Secure account access overview",
    });
    expect(overview).toHaveTextContent("Prop VenturasFUND TRADERS FURTHER");
    expect(overview.querySelector('[data-prop-venturas-brand="lockup"]')).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(document.title).toBe(title);
    expect(document.body).not.toHaveTextContent(/[®™]/);
  });

  it("submits login to the real contract and routes successful auth to /app", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.fn<typeof fetch>().mockResolvedValue(success("authenticated"));
    vi.stubGlobal("fetch", fetchSpy);
    renderRoutes("/login");

    await user.type(screen.getByLabelText("Email"), "trader@example.test");
    await user.type(screen.getByLabelText("Password"), "correct horse battery");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("heading", { name: "Trader destination" })).toBeVisible();
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://api.example.test/api/v1/auth/login",
      expect.objectContaining({
        credentials: "include",
        method: "POST",
        body: JSON.stringify({
          email: "trader@example.test",
          password: "correct horse battery",
        }),
      }),
    );
  });

  it("shows a safe backend login error without routing", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse(
          {
            error: { code: "INVALID_CREDENTIALS", message: "Invalid email or password" },
            meta: { requestId: "failed-login" },
          },
          { status: 401 },
        ),
      ),
    );
    renderRoutes("/login");

    await user.type(screen.getByLabelText("Email"), "trader@example.test");
    await user.type(screen.getByLabelText("Password"), "wrong password");
    await user.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByText("Invalid email or password")).toBeVisible();
    expect(screen.getByRole("heading", { name: /Welcome back/i })).toBeVisible();
  });

  it("toggles password visibility without changing password-manager semantics", async () => {
    const user = userEvent.setup();
    vi.stubGlobal("fetch", vi.fn<typeof fetch>());
    renderRoutes("/login");
    const input = screen.getByLabelText("Password");

    expect(input).toHaveAttribute("type", "password");
    expect(input).toHaveAttribute("autocomplete", "current-password");
    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(input).toHaveAttribute("type", "text");
    await user.click(screen.getByRole("button", { name: "Hide password" }));
    expect(input).toHaveAttribute("type", "password");
  });

  it("submits every exact registration field and continues to email verification", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.fn<typeof fetch>().mockResolvedValue(success("accepted"));
    vi.stubGlobal("fetch", fetchSpy);
    renderRoutes("/register");

    await user.type(screen.getByLabelText("First name"), "Avery");
    await user.type(screen.getByLabelText("Last name"), "Stone");
    await user.type(screen.getByLabelText("Email"), "avery@example.test");
    await user.type(screen.getByLabelText("Country code"), "in");
    await user.type(screen.getByLabelText("Password", { exact: true }), "twelve-char-password");
    await user.type(screen.getByLabelText("Confirm password"), "twelve-char-password");
    await user.click(screen.getByRole("checkbox", { name: "I accept the Terms." }));
    await user.click(screen.getByRole("checkbox", { name: "I accept the Privacy Notice." }));
    await user.click(screen.getByRole("checkbox", { name: "I accept the Risk Disclosure." }));
    await user.click(
      screen.getByRole("checkbox", { name: "Send me product and platform updates." }),
    );
    await user.click(screen.getByRole("button", { name: "Create account" }));

    expect(await screen.findByRole("heading", { name: "Verify your email." })).toBeVisible();
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://api.example.test/api/v1/auth/register",
      expect.objectContaining({
        credentials: "include",
        method: "POST",
        body: JSON.stringify({
          firstName: "Avery",
          lastName: "Stone",
          email: "avery@example.test",
          country: "IN",
          password: "twelve-char-password",
          passwordConfirmation: "twelve-char-password",
          acceptTerms: true,
          acceptPrivacy: true,
          acceptRiskDisclosure: true,
          acceptMarketing: true,
        }),
      }),
    );
  });

  it("verifies the query-string token through the email verification endpoint", async () => {
    const token = "v".repeat(32);
    const fetchSpy = vi.fn<typeof fetch>().mockResolvedValue(success("verified"));
    vi.stubGlobal("fetch", fetchSpy);
    renderRoutes(`/verify-email#token=${token}`);

    expect(await screen.findByText("Email verified")).toBeVisible();
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://api.example.test/api/v1/auth/verify-email",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ token }) }),
    );
  });

  it("requests a fresh email verification link without a client-only cooldown", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.fn<typeof fetch>().mockResolvedValue(success("accepted"));
    vi.stubGlobal("fetch", fetchSpy);
    renderRoutes("/verify-email");

    await user.type(screen.getByLabelText("Email"), "trader@example.test");
    await user.click(screen.getByRole("button", { name: "Request a fresh link" }));

    expect(await screen.findByText("Verification email requested")).toBeVisible();
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://api.example.test/api/v1/auth/resend-verification",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ email: "trader@example.test" }),
      }),
    );
  });

  it("submits forgot password and uses privacy-safe confirmation copy", async () => {
    const user = userEvent.setup();
    const fetchSpy = vi.fn<typeof fetch>().mockResolvedValue(success("accepted"));
    vi.stubGlobal("fetch", fetchSpy);
    renderRoutes("/forgot-password");

    await user.type(screen.getByLabelText("Email"), "unknown@example.test");
    await user.click(screen.getByRole("button", { name: "Send reset link" }));

    expect(
      await screen.findByText(/If an account exists for that email, a password reset link/i),
    ).toBeVisible();
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://api.example.test/api/v1/auth/forgot-password",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ email: "unknown@example.test" }),
      }),
    );
  });

  it("submits the reset token and exact new-password contract", async () => {
    const user = userEvent.setup();
    const token = "r".repeat(32);
    const fetchSpy = vi.fn<typeof fetch>().mockResolvedValue(success("reset"));
    vi.stubGlobal("fetch", fetchSpy);
    renderRoutes(`/reset-password#token=${token}`);

    await user.type(screen.getByLabelText("New password"), "a-new-secure-password");
    await user.type(screen.getByLabelText("Confirm new password"), "a-new-secure-password");
    await user.click(screen.getByRole("button", { name: "Set new password" }));

    expect(await screen.findByText("Password reset")).toBeVisible();
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://api.example.test/api/v1/auth/reset-password",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          token,
          password: "a-new-secure-password",
          passwordConfirmation: "a-new-secure-password",
        }),
      }),
    );
  });

  it("surfaces an expired reset-token API error safely", async () => {
    const user = userEvent.setup();
    const token = "x".repeat(32);
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse(
          {
            error: {
              code: "PASSWORD_RESET_TOKEN_INVALID",
              message: "Password reset token is invalid or expired",
            },
            meta: { requestId: "expired-reset" },
          },
          { status: 400 },
        ),
      ),
    );
    renderRoutes(`/reset-password?token=${token}`);

    await user.type(screen.getByLabelText("New password"), "a-new-secure-password");
    await user.type(screen.getByLabelText("Confirm new password"), "a-new-secure-password");
    await user.click(screen.getByRole("button", { name: "Set new password" }));

    await waitFor(() =>
      expect(screen.getByText("Password reset token is invalid or expired")).toBeVisible(),
    );
  });
});
