import { useEffect, useRef, useState } from "react";
import { AlertCircleIcon, CheckCircle2Icon, MailCheckIcon, SendIcon } from "lucide-react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { Button } from "@propfirm/ui/components/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@propfirm/ui/components/field";
import { Input } from "@propfirm/ui/components/input";
import { Spinner } from "@propfirm/ui/components/spinner";
import { PublicAuthLayout } from "../components/public-auth-layout";
import { useDocumentMeta } from "../hooks/use-document-meta";
import { EMAIL_PATTERN, formString, requestErrorMessage } from "../lib/form-utils";
import { resendTraderVerification, verifyTraderEmail } from "../lib/public-api";

type VerificationState =
  | Readonly<{ status: "waiting" }>
  | Readonly<{ status: "pending" }>
  | Readonly<{ status: "success" }>
  | Readonly<{ status: "error"; message: string }>;

type ResendState =
  | Readonly<{ status: "idle" }>
  | Readonly<{ status: "pending" }>
  | Readonly<{ status: "success" }>
  | Readonly<{ status: "error"; message: string }>;

export function VerifyEmailRoute() {
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [token] = useState(
    () =>
      new URLSearchParams(location.hash.slice(1)).get("token")?.trim() ??
      searchParams.get("token")?.trim() ??
      "",
  );
  const initialEmail = searchParams.get("email")?.trim() ?? "";
  const attemptedToken = useRef<string | undefined>(undefined);
  const [verification, setVerification] = useState<VerificationState>({ status: "waiting" });
  const [resend, setResend] = useState<ResendState>({ status: "idle" });
  const [emailError, setEmailError] = useState<string>();

  useDocumentMeta(
    "Verify Email — Prop Venturas",
    "Verify the email attached to your Prop Venturas trader account or request a fresh link.",
  );

  useEffect(() => {
    if (token.length > 0)
      void navigate(
        `/verify-email${initialEmail ? `?email=${encodeURIComponent(initialEmail)}` : ""}`,
        { replace: true },
      );
  }, [initialEmail, navigate, token]);

  useEffect(() => {
    if (token.length === 0 || attemptedToken.current === token) return;
    attemptedToken.current = token;
    if (token.length < 32 || token.length > 512) {
      setVerification({
        status: "error",
        message: "This verification link is incomplete or invalid.",
      });
      return;
    }

    setVerification({ status: "pending" });
    void verifyTraderEmail(token)
      .then(() => setVerification({ status: "success" }))
      .catch((error: unknown) =>
        setVerification({ status: "error", message: requestErrorMessage(error) }),
      );
  }, [token]);

  function handleResend(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const email = formString(new FormData(event.currentTarget), "email");
    if (!EMAIL_PATTERN.test(email) || email.length > 320) {
      setEmailError("Enter a valid email address.");
      return;
    }

    setEmailError(undefined);
    setResend({ status: "pending" });
    void resendTraderVerification(email)
      .then(() => setResend({ status: "success" }))
      .catch((error: unknown) =>
        setResend({ status: "error", message: requestErrorMessage(error) }),
      );
  }

  return (
    <PublicAuthLayout
      title="Verify your email."
      description="Use the secure link sent to your inbox. The link carries the verification token; this page never asks for an invented one-time code."
      footer={
        <p>
          Already verified?{" "}
          <Link className="font-semibold text-foreground underline underline-offset-4" to="/login">
            Sign in
          </Link>
        </p>
      }
    >
      <div className="flex flex-col gap-6">
        {token.length === 0 && verification.status === "waiting" ? (
          <Alert>
            <MailCheckIcon aria-hidden="true" />
            <AlertTitle>Check your inbox</AlertTitle>
            <AlertDescription>
              Open the email verification link sent after registration. If it did not arrive,
              request a fresh link below.
            </AlertDescription>
          </Alert>
        ) : null}

        {verification.status === "pending" ? (
          <Alert aria-live="polite">
            <Spinner />
            <AlertTitle>Verifying email…</AlertTitle>
            <AlertDescription>Keep this page open while the link is checked.</AlertDescription>
          </Alert>
        ) : null}

        {verification.status === "success" ? (
          <Alert variant="success">
            <CheckCircle2Icon aria-hidden="true" />
            <AlertTitle>Email verified</AlertTitle>
            <AlertDescription>
              Your email is verified. You can now sign in to the trader workspace.
            </AlertDescription>
          </Alert>
        ) : null}

        {verification.status === "error" ? (
          <Alert variant="destructive">
            <AlertCircleIcon aria-hidden="true" />
            <AlertTitle>Verification unsuccessful</AlertTitle>
            <AlertDescription>{verification.message}</AlertDescription>
          </Alert>
        ) : null}

        {verification.status === "success" ? (
          <Button asChild size="lg">
            <Link to="/login">Continue to sign in</Link>
          </Button>
        ) : (
          <form className="flex flex-col gap-5" noValidate onSubmit={handleResend}>
            <FieldGroup>
              <Field data-invalid={emailError !== undefined}>
                <FieldLabel htmlFor="verification-email">Email</FieldLabel>
                <Input
                  id="verification-email"
                  name="email"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={320}
                  defaultValue={initialEmail}
                  required
                  aria-invalid={emailError !== undefined}
                  aria-describedby={
                    emailError === undefined ? undefined : "verification-email-error"
                  }
                />
                {emailError === undefined ? null : (
                  <FieldError id="verification-email-error">{emailError}</FieldError>
                )}
              </Field>
            </FieldGroup>

            {resend.status === "success" ? (
              <Alert variant="success">
                <CheckCircle2Icon aria-hidden="true" />
                <AlertTitle>Verification email requested</AlertTitle>
                <AlertDescription>
                  If the address can receive a verification email, a fresh link is on its way.
                </AlertDescription>
              </Alert>
            ) : null}

            {resend.status === "error" ? (
              <Alert variant="destructive">
                <AlertCircleIcon aria-hidden="true" />
                <AlertTitle>Request unsuccessful</AlertTitle>
                <AlertDescription>{resend.message}</AlertDescription>
              </Alert>
            ) : null}

            <Button
              type="submit"
              size="lg"
              variant="outline"
              disabled={resend.status === "pending"}
            >
              {resend.status === "pending" ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <SendIcon data-icon="inline-start" aria-hidden="true" />
              )}
              {resend.status === "pending" ? "Requesting link…" : "Request a fresh link"}
            </Button>
          </form>
        )}
      </div>
    </PublicAuthLayout>
  );
}
