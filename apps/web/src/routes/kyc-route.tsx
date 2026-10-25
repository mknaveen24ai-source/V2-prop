import * as React from "react";
import { FileCheck2Icon, RefreshCwIcon, ShieldCheckIcon, UploadIcon } from "lucide-react";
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
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@propfirm/ui/components/field";
import { Input } from "@propfirm/ui/components/input";
import { Spinner } from "@propfirm/ui/components/spinner";
import { CommerceShell } from "../components/commerce-shell";
import { ContentContainer } from "../components/content-container";
import { PageHeader } from "../components/page-header";
import { useDocumentMeta } from "../hooks/use-document-meta";
import {
  getKycStatus,
  submitKyc,
  type KycDocumentUpload,
  type TraderKycStatus,
} from "../lib/account-operations-api";
import { formText } from "../lib/form-data";

type State =
  | Readonly<{ status: "loading" }>
  | Readonly<{ status: "ready"; value: TraderKycStatus }>
  | Readonly<{ status: "error" }>;

const FILE_TYPES = new Set(["image/jpeg", "image/png", "application/pdf"]);

function statusVariant(status: string): "success" | "danger" | "warning" | "outline" {
  if (status === "APPROVED") return "success";
  if (status === "REJECTED") return "danger";
  if (["REQUIRED", "RESUBMISSION_REQUIRED"].includes(status)) return "warning";
  return "outline";
}

async function documentUpload(
  kind: KycDocumentUpload["kind"],
  file: File,
): Promise<KycDocumentUpload> {
  if (!FILE_TYPES.has(file.type) || (kind === "SELFIE" && file.type === "application/pdf")) {
    throw new Error("Choose JPEG or PNG for the selfie, and JPEG, PNG, or PDF for documents.");
  }
  if (file.size === 0 || file.size > 10 * 1024 * 1024) {
    throw new Error("Each document must be between 1 byte and 10 MiB.");
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("The selected file could not be read."));
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("The selected file could not be encoded."));
    };
    reader.readAsDataURL(file);
  });
  const base64 = dataUrl.split(",", 2)[1];
  if (base64 === undefined) throw new Error("The selected file could not be encoded.");
  return { kind, contentType: file.type as KycDocumentUpload["contentType"], base64 };
}

export function KycRoute() {
  useDocumentMeta(
    "Identity verification — Prop Venturas",
    "Submit and track required Prop Venturas identity verification.",
  );
  const [version, reload] = React.useReducer((value: number) => value + 1, 0);
  const [state, setState] = React.useState<State>({ status: "loading" });
  const [submitting, setSubmitting] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    setState({ status: "loading" });
    void getKycStatus()
      .then((value) => {
        if (active) setState({ status: "ready", value });
      })
      .catch(() => {
        if (active) setState({ status: "error" });
      });
    return () => {
      active = false;
    };
  }, [version]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>, kyc: TraderKycStatus) {
    event.preventDefault();
    if (submitting || kyc.caseId === null) return;
    setSubmitting(true);
    setError(null);
    const form = new FormData(event.currentTarget);
    try {
      const id = form.get("governmentId");
      const selfie = form.get("selfie");
      const address = form.get("proofOfAddress");
      if (!(id instanceof File) || !(selfie instanceof File) || !(address instanceof File)) {
        throw new Error("All three documents are required.");
      }
      const documents = await Promise.all([
        documentUpload("GOVERNMENT_ID", id),
        documentUpload("SELFIE", selfie),
        documentUpload("PROOF_OF_ADDRESS", address),
      ]);
      await submitKyc(kyc.caseId, {
        firstName: formText(form, "firstName"),
        lastName: formText(form, "lastName"),
        dateOfBirth: formText(form, "dateOfBirth"),
        residentialAddress: formText(form, "residentialAddress"),
        countryCode: formText(form, "countryCode").toUpperCase(),
        phone: formText(form, "phone"),
        documents,
      });
      reload();
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Identity evidence could not be submitted.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  const value = state.status === "ready" ? state.value : null;
  const canSubmit = value !== null && ["REQUIRED", "RESUBMISSION_REQUIRED"].includes(value.status);

  return (
    <CommerceShell sectionLabel="Identity verification">
      <ContentContainer className="flex flex-col gap-6 py-6 sm:gap-8 sm:py-8">
        <PageHeader
          title="Identity verification"
          description="Evidence is encrypted, privately stored, and shown here only as a review status."
          aside={
            value === null ? null : (
              <Badge variant={statusVariant(value.status)}>
                {value.status.replaceAll("_", " ")}
              </Badge>
            )
          }
        />

        {state.status === "loading" ? (
          <div className="flex min-h-48 items-center justify-center" role="status">
            <Spinner />
            <span className="sr-only">Loading KYC status</span>
          </div>
        ) : null}
        {state.status === "error" ? (
          <Alert>
            <RefreshCwIcon aria-hidden="true" />
            <AlertTitle>Verification status unavailable</AlertTitle>
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
              No status was inferred.
              <Button type="button" variant="outline" onClick={reload}>
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}

        {value?.status === "NOT_REQUIRED" ? (
          <Card>
            <CardHeader>
              <CardTitle>Nothing to submit</CardTitle>
              <CardDescription>
                KYC is created automatically after a challenge is approved.
              </CardDescription>
            </CardHeader>
          </Card>
        ) : null}

        {value !== null && !canSubmit ? (
          <Card className="border-border-strong">
            <CardHeader>
              <div>
                <CardTitle>Review status</CardTitle>
                <CardDescription>Case {value.caseId}</CardDescription>
              </div>
              <FileCheck2Icon aria-hidden="true" />
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <p className="text-sm text-foreground-secondary">
                {value.status === "APPROVED"
                  ? "Verification is approved. Universal Funded activation is handled by the backend."
                  : value.status === "REJECTED"
                    ? "This verification was rejected. Contact support if you need help."
                    : "Your evidence is in the review queue. No further upload is currently accepted."}
              </p>
              {value.customerSafeReason === null ? null : (
                <Alert>
                  <AlertTitle>Reviewer note</AlertTitle>
                  <AlertDescription>{value.customerSafeReason}</AlertDescription>
                </Alert>
              )}
            </CardContent>
          </Card>
        ) : null}

        {canSubmit && value !== null ? (
          <Card className="border-border-strong">
            <CardHeader>
              <CardTitle>
                {value.status === "RESUBMISSION_REQUIRED"
                  ? "Correct and resubmit evidence"
                  : "Submit identity evidence"}
              </CardTitle>
              <CardDescription>
                All fields and exactly three documents are required. Each file is limited to 10 MiB.
              </CardDescription>
            </CardHeader>
            <form onSubmit={(event) => void handleSubmit(event, value)}>
              <CardContent>
                <FieldGroup>
                  <div className="grid gap-5 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor="kyc-first-name">First name</FieldLabel>
                      <Input
                        id="kyc-first-name"
                        name="firstName"
                        required
                        maxLength={100}
                        autoComplete="given-name"
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="kyc-last-name">Last name</FieldLabel>
                      <Input
                        id="kyc-last-name"
                        name="lastName"
                        required
                        maxLength={100}
                        autoComplete="family-name"
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="kyc-dob">Date of birth</FieldLabel>
                      <Input
                        id="kyc-dob"
                        name="dateOfBirth"
                        type="date"
                        required
                        autoComplete="bday"
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="kyc-country">Country code</FieldLabel>
                      <Input
                        id="kyc-country"
                        name="countryCode"
                        required
                        minLength={2}
                        maxLength={2}
                        placeholder="IN"
                        autoComplete="country"
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="kyc-phone">Phone</FieldLabel>
                      <Input
                        id="kyc-phone"
                        name="phone"
                        type="tel"
                        required
                        placeholder="+919876543210"
                        autoComplete="tel"
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor="kyc-address">Residential address</FieldLabel>
                      <Input
                        id="kyc-address"
                        name="residentialAddress"
                        required
                        minLength={5}
                        maxLength={500}
                        autoComplete="street-address"
                      />
                    </Field>
                  </div>
                  <Field>
                    <FieldLabel htmlFor="kyc-id">Government ID</FieldLabel>
                    <Input
                      id="kyc-id"
                      name="governmentId"
                      type="file"
                      accept="image/jpeg,image/png,application/pdf"
                      required
                    />
                    <FieldDescription>JPEG, PNG, or PDF.</FieldDescription>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="kyc-selfie">Selfie</FieldLabel>
                    <Input
                      id="kyc-selfie"
                      name="selfie"
                      type="file"
                      accept="image/jpeg,image/png"
                      required
                    />
                    <FieldDescription>JPEG or PNG only.</FieldDescription>
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="kyc-address-proof">Proof of address</FieldLabel>
                    <Input
                      id="kyc-address-proof"
                      name="proofOfAddress"
                      type="file"
                      accept="image/jpeg,image/png,application/pdf"
                      required
                    />
                  </Field>
                  {error === null ? null : <FieldError>{error}</FieldError>}
                </FieldGroup>
              </CardContent>
              <CardFooter className="justify-between gap-3">
                <span className="flex items-center gap-2 text-caption text-muted-foreground">
                  <ShieldCheckIcon aria-hidden="true" />
                  Private evidence channel
                </span>
                <Button type="submit" disabled={submitting}>
                  {submitting ? (
                    <Spinner data-icon="inline-start" />
                  ) : (
                    <UploadIcon data-icon="inline-start" aria-hidden="true" />
                  )}
                  Submit evidence
                </Button>
              </CardFooter>
            </form>
          </Card>
        ) : null}
      </ContentContainer>
    </CommerceShell>
  );
}
