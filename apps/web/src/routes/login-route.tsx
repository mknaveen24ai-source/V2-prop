import { useState } from "react";
import { AlertCircleIcon, ArrowRightIcon, CheckCircle2Icon } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { Button } from "@propfirm/ui/components/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@propfirm/ui/components/field";
import { Input } from "@propfirm/ui/components/input";
import { Spinner } from "@propfirm/ui/components/spinner";
import { PasswordField } from "../components/password-field";
import { PublicAuthLayout } from "../components/public-auth-layout";
import { useDocumentMeta } from "../hooks/use-document-meta";
import { ApiClientError } from "../lib/api-client";
import { EMAIL_PATTERN, formString, requestErrorMessage } from "../lib/form-utils";
import { loginTrader } from "../lib/public-api";

interface LoginErrors {
  readonly email?: string;
  readonly password?: string;
  readonly form?: string;
}

function validateLogin(email: string, password: string): LoginErrors {
  const errors: { email?: string; password?: string } = {};
  if (!EMAIL_PATTERN.test(email) || email.length > 320) {
    errors.email = "Enter a valid email address.";
  }
  if (password.length === 0 || password.length > 256) {
    errors.password = "Enter your password.";
  }
  return errors;
}

export function LoginRoute() {
  const navigate = useNavigate();
  const [errors, setErrors] = useState<LoginErrors>({});
  const [pending, setPending] = useState(false);
  const [unverifiedEmail, setUnverifiedEmail] = useState<string>();

  useDocumentMeta(
    "Login — Prop Venturas",
    "Sign in to your Prop Venturas trader workspace through protected browser authentication.",
  );

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const email = formString(form, "email");
    const passwordValue = form.get("password");
    const password = typeof passwordValue === "string" ? passwordValue : "";
    const nextErrors = validateLogin(email, password);
    setUnverifiedEmail(undefined);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setPending(true);
    void loginTrader({ email, password })
      .then(() => {
        void navigate("/app", { replace: true });
      })
      .catch((error: unknown) => {
        if (error instanceof ApiClientError && error.code === "EMAIL_NOT_VERIFIED") {
          setUnverifiedEmail(email);
        }
        setErrors({ form: requestErrorMessage(error) });
      })
      .finally(() => setPending(false));
  }

  return (
    <PublicAuthLayout
      title="Welcome back to your trader workspace."
      description="Sign in with the email and password attached to your trader account."
      footer={
        <p>
          New to Prop Venturas?{" "}
          <Link
            className="font-semibold text-foreground underline underline-offset-4"
            to="/register"
          >
            Create an account
          </Link>
        </p>
      }
    >
      <form className="flex flex-col gap-6" noValidate onSubmit={handleSubmit}>
        {errors.form === undefined ? null : (
          <Alert variant="destructive">
            <AlertCircleIcon aria-hidden="true" />
            <AlertTitle>Sign-in unsuccessful</AlertTitle>
            <AlertDescription>{errors.form}</AlertDescription>
          </Alert>
        )}

        {unverifiedEmail === undefined ? null : (
          <Alert>
            <CheckCircle2Icon aria-hidden="true" />
            <AlertTitle>Email verification required</AlertTitle>
            <AlertDescription>
              Verify your email before signing in. You can request a fresh link on the{" "}
              <Link
                className="font-semibold text-foreground underline underline-offset-4"
                to={`/verify-email?email=${encodeURIComponent(unverifiedEmail)}`}
              >
                verification page
              </Link>
              .
            </AlertDescription>
          </Alert>
        )}

        <FieldGroup>
          <Field data-invalid={errors.email !== undefined}>
            <FieldLabel htmlFor="login-email">Email</FieldLabel>
            <Input
              id="login-email"
              name="email"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={320}
              required
              aria-invalid={errors.email !== undefined}
              aria-describedby={errors.email === undefined ? undefined : "login-email-error"}
            />
            {errors.email === undefined ? null : (
              <FieldError id="login-email-error">{errors.email}</FieldError>
            )}
          </Field>

          <PasswordField
            id="login-password"
            name="password"
            label="Password"
            autoComplete="current-password"
            maxLength={256}
            required
            error={errors.password}
          />
        </FieldGroup>

        <div className="flex items-center justify-end">
          <Link
            className="min-h-11 content-center text-sm font-semibold text-foreground-secondary underline-offset-4 hover:text-foreground hover:underline"
            to="/forgot-password"
          >
            Forgot password?
          </Link>
        </div>

        <Button type="submit" size="lg" disabled={pending}>
          {pending ? <Spinner data-icon="inline-start" /> : null}
          {pending ? "Signing in…" : "Sign in"}
          {pending ? null : <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />}
        </Button>
      </form>
    </PublicAuthLayout>
  );
}
