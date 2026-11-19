import { useCallback, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { Textarea } from "@propfirm/ui/components/textarea";
import {
  ComplianceFlags,
  RecordScreeningForm,
  ScreeningFields,
  ScreeningHistory,
  readScreening,
  MATCH_IN_FORCE_PROBLEM,
} from "../components/kyc-screening";
import { DateValue, FactGrid, Notice, ResourcePanel, Status } from "../components/ui";
import { errorMessage, useResource } from "../hooks/use-resource";
import { formText } from "../lib/form-data";
import {
  decideKyc,
  downloadKycDocument,
  kycDetail,
  kycQueue,
  recordKycScreening,
  startKycReview,
  type KycScreening,
} from "../lib/operations-api";
import { AdminApiError } from "../lib/api-client";

/** Server refusals about a clearance get a plain reason; every other error keeps its own text. */
function mutationMessage(error: unknown): string {
  if (error instanceof AdminApiError && error.code === "SANCTIONS_CLEARANCE_REASON_REQUIRED")
    return MATCH_IN_FORCE_PROBLEM;
  return errorMessage(error);
}

export function KycQueueRoute() {
  const resource = useResource(useCallback(kycQueue, []));
  return (
    <>
      <div>
        <p className="text-sm font-medium text-foreground-secondary">Compliance</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">KYC review queue</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Access to private evidence and review decisions requires the scoped KYC permissions.
        </p>
      </div>
      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        <Card>
          <CardHeader>
            <CardTitle>Open cases</CardTitle>
            <CardDescription>
              {resource.data?.length ?? 0} cases require review or resubmission.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th scope="col">Case</th>
                    <th scope="col">Trader</th>
                    <th scope="col">Submission</th>
                    <th scope="col">Status</th>
                    <th scope="col">Submitted</th>
                  </tr>
                </thead>
                <tbody>
                  {resource.data?.map((item) => (
                    <tr key={item.caseId}>
                      <td className="admin-break font-mono text-xs">
                        <Link
                          to={`/kyc/${item.caseId}`}
                          className="underline-offset-4 hover:underline"
                        >
                          {item.caseId}
                        </Link>
                      </td>
                      <td>
                        <span className="admin-break">{item.email}</span>
                        <p className="font-mono text-xs text-muted-foreground">{item.userId}</p>
                      </td>
                      <td>{item.submissionNumber ?? "—"}</td>
                      <td>
                        <Status value={item.status} />
                      </td>
                      <td>
                        <DateValue value={item.submittedAt} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {resource.data?.length === 0 && (
              <p className="text-sm text-muted-foreground">No KYC cases currently need review.</p>
            )}
          </CardContent>
        </Card>
      </ResourcePanel>
    </>
  );
}

export function KycDetailRoute() {
  const { caseId = "" } = useParams();
  const resource = useResource(
    useCallback((signal: AbortSignal) => kycDetail(caseId, signal), [caseId]),
  );
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [decisionProblem, setDecisionProblem] = useState<string | null>(null);
  const detail = resource.data;

  async function mutate(operation: () => Promise<unknown>) {
    if (pending) return;
    setPending(true);
    setNotice(null);
    try {
      await operation();
      setNotice("Case change confirmed. Refreshing review evidence.");
    } catch (error) {
      setNotice(`Action not confirmed: ${mutationMessage(error)} Refresh before retrying.`);
    } finally {
      resource.reload();
      setPending(false);
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!detail) return;
    const values = new FormData(event.currentTarget);
    const action = formText(values, "action") as "APPROVE" | "REJECT" | "REQUEST_RESUBMISSION";
    const customerSafeReason = formText(values, "customerSafeReason").trim();
    const requiredCorrections = formText(values, "requiredCorrections")
      .split("\n")
      .map((value) => value.trim())
      .filter(Boolean);
    // F-03: approval needs the recorded screening and a submission that passes the country and age
    // checks. The server enforces the same rules; this saves a round trip with a clear reason.
    const latest = detail.submissions[0];
    if (
      action === "APPROVE" &&
      latest !== undefined &&
      (latest.compliance.countryRestricted || latest.compliance.ageCheck !== "OK")
    ) {
      setDecisionProblem("This submission fails the country or age check and cannot be approved.");
      return;
    }
    const { screening, problem } = readScreening(values, action, detail.screeningState);
    setDecisionProblem(problem);
    if (problem !== null) return;
    void mutate(() =>
      decideKyc(detail.caseId, {
        expectedVersion: detail.version,
        action,
        internalReason: formText(values, "internalReason").trim(),
        customerSafeReason: customerSafeReason || null,
        requiredCorrections,
        ...(screening === null ? {} : { screening }),
      }),
    );
  }
  function recordScreening(screening: KycScreening) {
    if (!detail) return;
    void mutate(() => recordKycScreening(detail.caseId, screening));
  }
  async function download(documentId: string) {
    setNotice(null);
    try {
      await downloadKycDocument(documentId);
    } catch (error) {
      setNotice(`Secure document download failed: ${errorMessage(error)}`);
    }
  }

  return (
    <>
      <div>
        <Link to="/kyc" className="text-sm text-foreground-secondary hover:underline">
          ← KYC queue
        </Link>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-foreground-secondary">Private case evidence</p>
            <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">KYC case</h1>
            <p className="admin-break mt-1 font-mono text-xs text-muted-foreground">{caseId}</p>
          </div>
          {detail && <Status value={detail.status} />}
        </div>
      </div>
      {notice && <Notice title="Review operation">{notice}</Notice>}
      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        {detail && (
          <div className="space-y-5">
            <FactGrid
              facts={[
                {
                  label: "Trader",
                  value: (
                    <Link to={`/traders/${detail.userId}`} className="font-mono hover:underline">
                      {detail.userId}
                    </Link>
                  ),
                },
                { label: "Status", value: <Status value={detail.status} /> },
                { label: "Case version", value: detail.version },
              ]}
            />
            {detail.submissions.map((submission) => (
              <Card key={submission.id}>
                <CardHeader>
                  <CardTitle>Submission {submission.submissionNumber}</CardTitle>
                  <CardDescription>
                    Immutable identity evidence and private documents.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-5">
                  <FactGrid
                    facts={[
                      {
                        label: "Legal name",
                        value: `${submission.firstName} ${submission.lastName}`,
                      },
                      { label: "Date of birth", value: submission.dateOfBirth },
                      { label: "Country", value: submission.countryCode },
                      { label: "Address", value: submission.residentialAddress },
                      { label: "Phone", value: submission.phone },
                    ]}
                  />
                  <ComplianceFlags submission={submission} />
                  <div className="grid gap-3 sm:grid-cols-3">
                    {submission.documents.map((document) => (
                      <div key={document.id} className="rounded-md border border-border p-4">
                        <p className="text-sm font-semibold">
                          {document.kind.replaceAll("_", " ")}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {document.contentType} · {document.sizeBytes} bytes ·{" "}
                          {document.validationStatus ?? "No scan status"}
                        </p>
                        <Button
                          type="button"
                          variant="outline"
                          className="mt-3"
                          onClick={() => void download(document.id)}
                        >
                          Download securely
                        </Button>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            ))}
            <Card>
              <CardHeader>
                <CardTitle>Review decision</CardTitle>
                <CardDescription>
                  Version-bound: stale concurrent decisions are rejected by the server.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {detail.status === "SUBMITTED" && (
                  <Button
                    type="button"
                    disabled={pending}
                    onClick={() => void mutate(() => startKycReview(detail.caseId, detail.version))}
                  >
                    {pending ? "Working…" : "Start review"}
                  </Button>
                )}
                {detail.status === "UNDER_REVIEW" && (
                  <form onSubmit={submit} className="grid gap-4">
                    <label className="block space-y-1 text-sm">
                      Decision
                      <select name="action" className="admin-select">
                        <option value="APPROVE">Approve</option>
                        <option value="REQUEST_RESUBMISSION">Request resubmission</option>
                        <option value="REJECT">Reject</option>
                      </select>
                    </label>
                    <label className="block space-y-1 text-sm">
                      Internal reason (never shown to trader)
                      <Textarea name="internalReason" minLength={3} maxLength={1000} required />
                    </label>
                    <label className="block space-y-1 text-sm">
                      Customer-safe reason (if needed)
                      <Textarea name="customerSafeReason" maxLength={500} />
                    </label>
                    <label className="block space-y-1 text-sm">
                      Required corrections (one per line)
                      <Textarea name="requiredCorrections" />
                    </label>
                    <ScreeningFields
                      legend="Sanctions and PEP screening"
                      hint="Required to approve (D-42): screen the applicant manually and record the result. Optional when rejecting, to record a match."
                      caseId={detail.caseId}
                      attestations={detail.screeningAttestations}
                      screeningState={detail.screeningState}
                    />
                    {decisionProblem && (
                      <Notice title="Decision not submitted" variant="destructive">
                        {decisionProblem}
                      </Notice>
                    )}
                    <Button type="submit" disabled={pending}>
                      {pending ? "Submitting…" : "Submit decision"}
                    </Button>
                  </form>
                )}
                {detail.status !== "SUBMITTED" && detail.status !== "UNDER_REVIEW" && (
                  <p className="text-sm text-muted-foreground">
                    This case cannot be decided in its current state.
                  </p>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Sanctions and PEP screening</CardTitle>
                <CardDescription>
                  Results from all of this person's cases, newest first. A match stays in force
                  until it is cleared as a false positive.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <ScreeningHistory
                  attestations={detail.screeningAttestations}
                  caseId={detail.caseId}
                />
                {detail.status === "APPROVED" && (
                  <RecordScreeningForm
                    pending={pending}
                    onRecord={recordScreening}
                    caseId={detail.caseId}
                    attestations={detail.screeningAttestations}
                    screeningState={detail.screeningState}
                  />
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Audit trail</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {detail.reviews.map((review) => (
                  <div key={review.id} className="rounded-md border border-border p-4 text-sm">
                    <div className="flex flex-wrap justify-between gap-2">
                      <Status value={review.decision} />
                      <DateValue value={review.createdAt} />
                    </div>
                    <p className="mt-2">
                      <strong>Internal:</strong> {review.internalReason}
                    </p>
                    {review.customerSafeReason && (
                      <p className="mt-1 text-muted-foreground">
                        <strong>Trader-facing:</strong> {review.customerSafeReason}
                      </p>
                    )}
                  </div>
                ))}
                {detail.reviews.length === 0 && (
                  <p className="text-sm text-muted-foreground">No decisions recorded.</p>
                )}
              </CardContent>
            </Card>
          </div>
        )}
      </ResourcePanel>
    </>
  );
}
