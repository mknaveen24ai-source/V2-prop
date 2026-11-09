import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { PropVenturasBrand } from "@propfirm/ui/brand";
import { Button } from "@propfirm/ui/components/button";
import { Input } from "@propfirm/ui/components/input";
import { ThemeToggle } from "@propfirm/ui/theme-toggle";
import { login } from "../lib/support-api";
import { SupportApiError } from "../lib/api-client";

export function LoginRoute() {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await login(email.trim(), password);
      void navigate("/", { replace: true });
    } catch (failure) {
      setError(
        failure instanceof SupportApiError && failure.status === 429
          ? "Too many login attempts. Please retry later."
          : failure instanceof Error
            ? failure.message
            : "Login failed.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="min-h-dvh bg-background text-foreground">
      <header className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5">
        <PropVenturasBrand size="sm" />
        <ThemeToggle />
      </header>
      <div className="mx-auto flex min-h-[calc(100dvh-4rem)] max-w-6xl items-center justify-center px-5 py-10">
        <section
          className="w-full max-w-md rounded-xl border border-border bg-card p-6 shadow-card sm:p-8"
          aria-labelledby="login-title"
        >
          <p className="text-sm font-medium text-brand-text">Support Operations</p>
          <h1 id="login-title" className="mt-2 text-2xl font-semibold">
            Sign in
          </h1>
          <p className="mt-1 text-sm text-foreground-secondary">
            Use your support agent credentials.
          </p>
          <form className="mt-7 space-y-5" onSubmit={(event) => void submit(event)}>
            <div>
              <label className="text-sm font-medium" htmlFor="email">
                Email
              </label>
              <Input
                id="email"
                type="email"
                autoComplete="username"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                className="mt-2"
              />
            </div>
            <div>
              <label className="text-sm font-medium" htmlFor="password">
                Password
              </label>
              <Input
                id="password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className="mt-2"
              />
            </div>
            {error && (
              <p id="login-error" role="alert" className="text-sm text-danger">
                {error}
              </p>
            )}
            <Button
              className="min-h-11 w-full"
              disabled={busy}
              type="submit"
              aria-describedby={error ? "login-error" : undefined}
            >
              {busy ? "Signing in…" : "Sign in"}
            </Button>
          </form>
        </section>
      </div>
    </main>
  );
}
