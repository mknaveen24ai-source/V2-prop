import { useEffect, useState } from "react";
import { AlertCircleIcon, ArrowRightIcon, CheckCircle2Icon } from "lucide-react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { Button } from "@propfirm/ui/components/button";
import { Spinner } from "@propfirm/ui/components/spinner";
import { PasswordField } from "../components/password-field";
import { PublicAuthLayout } from "../components/public-auth-layout";
import { useDocumentMeta } from "../hooks/use-document-meta";
import { requestErrorMessage } from "../lib/form-utils";
import { resetTraderPassword } from "../lib/public-api";

interface ResetErrors {
  readonly password?: string;
  readonly passwordConfirmation?: string;
  readonly form?: string;
}

export function ResetPasswordRoute() {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [token] = useState(
    () =>
      new URLSearchParams(location.hash.slice(1)).get("token")?.trim() ??
      searchParams.get("token")?.trim() ??
      "",
  );
  const tokenValid = token.length >= 32 && token.length <= 512;
  const [errors, setErrors] = useState<ResetErrors>({});
  const [pending, setPending] = useState(false);
  const [complete, setComplete] = useState(false);

  useDocumentMeta(
    "Reset Password — Prop Venturas",
    "Set a new password using a secure Prop Venturas password reset link.",
  );

  useEffect(() => {
    if (token.length > 0) void navigate("/reset-password", { replace: true });
  }, [navigate, token]);

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const passwordValue = form.get("password");
    const passwordConfirmationValue = form.get("passwordConfirmation");
    const password = typeof passwordValue === "string" ? passwordValue : "";
    const passwordConfirmation =
      typeof passwordConfirmationValue === "string" ? passwordConfirmationValue : "";
    const nextErrors: { password?: string; passwordConfirmation?: string } = {};

    if (password.length < 12 || password.length > 256) {
      nextErrors.password = "Use between 12 and 256 characters.";
    }
    if (passwordConfirmation !== password) {
      nextErrors.passwordConfirmation = "Passwords do not match.";
    }
    setErrors(nextErrors);
    if (!tokenValid || Object.keys(nextErrors).length > 0) return;

    setPending(true);
    void resetTraderPassword({ token, password, passwordConfirmation })
      .then(() => setComplete(true))
      .catch((error: unknown) => setErrors({ form: requestErrorMessage(error) }))
      .finally(() => setPending(false));
  }

  return (
    <PublicAuthLayout
      title="Set a new trader password."
      description="The reset token stays in the secure link. Choose a new password that matches the platform’s published length requirement."
      footer={
        <p>
          Need another link?{" "}
          <Link
            className="font-semibold text-foreground underline underline-offset-4"
            to="/forgot-password"
          >
            Request a new reset
          </Link>
        </p>
      }
    >
      {!tokenValid ? (
        <Alert variant="destructive">
          <AlertCircleIcon aria-hidden="true" />
          <AlertTitle>Reset link required</AlertTitle>
          <AlertDescription>
            This password reset link is incomplete or invalid. Request a fresh link to continue.
          </AlertDescription>
        </Alert>
      ) : null}

      {complete ? (
        <div className="flex flex-col gap-5">
          <Alert variant="success">
            <CheckCircle2Icon aria-hidden="true" />
            <AlertTitle>Password reset</AlertTitle>
            <AlertDescription>
              Your password has been updated and existing trader sessions have been cleared.
            </AlertDescription>
          </Alert>
          <Button asChild size="lg">
            <Link to="/login">
              Continue to sign in
              <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />
            </Link>
          </Button>
        </div>
      ) : tokenValid ? (
        <form className="flex flex-col gap-6" noValidate onSubmit={handleSubmit}>
          {errors.form === undefined ? null : (
            <Alert variant="destructive">
              <AlertCircleIcon aria-hidden="true" />
              <AlertTitle>Password reset unsuccessful</AlertTitle>
              <AlertDescription>{errors.form}</AlertDescription>
            </Alert>
          )}

          <div className="flex flex-col gap-5">
            <PasswordField
              id="reset-password"
              name="password"
              label="New password"
              autoComplete="new-password"
              minLength={12}
              maxLength={256}
              required
              description="Use between 12 and 256 characters."
              error={errors.password}
            />
            <PasswordField
              id="reset-password-confirmation"
              name="passwordConfirmation"
              label="Confirm new password"
              autoComplete="new-password"
              minLength={12}
              maxLength={256}
              required
              error={errors.passwordConfirmation}
            />
          </div>

          <Button type="submit" size="lg" disabled={pending}>
            {pending ? <Spinner data-icon="inline-start" /> : null}
            {pending ? "Updating password…" : "Set new password"}
            {pending ? null : <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />}
          </Button>
        </form>
      ) : null}
    </PublicAuthLayout>
  );
}
