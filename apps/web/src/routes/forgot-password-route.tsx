import { useState } from "react";
import { AlertCircleIcon, ArrowLeftIcon, CheckCircle2Icon, SendIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { Button } from "@propfirm/ui/components/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@propfirm/ui/components/field";
import { Input } from "@propfirm/ui/components/input";
import { Spinner } from "@propfirm/ui/components/spinner";
import { PublicAuthLayout } from "../components/public-auth-layout";
import { useDocumentMeta } from "../hooks/use-document-meta";
import { EMAIL_PATTERN, formString, requestErrorMessage } from "../lib/form-utils";
import { requestPasswordReset } from "../lib/public-api";

type RequestState =
  | Readonly<{ status: "idle" }>
  | Readonly<{ status: "pending" }>
  | Readonly<{ status: "success" }>
  | Readonly<{ status: "error"; message: string }>;

export function ForgotPasswordRoute() {
  const [emailError, setEmailError] = useState<string>();
  const [state, setState] = useState<RequestState>({ status: "idle" });

  useDocumentMeta(
    "Reset Access — Prop Venturas",
    "Request a secure password reset link for your Prop Venturas trader account.",
  );

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const email = formString(new FormData(event.currentTarget), "email");
    if (!EMAIL_PATTERN.test(email) || email.length > 320) {
      setEmailError("Enter a valid email address.");
      return;
    }

    setEmailError(undefined);
    setState({ status: "pending" });
    void requestPasswordReset(email)
      .then(() => setState({ status: "success" }))
      .catch((error: unknown) =>
        setState({ status: "error", message: requestErrorMessage(error) }),
      );
  }

  return (
    <PublicAuthLayout
      title="Reset access without revealing account status."
      description="Enter your email and the platform will handle the request with the same privacy-safe response whether or not an account exists."
      footer={
        <Link
          className="inline-flex min-h-11 items-center gap-2 font-semibold text-foreground underline-offset-4 hover:underline"
          to="/login"
        >
          <ArrowLeftIcon className="size-4" aria-hidden="true" />
          Back to sign in
        </Link>
      }
    >
      <form className="flex flex-col gap-6" noValidate onSubmit={handleSubmit}>
        <FieldGroup>
          <Field data-invalid={emailError !== undefined}>
            <FieldLabel htmlFor="forgot-email">Email</FieldLabel>
            <Input
              id="forgot-email"
              name="email"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={320}
              required
              aria-invalid={emailError !== undefined}
              aria-describedby={emailError === undefined ? undefined : "forgot-email-error"}
            />
            {emailError === undefined ? null : (
              <FieldError id="forgot-email-error">{emailError}</FieldError>
            )}
          </Field>
        </FieldGroup>

        {state.status === "success" ? (
          <Alert variant="success">
            <CheckCircle2Icon aria-hidden="true" />
            <AlertTitle>Check your inbox</AlertTitle>
            <AlertDescription>
              If an account exists for that email, a password reset link is on its way.
            </AlertDescription>
          </Alert>
        ) : null}

        {state.status === "error" ? (
          <Alert variant="destructive">
            <AlertCircleIcon aria-hidden="true" />
            <AlertTitle>Request unsuccessful</AlertTitle>
            <AlertDescription>{state.message}</AlertDescription>
          </Alert>
        ) : null}

        <Button type="submit" size="lg" disabled={state.status === "pending"}>
          {state.status === "pending" ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <SendIcon data-icon="inline-start" aria-hidden="true" />
          )}
          {state.status === "pending" ? "Sending request…" : "Send reset link"}
        </Button>
      </form>
    </PublicAuthLayout>
  );
}
