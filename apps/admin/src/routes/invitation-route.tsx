import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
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
import { DateValue, Notice, ResourcePanel } from "../components/ui";
import { errorMessage, useResource } from "../hooks/use-resource";
import { completeAdminInvitation, setupAdminInvitation } from "../lib/invitation-api";

export function InvitationRoute() {
  const location = useLocation();
  const navigate = useNavigate();
  const [token] = useState(() => new URLSearchParams(location.hash.slice(1)).get("token"));
  const load = useCallback(
    (signal: AbortSignal) =>
      token === null
        ? Promise.reject(new Error("This invitation link is missing its token."))
        : setupAdminInvitation(token, signal),
    [token],
  );
  const invitation = useResource(load);
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [totpCode, setTotpCode] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<readonly string[] | null>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    if (token !== null) void navigate("/invitation", { replace: true });
  }, [navigate, token]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || token === null || invitation.data === null) return;
    if (password !== confirmation) {
      setFailure("The passwords do not match.");
      return;
    }
    if (!/^\d{6}$/.test(totpCode.trim())) {
      setFailure("Enter the six-digit code from your authenticator.");
      return;
    }
    setPending(true);
    setFailure(null);
    try {
      const codes = await completeAdminInvitation({
        token,
        password,
        totpCode: totpCode.trim(),
      });
      setPassword("");
      setConfirmation("");
      setTotpCode("");
      setRecoveryCodes(codes);
    } catch (error) {
      setFailure(errorMessage(error));
      setTotpCode("");
    } finally {
      setPending(false);
    }
  }

  return (
    <main className="grid min-h-dvh place-items-center bg-background p-4 sm:p-8">
      <div className="absolute right-4 top-4">
        <ThemeToggle />
      </div>
      <div className="w-full max-w-lg space-y-6">
        <div className="flex items-center justify-between gap-4">
          <PropVenturasBrand size="md" />
          <span className="rounded border border-border-strong px-2 py-1 text-xs font-semibold text-foreground-secondary">
            Admin access
          </span>
        </div>
        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h1 className="text-xl">
                {recoveryCodes === null ? "Set up your Admin account" : "Save your recovery codes"}
              </h1>
            </CardTitle>
            <CardDescription>
              {recoveryCodes === null
                ? "Choose a password and connect an authenticator before signing in."
                : "These codes are shown once. Keep them somewhere private before continuing."}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {recoveryCodes !== null ? (
              <>
                <ol className="grid grid-cols-1 gap-2 rounded-md border border-border p-4 font-mono text-sm sm:grid-cols-2">
                  {recoveryCodes.map((code) => (
                    <li key={code} className="break-all">
                      {code}
                    </li>
                  ))}
                </ol>
                <Button asChild className="w-full">
                  <Link to="/login">I saved my codes. Go to sign in</Link>
                </Button>
              </>
            ) : (
              <ResourcePanel
                loading={invitation.loading}
                error={invitation.error}
                onRetry={invitation.reload}
              >
                {invitation.data !== null && (
                  <form onSubmit={(event) => void submit(event)} className="space-y-5">
                    <p className="text-sm text-foreground-secondary">
                      Invitation for{" "}
                      <strong className="text-foreground">{invitation.data.email}</strong>
                      . Expires <DateValue value={invitation.data.expiresAt} />.
                    </p>
                    <div className="space-y-2 rounded-md border border-border p-4">
                      <p className="text-sm font-medium">Add this key to your authenticator</p>
                      <code className="block break-all rounded bg-muted p-2 text-sm select-all">
                        {invitation.data.totpSecret}
                      </code>
                      <p className="text-xs text-foreground-secondary">
                        Choose a time-based six-digit account, then enter its current code below.
                      </p>
                    </div>
                    {failure && (
                      <Notice title="Account setup failed" variant="destructive">
                        {failure}
                      </Notice>
                    )}
                    <div className="space-y-2">
                      <label htmlFor="new-password" className="text-sm font-medium">
                        New password
                      </label>
                      <Input
                        id="new-password"
                        type="password"
                        autoComplete="new-password"
                        minLength={12}
                        maxLength={256}
                        required
                        value={password}
                        onChange={(event) => setPassword(event.target.value)}
                        disabled={pending}
                      />
                    </div>
                    <div className="space-y-2">
                      <label htmlFor="confirm-password" className="text-sm font-medium">
                        Confirm password
                      </label>
                      <Input
                        id="confirm-password"
                        type="password"
                        autoComplete="new-password"
                        minLength={12}
                        maxLength={256}
                        required
                        value={confirmation}
                        onChange={(event) => setConfirmation(event.target.value)}
                        disabled={pending}
                      />
                    </div>
                    <div className="space-y-2">
                      <label htmlFor="authenticator-code" className="text-sm font-medium">
                        Authenticator code
                      </label>
                      <Input
                        id="authenticator-code"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        pattern="[0-9]{6}"
                        maxLength={6}
                        required
                        value={totpCode}
                        onChange={(event) => setTotpCode(event.target.value)}
                        disabled={pending}
                      />
                    </div>
                    <Button type="submit" className="w-full" disabled={pending}>
                      {pending ? "Setting up…" : "Set up Admin account"}
                    </Button>
                  </form>
                )}
              </ResourcePanel>
            )}
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
