import {
  CheckCircle2Icon,
  MailCheckIcon,
  RefreshCwIcon,
  SaveIcon,
  UserRoundIcon,
} from "lucide-react";
import * as React from "react";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { Checkbox } from "@propfirm/ui/components/checkbox";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@propfirm/ui/components/field";
import { Input } from "@propfirm/ui/components/input";
import { Skeleton } from "@propfirm/ui/components/skeleton";
import { Spinner } from "@propfirm/ui/components/spinner";
import { AccountArea } from "../components/account-area";
import { useDocumentMeta } from "../hooks/use-document-meta";
import {
  getTraderProfile,
  updateTraderProfile,
  type TraderProfileDetails,
  type UpdateTraderProfileInput,
} from "../lib/trader-settings-api";
import {
  Day42AppShell,
  formatDateTime,
  resourceErrorMessage,
  type RouteResource,
  useSessionAwareError,
  useTraderSession,
} from "./day42-route-utils";

interface ProfileFormState {
  readonly firstName: string;
  readonly lastName: string;
  readonly countryCode: string;
  readonly marketingConsent: boolean;
}

type ProfileField = "firstName" | "lastName" | "countryCode";
type ProfileErrors = Partial<Record<ProfileField, string>>;

const EMPTY_FORM: ProfileFormState = {
  firstName: "",
  lastName: "",
  countryCode: "",
  marketingConsent: false,
};

function formFromProfile(profile: TraderProfileDetails): ProfileFormState {
  return {
    firstName: profile.profile?.firstName ?? "",
    lastName: profile.profile?.lastName ?? "",
    countryCode: profile.profile?.countryCode ?? "",
    marketingConsent: profile.profile?.marketingConsent ?? false,
  };
}

function validateField(
  field: ProfileField,
  form: ProfileFormState,
  baseline: ProfileFormState,
): string | undefined {
  const value = form[field].trim();
  if (field === "firstName") {
    if (value.length === 0) return "Enter your first name.";
    if (value.length > 100) return "First name must be 100 characters or fewer.";
  }
  if (field === "lastName") {
    if (baseline.lastName !== "" && value.length === 0) {
      return "The current profile service does not support removing a last name.";
    }
    if (value.length > 100) return "Last name must be 100 characters or fewer.";
  }
  if (field === "countryCode") {
    if (baseline.countryCode !== "" && value.length === 0) {
      return "The current profile service does not support removing a country code.";
    }
    if (value.length > 0 && !/^[A-Za-z]{2}$/.test(value)) {
      return "Use a two-letter country code, such as IN or GB.";
    }
  }
  return undefined;
}

function validateForm(form: ProfileFormState, baseline: ProfileFormState): ProfileErrors {
  return (Object.keys(form) as (keyof ProfileFormState)[]).reduce<ProfileErrors>(
    (errors, field) => {
      if (field === "marketingConsent") return errors;
      const error = validateField(field, form, baseline);
      return error === undefined ? errors : { ...errors, [field]: error };
    },
    {},
  );
}

function changedProfileFields(
  form: ProfileFormState,
  baseline: ProfileFormState,
): UpdateTraderProfileInput {
  const changes: {
    firstName?: string;
    lastName?: string;
    countryCode?: string;
    marketingConsent?: boolean;
  } = {};
  if (form.firstName.trim() !== baseline.firstName) changes.firstName = form.firstName.trim();
  if (form.lastName.trim() !== baseline.lastName) changes.lastName = form.lastName.trim();
  if (form.countryCode.trim().toUpperCase() !== baseline.countryCode) {
    changes.countryCode = form.countryCode.trim().toUpperCase();
  }
  if (form.marketingConsent !== baseline.marketingConsent) {
    changes.marketingConsent = form.marketingConsent;
  }
  return changes;
}

function ProfileSkeleton() {
  return (
    <AccountArea title="Profile" description="Manage your authenticated Prop Venturas identity.">
      <div aria-label="Loading profile" aria-busy="true" className="flex flex-col gap-5">
        <Skeleton className="h-28 w-full rounded-lg" />
        <Skeleton className="h-[30rem] w-full rounded-lg" />
      </div>
    </AccountArea>
  );
}

function ProfileError({
  onRetry,
  message,
}: {
  readonly onRetry: () => void;
  readonly message: string;
}) {
  return (
    <AccountArea title="Profile" description="Manage your authenticated Prop Venturas identity.">
      <Card>
        <CardHeader>
          <CardTitle>Profile unavailable</CardTitle>
          <CardDescription>No placeholder identity values were substituted.</CardDescription>
        </CardHeader>
        <CardContent>
          <Alert variant="destructive">
            <AlertTitle>Profile not loaded</AlertTitle>
            <AlertDescription>{message}</AlertDescription>
          </Alert>
        </CardContent>
        <CardFooter>
          <Button type="button" variant="outline" onClick={onRetry}>
            <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
            Retry
          </Button>
        </CardFooter>
      </Card>
    </AccountArea>
  );
}

export function ProfileRoute() {
  useDocumentMeta(
    "Profile — Prop Venturas",
    "Review and update your authenticated Prop Venturas trader profile.",
  );

  const { retry: retrySession, session } = useTraderSession();
  const normalizeError = useSessionAwareError();
  const [version, retryProfile] = React.useReducer((value: number) => value + 1, 0);
  const [profile, setProfile] = React.useState<RouteResource<TraderProfileDetails>>({
    status: "loading",
  });
  const [form, setForm] = React.useState<ProfileFormState>(EMPTY_FORM);
  const [baseline, setBaseline] = React.useState<ProfileFormState>(EMPTY_FORM);
  const [errors, setErrors] = React.useState<ProfileErrors>({});
  const [pending, setPending] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);
  const [success, setSuccess] = React.useState<string | null>(null);
  const errorSummary = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    let active = true;
    setProfile({ status: "loading" });
    void getTraderProfile()
      .then((result) => {
        if (!active) return;
        const values = formFromProfile(result);
        setProfile({ status: "ready", data: result });
        setForm(values);
        setBaseline(values);
        setErrors({});
        setFormError(null);
        setSuccess(null);
      })
      .catch((error: unknown) => {
        if (!active) return;
        const apiError = normalizeError(error);
        if (apiError !== null) setProfile({ status: "error", error: apiError });
      });
    return () => {
      active = false;
    };
  }, [normalizeError, version]);

  const changes = changedProfileFields(form, baseline);
  const dirty = Object.keys(changes).length > 0;

  function updateField(field: ProfileField, value: string) {
    setForm((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
    setFormError(null);
    setSuccess(null);
  }

  function blurField(field: ProfileField) {
    const error = validateField(field, form, baseline);
    setErrors((current) => ({ ...current, [field]: error }));
  }

  async function submitProfile(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const validation = validateForm(form, baseline);
    if (Object.keys(validation).length > 0) {
      setErrors(validation);
      setFormError("Review the highlighted profile fields.");
      requestAnimationFrame(() => errorSummary.current?.focus());
      return;
    }
    if (!dirty) return;

    setPending(true);
    setFormError(null);
    setSuccess(null);
    try {
      const updated = await updateTraderProfile(changes);
      const values = formFromProfile(updated);
      setProfile({ status: "ready", data: updated });
      setForm(values);
      setBaseline(values);
      setErrors({});
      setSuccess("Profile updated.");
    } catch (error: unknown) {
      const apiError = normalizeError(error);
      if (apiError === null) return;
      if (apiError.status === 400 || apiError.status === 422) {
        const serverErrors = (apiError.validation ?? []).reduce<ProfileErrors>((result, issue) => {
          if (issue.path === "firstName")
            return { ...result, firstName: "Review your first name." };
          if (issue.path === "lastName") return { ...result, lastName: "Review your last name." };
          if (issue.path === "countryCode") {
            return { ...result, countryCode: "Use a valid two-letter country code." };
          }
          return result;
        }, {});
        setErrors(serverErrors);
      }
      setFormError(resourceErrorMessage(apiError, "profile"));
      requestAnimationFrame(() => errorSummary.current?.focus());
    } finally {
      setPending(false);
    }
  }

  let content: React.ReactNode;
  if (profile.status === "loading") {
    content = <ProfileSkeleton />;
  } else if (profile.status === "error") {
    content = (
      <ProfileError
        onRetry={retryProfile}
        message={resourceErrorMessage(profile.error, "profile")}
      />
    );
  } else {
    const details = profile.data;
    content = (
      <AccountArea
        title="Profile"
        description="Keep the identity attached to your trader workspace accurate."
        aside={<Badge variant="outline">Trader {details.displayNumber}</Badge>}
      >
        <div className="flex flex-col gap-5">
          <section
            aria-labelledby="profile-overview-title"
            className="grid gap-5 rounded-lg border border-border bg-background-secondary p-5 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center"
          >
            <span className="flex size-12 items-center justify-center rounded-lg border border-border-strong bg-card text-metallic">
              <UserRoundIcon aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 id="profile-overview-title" className="text-base font-semibold">
                  Authenticated identity
                </h2>
                <Badge variant={details.emailVerifiedAt === null ? "warning" : "success"}>
                  {details.emailVerifiedAt === null ? "Email unverified" : "Email verified"}
                </Badge>
              </div>
              <p className="mt-1 overflow-wrap-anywhere text-sm text-foreground-secondary">
                <bdi>{details.email}</bdi>
              </p>
              <p className="mt-1 text-caption text-muted-foreground">
                Member since {formatDateTime(details.createdAt)}
              </p>
            </div>
          </section>

          <Card>
            <CardHeader>
              <CardTitle asChild>
                <h2>Profile details</h2>
              </CardTitle>
              <CardDescription>
                Email and trader number are read-only. Changes are shown only after the profile
                service confirms them.
              </CardDescription>
            </CardHeader>
            <form onSubmit={(event) => void submitProfile(event)} noValidate>
              <CardContent>
                <FieldGroup>
                  {formError === null ? null : (
                    <div ref={errorSummary} tabIndex={-1}>
                      <Alert variant="destructive">
                        <AlertTitle>Profile not saved</AlertTitle>
                        <AlertDescription>{formError}</AlertDescription>
                      </Alert>
                    </div>
                  )}
                  {success === null ? null : (
                    <Alert variant="success" role="status" aria-live="polite">
                      <CheckCircle2Icon aria-hidden="true" />
                      <AlertTitle>{success}</AlertTitle>
                      <AlertDescription>
                        The values below match the latest backend response.
                      </AlertDescription>
                    </Alert>
                  )}
                  <div className="grid gap-5 sm:grid-cols-2">
                    <Field data-invalid={errors.firstName === undefined ? undefined : true}>
                      <FieldLabel htmlFor="profile-first-name">First name</FieldLabel>
                      <Input
                        id="profile-first-name"
                        name="firstName"
                        autoComplete="given-name"
                        maxLength={100}
                        value={form.firstName}
                        onChange={(event) => updateField("firstName", event.target.value)}
                        onBlur={() => blurField("firstName")}
                        aria-invalid={errors.firstName === undefined ? undefined : true}
                        aria-describedby={
                          errors.firstName === undefined ? undefined : "profile-first-name-error"
                        }
                        disabled={pending}
                      />
                      <FieldError id="profile-first-name-error">{errors.firstName}</FieldError>
                    </Field>
                    <Field data-invalid={errors.lastName === undefined ? undefined : true}>
                      <FieldLabel htmlFor="profile-last-name">Last name</FieldLabel>
                      <Input
                        id="profile-last-name"
                        name="lastName"
                        autoComplete="family-name"
                        maxLength={100}
                        value={form.lastName}
                        onChange={(event) => updateField("lastName", event.target.value)}
                        onBlur={() => blurField("lastName")}
                        aria-invalid={errors.lastName === undefined ? undefined : true}
                        aria-describedby={
                          errors.lastName === undefined ? undefined : "profile-last-name-error"
                        }
                        disabled={pending}
                      />
                      <FieldError id="profile-last-name-error">{errors.lastName}</FieldError>
                    </Field>
                  </div>
                  <Field data-invalid={errors.countryCode === undefined ? undefined : true}>
                    <FieldLabel htmlFor="profile-country-code">Country code</FieldLabel>
                    <Input
                      id="profile-country-code"
                      name="countryCode"
                      autoComplete="country"
                      inputMode="text"
                      maxLength={2}
                      value={form.countryCode}
                      onChange={(event) =>
                        updateField("countryCode", event.target.value.toUpperCase())
                      }
                      onBlur={() => blurField("countryCode")}
                      aria-invalid={errors.countryCode === undefined ? undefined : true}
                      aria-describedby="profile-country-description profile-country-error"
                      disabled={pending}
                    />
                    <FieldDescription id="profile-country-description">
                      Two-letter code supplied to the profile service.
                    </FieldDescription>
                    <FieldError id="profile-country-error">{errors.countryCode}</FieldError>
                  </Field>
                  <Field orientation="horizontal">
                    <Checkbox
                      id="profile-marketing-consent"
                      checked={form.marketingConsent}
                      onCheckedChange={(checked) => {
                        setForm((current) => ({ ...current, marketingConsent: checked === true }));
                        setSuccess(null);
                      }}
                      disabled={pending}
                    />
                    <FieldContent>
                      <FieldLabel htmlFor="profile-marketing-consent">
                        Product and platform updates
                      </FieldLabel>
                      <FieldDescription>
                        Store your existing marketing-consent preference with your trader profile.
                      </FieldDescription>
                    </FieldContent>
                  </Field>
                  <div className="grid gap-2 rounded-md border border-border bg-background-secondary p-4 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center">
                    <MailCheckIcon aria-hidden="true" className="text-metallic" />
                    <div className="min-w-0">
                      <p className="text-sm font-semibold">Email address</p>
                      <p className="overflow-wrap-anywhere text-sm text-muted-foreground">
                        <bdi>{details.email}</bdi>
                      </p>
                    </div>
                  </div>
                </FieldGroup>
              </CardContent>
              <CardFooter className="mt-6 flex-wrap border-t border-border pt-5">
                <Button type="submit" disabled={pending || !dirty}>
                  {pending ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    <SaveIcon data-icon="inline-start" aria-hidden="true" />
                  )}
                  {pending ? "Saving…" : "Save profile"}
                </Button>
                <p className="text-caption text-muted-foreground" aria-live="polite">
                  {dirty ? "Unsaved profile changes." : "Profile is up to date."}
                </p>
              </CardFooter>
            </form>
          </Card>
        </div>
      </AccountArea>
    );
  }

  return (
    <Day42AppShell
      sectionLabel="Profile and account preferences"
      session={session}
      onRetrySession={retrySession}
    >
      {content}
    </Day42AppShell>
  );
}
