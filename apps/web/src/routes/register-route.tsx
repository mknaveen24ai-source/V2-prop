import { useState } from "react";
import { AlertCircleIcon, ArrowRightIcon } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { Button } from "@propfirm/ui/components/button";
import { Checkbox } from "@propfirm/ui/components/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@propfirm/ui/components/field";
import { Input } from "@propfirm/ui/components/input";
import { Spinner } from "@propfirm/ui/components/spinner";
import { PasswordField } from "../components/password-field";
import { PublicAuthLayout } from "../components/public-auth-layout";
import { useDocumentMeta } from "../hooks/use-document-meta";
import { EMAIL_PATTERN, formString, requestErrorMessage } from "../lib/form-utils";
import { registerTrader } from "../lib/public-api";

interface RegistrationChecks {
  readonly acceptTerms: boolean;
  readonly acceptPrivacy: boolean;
  readonly acceptRiskDisclosure: boolean;
  readonly acceptMarketing: boolean;
}

interface RegistrationErrors {
  readonly firstName?: string;
  readonly lastName?: string;
  readonly email?: string;
  readonly country?: string;
  readonly password?: string;
  readonly passwordConfirmation?: string;
  readonly agreements?: string;
  readonly form?: string;
}

const initialChecks: RegistrationChecks = {
  acceptTerms: false,
  acceptPrivacy: false,
  acceptRiskDisclosure: false,
  acceptMarketing: false,
};

function validateRegistration(
  input: {
    readonly firstName: string;
    readonly lastName: string;
    readonly email: string;
    readonly country: string;
    readonly password: string;
    readonly passwordConfirmation: string;
  },
  checks: RegistrationChecks,
): RegistrationErrors {
  const errors: {
    firstName?: string;
    lastName?: string;
    email?: string;
    country?: string;
    password?: string;
    passwordConfirmation?: string;
    agreements?: string;
  } = {};

  if (input.firstName.length === 0 || input.firstName.length > 100) {
    errors.firstName = "Enter your first name.";
  }
  if (input.lastName.length === 0 || input.lastName.length > 100) {
    errors.lastName = "Enter your last name.";
  }
  if (!EMAIL_PATTERN.test(input.email) || input.email.length > 320) {
    errors.email = "Enter a valid email address.";
  }
  if (!/^[A-Za-z]{2}$/.test(input.country)) {
    errors.country = "Use the two-letter country code for your country.";
  }
  if (input.password.length < 12 || input.password.length > 256) {
    errors.password = "Use between 12 and 256 characters.";
  }
  if (input.passwordConfirmation !== input.password) {
    errors.passwordConfirmation = "Passwords do not match.";
  }
  if (!checks.acceptTerms || !checks.acceptPrivacy || !checks.acceptRiskDisclosure) {
    errors.agreements = "Accept the Terms, Privacy Notice, and Risk Disclosure to continue.";
  }
  return errors;
}

export function RegisterRoute() {
  const navigate = useNavigate();
  const [checks, setChecks] = useState<RegistrationChecks>(initialChecks);
  const [errors, setErrors] = useState<RegistrationErrors>({});
  const [pending, setPending] = useState(false);

  useDocumentMeta(
    "Create trader account | PropFirm V2",
    "Register a PropFirm V2 trader account and continue to email verification.",
  );

  function updateCheck(key: keyof RegistrationChecks, checked: boolean): void {
    setChecks((current) => ({ ...current, [key]: checked }));
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const passwordValue = form.get("password");
    const passwordConfirmationValue = form.get("passwordConfirmation");
    const input = {
      firstName: formString(form, "firstName"),
      lastName: formString(form, "lastName"),
      email: formString(form, "email"),
      country: formString(form, "country").toUpperCase(),
      password: typeof passwordValue === "string" ? passwordValue : "",
      passwordConfirmation:
        typeof passwordConfirmationValue === "string" ? passwordConfirmationValue : "",
    };
    const nextErrors = validateRegistration(input, checks);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setPending(true);
    void registerTrader({
      ...input,
      acceptTerms: true,
      acceptPrivacy: true,
      acceptRiskDisclosure: true,
      acceptMarketing: checks.acceptMarketing,
    })
      .then(() => {
        void navigate(`/verify-email?email=${encodeURIComponent(input.email)}`, { replace: true });
      })
      .catch((error: unknown) => {
        setErrors({ form: requestErrorMessage(error) });
      })
      .finally(() => setPending(false));
  }

  return (
    <PublicAuthLayout
      title="Create your trader account."
      description="Enter the account details required by the platform, then verify your email before signing in."
      footer={
        <p>
          Already registered?{" "}
          <Link className="font-semibold text-foreground underline underline-offset-4" to="/login">
            Sign in
          </Link>
        </p>
      }
    >
      <form className="flex flex-col gap-6" noValidate onSubmit={handleSubmit}>
        {errors.form === undefined ? null : (
          <Alert variant="destructive">
            <AlertCircleIcon aria-hidden="true" />
            <AlertTitle>Registration unsuccessful</AlertTitle>
            <AlertDescription>{errors.form}</AlertDescription>
          </Alert>
        )}

        <FieldGroup>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field data-invalid={errors.firstName !== undefined}>
              <FieldLabel htmlFor="register-first-name">First name</FieldLabel>
              <Input
                id="register-first-name"
                name="firstName"
                autoComplete="given-name"
                maxLength={100}
                required
                aria-invalid={errors.firstName !== undefined}
                aria-describedby={errors.firstName === undefined ? undefined : "first-name-error"}
              />
              {errors.firstName === undefined ? null : (
                <FieldError id="first-name-error">{errors.firstName}</FieldError>
              )}
            </Field>

            <Field data-invalid={errors.lastName !== undefined}>
              <FieldLabel htmlFor="register-last-name">Last name</FieldLabel>
              <Input
                id="register-last-name"
                name="lastName"
                autoComplete="family-name"
                maxLength={100}
                required
                aria-invalid={errors.lastName !== undefined}
                aria-describedby={errors.lastName === undefined ? undefined : "last-name-error"}
              />
              {errors.lastName === undefined ? null : (
                <FieldError id="last-name-error">{errors.lastName}</FieldError>
              )}
            </Field>
          </div>

          <Field data-invalid={errors.email !== undefined}>
            <FieldLabel htmlFor="register-email">Email</FieldLabel>
            <Input
              id="register-email"
              name="email"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={320}
              required
              aria-invalid={errors.email !== undefined}
              aria-describedby={errors.email === undefined ? undefined : "register-email-error"}
            />
            {errors.email === undefined ? null : (
              <FieldError id="register-email-error">{errors.email}</FieldError>
            )}
          </Field>

          <Field data-invalid={errors.country !== undefined}>
            <FieldLabel htmlFor="register-country">Country code</FieldLabel>
            <Input
              id="register-country"
              name="country"
              autoComplete="country"
              autoCapitalize="characters"
              maxLength={2}
              required
              placeholder="Two letters"
              aria-invalid={errors.country !== undefined}
              aria-describedby={
                errors.country === undefined
                  ? "register-country-description"
                  : "register-country-description register-country-error"
              }
            />
            <FieldDescription id="register-country-description">
              Use the ISO two-letter code for your country.
            </FieldDescription>
            {errors.country === undefined ? null : (
              <FieldError id="register-country-error">{errors.country}</FieldError>
            )}
          </Field>

          <PasswordField
            id="register-password"
            name="password"
            label="Password"
            autoComplete="new-password"
            minLength={12}
            maxLength={256}
            required
            description="Use between 12 and 256 characters."
            error={errors.password}
          />

          <PasswordField
            id="register-password-confirmation"
            name="passwordConfirmation"
            label="Confirm password"
            autoComplete="new-password"
            minLength={12}
            maxLength={256}
            required
            error={errors.passwordConfirmation}
          />
        </FieldGroup>

        <FieldSet>
          <FieldLegend variant="label">Required acknowledgements</FieldLegend>
          <FieldGroup className="gap-4">
            <Field orientation="horizontal">
              <Checkbox
                id="accept-terms"
                checked={checks.acceptTerms}
                onCheckedChange={(checked) => updateCheck("acceptTerms", checked === true)}
                aria-invalid={errors.agreements !== undefined}
                aria-describedby={
                  errors.agreements === undefined ? undefined : "register-agreements-error"
                }
              />
              <FieldContent>
                <FieldLabel htmlFor="accept-terms" className="font-normal">
                  I accept the Terms.
                </FieldLabel>
              </FieldContent>
            </Field>
            <Field orientation="horizontal">
              <Checkbox
                id="accept-privacy"
                checked={checks.acceptPrivacy}
                onCheckedChange={(checked) => updateCheck("acceptPrivacy", checked === true)}
                aria-invalid={errors.agreements !== undefined}
                aria-describedby={
                  errors.agreements === undefined ? undefined : "register-agreements-error"
                }
              />
              <FieldContent>
                <FieldLabel htmlFor="accept-privacy" className="font-normal">
                  I accept the Privacy Notice.
                </FieldLabel>
              </FieldContent>
            </Field>
            <Field orientation="horizontal">
              <Checkbox
                id="accept-risk"
                checked={checks.acceptRiskDisclosure}
                onCheckedChange={(checked) => updateCheck("acceptRiskDisclosure", checked === true)}
                aria-invalid={errors.agreements !== undefined}
                aria-describedby={
                  errors.agreements === undefined ? undefined : "register-agreements-error"
                }
              />
              <FieldContent>
                <FieldLabel htmlFor="accept-risk" className="font-normal">
                  I accept the Risk Disclosure.
                </FieldLabel>
              </FieldContent>
            </Field>
          </FieldGroup>
          {errors.agreements === undefined ? null : (
            <FieldError id="register-agreements-error">{errors.agreements}</FieldError>
          )}
        </FieldSet>

        <FieldSet>
          <FieldLegend variant="label">Optional communication</FieldLegend>
          <Field orientation="horizontal">
            <Checkbox
              id="accept-marketing"
              checked={checks.acceptMarketing}
              onCheckedChange={(checked) => updateCheck("acceptMarketing", checked === true)}
            />
            <FieldContent>
              <FieldLabel htmlFor="accept-marketing" className="font-normal">
                Send me product and platform updates.
              </FieldLabel>
              <FieldDescription>You can leave this unchecked.</FieldDescription>
            </FieldContent>
          </Field>
        </FieldSet>

        <Button type="submit" size="lg" disabled={pending}>
          {pending ? <Spinner data-icon="inline-start" /> : null}
          {pending ? "Creating account…" : "Create account"}
          {pending ? null : <ArrowRightIcon data-icon="inline-end" aria-hidden="true" />}
        </Button>
      </form>
    </PublicAuthLayout>
  );
}
