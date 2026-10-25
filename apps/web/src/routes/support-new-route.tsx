import { ArrowLeftIcon, CircleDollarSignIcon, SendIcon } from "lucide-react";
import * as React from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Alert, AlertDescription, AlertTitle } from "@propfirm/ui/components/alert";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@propfirm/ui/components/field";
import { Input } from "@propfirm/ui/components/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@propfirm/ui/components/select";
import { Spinner } from "@propfirm/ui/components/spinner";
import { Textarea } from "@propfirm/ui/components/textarea";
import { AccountArea } from "../components/account-area";
import { ticketCategoryLabel } from "../components/support-ticket-ui";
import { useDocumentMeta } from "../hooks/use-document-meta";
import {
  createTraderTicket,
  TRADER_TICKET_CATEGORIES,
  type TraderTicketCategory,
} from "../lib/trader-settings-api";
import {
  Day42AppShell,
  resourceErrorMessage,
  useSessionAwareError,
  useTraderSession,
} from "./day42-route-utils";

interface TicketFormState {
  readonly category: TraderTicketCategory;
  readonly subject: string;
  readonly description: string;
}

type TicketField = keyof TicketFormState;
type TicketErrors = Partial<Record<TicketField, string>>;

function isTicketCategory(value: string | null): value is TraderTicketCategory {
  return value !== null && TRADER_TICKET_CATEGORIES.includes(value as TraderTicketCategory);
}

function validateField(field: TicketField, value: string): string | undefined {
  const trimmed = value.trim();
  if (field === "subject") {
    if (trimmed.length === 0) return "Enter a subject.";
    if (trimmed.length > 240) return "Subject must be 240 characters or fewer.";
  }
  if (field === "description") {
    if (trimmed.length === 0) return "Describe what you need help with.";
    if (trimmed.length > 20_000) return "Message must be 20,000 characters or fewer.";
  }
  return undefined;
}

function validateForm(form: TicketFormState): TicketErrors {
  const subject = validateField("subject", form.subject);
  const description = validateField("description", form.description);
  return {
    ...(subject === undefined ? {} : { subject }),
    ...(description === undefined ? {} : { description }),
  };
}

export function SupportNewRoute() {
  useDocumentMeta(
    "New support ticket — Prop Venturas",
    "Create an authenticated Prop Venturas trader support ticket.",
  );

  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const presetCategory = searchParams.get("category");
  const initialCategory = isTicketCategory(presetCategory) ? presetCategory : "GENERAL";
  const { retry: retrySession, session } = useTraderSession();
  const normalizeError = useSessionAwareError();
  const [form, setForm] = React.useState<TicketFormState>({
    category: initialCategory,
    subject: "",
    description: "",
  });
  const [errors, setErrors] = React.useState<TicketErrors>({});
  const [formError, setFormError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const errorSummary = React.useRef<HTMLDivElement>(null);
  const attempt = React.useRef<{ readonly fingerprint: string; readonly key: string } | null>(null);

  function updateField(field: TicketField, value: string) {
    setForm((current) => ({ ...current, [field]: value }));
    setErrors((current) => ({ ...current, [field]: undefined }));
    setFormError(null);
  }

  function idempotencyKey(payload: TicketFormState): string {
    const fingerprint = JSON.stringify(payload);
    if (attempt.current?.fingerprint === fingerprint) return attempt.current.key;
    const key = globalThis.crypto.randomUUID();
    attempt.current = { fingerprint, key };
    return key;
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const validation = validateForm(form);
    if (Object.keys(validation).length > 0) {
      setErrors(validation);
      setFormError("Review the highlighted ticket fields.");
      requestAnimationFrame(() => errorSummary.current?.focus());
      return;
    }

    const payload: TicketFormState = {
      category: form.category,
      subject: form.subject.trim(),
      description: form.description.trim(),
    };
    setPending(true);
    setFormError(null);
    try {
      const ticket = await createTraderTicket(payload, idempotencyKey(payload));
      attempt.current = null;
      void navigate(`/app/support/${encodeURIComponent(ticket.id)}`, { replace: true });
    } catch (error: unknown) {
      const apiError = normalizeError(error);
      if (apiError === null) return;
      if (apiError.status === 400 || apiError.status === 422) {
        const serverErrors = (apiError.validation ?? []).reduce<TicketErrors>((result, issue) => {
          if (issue.path === "subject") return { ...result, subject: "Review the subject." };
          if (issue.path === "description") {
            return { ...result, description: "Review the support message." };
          }
          if (issue.path === "category") {
            return { ...result, category: "Choose a supported category." };
          }
          return result;
        }, {});
        setErrors(serverErrors);
      }
      setFormError(resourceErrorMessage(apiError, "support ticket"));
      requestAnimationFrame(() => errorSummary.current?.focus());
    } finally {
      setPending(false);
    }
  }

  const content = (
    <AccountArea
      title="New support ticket"
      description="Send a customer-visible message to Prop Venturas Support."
      aside={
        <Button asChild variant="ghost">
          <Link to="/app/support">
            <ArrowLeftIcon data-icon="inline-start" aria-hidden="true" />
            Back to tickets
          </Link>
        </Button>
      }
    >
      <Card>
        <CardHeader>
          <CardTitle asChild>
            <h2>How can support help?</h2>
          </CardTitle>
          <CardDescription>
            Choose one backend-supported category and describe the issue. Priority and staff routing
            are managed by support, not by this form.
          </CardDescription>
        </CardHeader>
        <form onSubmit={(event) => void submit(event)} noValidate>
          <CardContent>
            <FieldGroup>
              {formError === null ? null : (
                <div ref={errorSummary} tabIndex={-1}>
                  <Alert variant="destructive">
                    <AlertTitle>Ticket not created</AlertTitle>
                    <AlertDescription>{formError}</AlertDescription>
                  </Alert>
                </div>
              )}
              {form.category === "PAYMENT" ? (
                <Alert>
                  <CircleDollarSignIcon aria-hidden="true" />
                  <AlertTitle>Payment support is communication only</AlertTitle>
                  <AlertDescription>
                    Creating this ticket does not refund, reverse, approve, or otherwise change a
                    payment.
                  </AlertDescription>
                </Alert>
              ) : null}
              <Field data-invalid={errors.category === undefined ? undefined : true}>
                <FieldLabel htmlFor="support-category">Category</FieldLabel>
                <Select
                  value={form.category}
                  onValueChange={(value) => {
                    if (isTicketCategory(value)) updateField("category", value);
                  }}
                  disabled={pending}
                >
                  <SelectTrigger
                    id="support-category"
                    aria-invalid={errors.category === undefined ? undefined : true}
                    aria-describedby="support-category-description support-category-error"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {TRADER_TICKET_CATEGORIES.map((category) => (
                        <SelectItem key={category} value={category}>
                          {ticketCategoryLabel(category)}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <FieldDescription id="support-category-description">
                  Categories come directly from the trader support contract.
                </FieldDescription>
                <FieldError id="support-category-error">{errors.category}</FieldError>
              </Field>
              <Field data-invalid={errors.subject === undefined ? undefined : true}>
                <FieldLabel htmlFor="support-subject">Subject</FieldLabel>
                <Input
                  id="support-subject"
                  name="subject"
                  autoComplete="off"
                  maxLength={240}
                  value={form.subject}
                  onChange={(event) => updateField("subject", event.target.value)}
                  onBlur={() =>
                    setErrors((current) => {
                      const next = { ...current };
                      const error = validateField("subject", form.subject);
                      if (error === undefined) delete next.subject;
                      else next.subject = error;
                      return next;
                    })
                  }
                  aria-invalid={errors.subject === undefined ? undefined : true}
                  aria-describedby="support-subject-description support-subject-error"
                  disabled={pending}
                />
                <FieldDescription id="support-subject-description">
                  A concise summary, up to 240 characters.
                </FieldDescription>
                <FieldError id="support-subject-error">{errors.subject}</FieldError>
              </Field>
              <Field data-invalid={errors.description === undefined ? undefined : true}>
                <FieldLabel htmlFor="support-description">Message</FieldLabel>
                <Textarea
                  id="support-description"
                  name="description"
                  autoComplete="off"
                  maxLength={20_000}
                  value={form.description}
                  onChange={(event) => updateField("description", event.target.value)}
                  onBlur={() =>
                    setErrors((current) => {
                      const next = { ...current };
                      const error = validateField("description", form.description);
                      if (error === undefined) delete next.description;
                      else next.description = error;
                      return next;
                    })
                  }
                  aria-invalid={errors.description === undefined ? undefined : true}
                  aria-describedby="support-description-description support-description-error"
                  disabled={pending}
                />
                <FieldDescription id="support-description-description">
                  Include the relevant context, but never include passwords or session secrets.
                </FieldDescription>
                <FieldError id="support-description-error">{errors.description}</FieldError>
              </Field>
            </FieldGroup>
          </CardContent>
          <CardFooter className="mt-6 flex-wrap border-t border-border pt-5">
            <Button type="submit" disabled={pending}>
              {pending ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <SendIcon data-icon="inline-start" aria-hidden="true" />
              )}
              {pending ? "Creating…" : "Create ticket"}
            </Button>
            <Button asChild variant="ghost">
              <Link to="/app/support">Cancel</Link>
            </Button>
          </CardFooter>
        </form>
      </Card>
    </AccountArea>
  );

  return (
    <Day42AppShell
      sectionLabel="Create trader support ticket"
      session={session}
      onRetrySession={retrySession}
    >
      {content}
    </Day42AppShell>
  );
}
