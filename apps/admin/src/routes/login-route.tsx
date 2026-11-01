import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { PropVenturasBrand } from "@propfirm/ui/brand";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { Input } from "@propfirm/ui/components/input";
import { ThemeToggle } from "@propfirm/ui/theme-toggle";
import { login, verify2fa } from "../lib/admin-api";
import { DateValue, Notice } from "../components/ui";

export function LoginRoute() {
  const navigate = useNavigate();
  const [stage, setStage] = useState<"password" | "factor">("password");
  const [mode, setMode] = useState<"totp" | "recovery">("totp");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [factor, setFactor] = useState("");
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submitPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    const submittedPassword = password;
    setPassword("");
    try {
      const result = await login(email.trim(), submittedPassword);
      if (!result.twoFactorRequired) {
        void navigate("/", { replace: true });
        return;
      }
      setExpiresAt(result.challengeExpiresAt);
      setStage("factor");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Sign in failed.");
    } finally {
      setPending(false);
    }
  }
  async function submitFactor(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const value = factor.trim();
    if (mode === "totp" && !/^\d{6}$/.test(value)) {
      setError("Enter the six-digit authenticator code.");
      return;
    }
    if (mode === "recovery" && (value.length < 16 || value.length > 256)) {
      setError("Enter a valid recovery code.");
      return;
    }
    setPending(true);
    setError(null);
    try {
      await verify2fa(mode === "totp" ? { code: value } : { recoveryCode: value });
      setFactor("");
      void navigate("/", { replace: true });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Verification failed.");
    } finally {
      setPending(false);
    }
  }
  function reset() {
    setStage("password");
    setMode("totp");
    setFactor("");
    setExpiresAt(null);
    setError(null);
  }
  return (
    <main className="grid min-h-dvh place-items-center bg-background p-4 sm:p-8">
      <div className="absolute right-4 top-4">
        <ThemeToggle />
      </div>
      <div className="w-full max-w-md space-y-6">
        <div className="flex items-center justify-between gap-4">
          <PropVenturasBrand size="md" />
          <span className="rounded border border-border-strong px-2 py-1 text-xs font-semibold tracking-wide text-foreground-secondary">
            ADMIN
          </span>
        </div>
        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h1 className="text-xl">
                {stage === "password" ? "Sign in to operations" : "Verify your identity"}
              </h1>
            </CardTitle>
            <CardDescription>
              {stage === "password"
                ? "Use your Admin credentials."
                : "Enter a code from your authenticator app or a recovery code."}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {error && (
              <Notice title="Could not continue" variant="destructive">
                {error}
              </Notice>
            )}
            {stage === "password" ? (
              <form onSubmit={(event) => void submitPassword(event)} className="space-y-4">
                <div className="space-y-2">
                  <label htmlFor="email" className="text-sm font-medium">
                    Email
                  </label>
                  <Input
                    id="email"
                    type="email"
                    autoComplete="username"
                    required
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    disabled={pending}
                  />
                </div>
                <div className="space-y-2">
                  <label htmlFor="password" className="text-sm font-medium">
                    Password
                  </label>
                  <Input
                    id="password"
                    type="password"
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    disabled={pending}
                  />
                </div>
                <Button className="w-full" type="submit" disabled={pending}>
                  {pending ? "Checking…" : "Continue"}
                </Button>
              </form>
            ) : (
              <form onSubmit={(event) => void submitFactor(event)} className="space-y-4">
                <p className="text-xs text-foreground-secondary">
                  Challenge expires: <DateValue value={expiresAt} />
                </p>
                <div className="space-y-2">
                  <label htmlFor="second-factor" className="text-sm font-medium">
                    {mode === "totp" ? "Six-digit authenticator code" : "Recovery code"}
                  </label>
                  <Input
                    id="second-factor"
                    value={factor}
                    onChange={(event) => setFactor(event.target.value)}
                    inputMode={mode === "totp" ? "numeric" : "text"}
                    autoComplete="one-time-code"
                    maxLength={mode === "totp" ? 6 : 256}
                    aria-invalid={error !== null}
                    disabled={pending}
                    required
                  />
                </div>
                <Button className="w-full" type="submit" disabled={pending}>
                  {pending ? "Verifying…" : "Verify and sign in"}
                </Button>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setFactor("");
                      setError(null);
                      setMode(mode === "totp" ? "recovery" : "totp");
                    }}
                    disabled={pending}
                  >
                    {mode === "totp" ? "Use recovery code" : "Use authenticator code"}
                  </Button>
                  <Button type="button" variant="ghost" onClick={reset} disabled={pending}>
                    Back to login
                  </Button>
                </div>
              </form>
            )}
          </CardContent>
        </Card>
        <p className="text-center text-xs text-muted-foreground">Restricted operations access</p>
      </div>
    </main>
  );
}
