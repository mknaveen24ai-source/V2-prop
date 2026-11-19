import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import { DateValue, Notice } from "./ui";
import { formText } from "../lib/form-data";
import {
  KYC_SCREENING_LISTS,
  KYC_SCREENING_OUTCOMES,
  KYC_SCREENING_REASON_CODES,
  type KycCase,
  type KycScreening,
} from "../lib/operations-api";

type Submission = KycCase["submissions"][number];
type Decision = "APPROVE" | "REJECT" | "REQUEST_RESUBMISSION";

const OUTCOME_LABELS: Record<(typeof KYC_SCREENING_OUTCOMES)[number], string> = {
  NO_MATCH: "No match on any list checked",
  SANCTIONS_MATCH: "Sanctions list match",
  PEP_MATCH: "Politically exposed person (PEP) match",
  POSSIBLE_MATCH: "Possible match, needs review",
};
const LIST_LABELS: Record<(typeof KYC_SCREENING_LISTS)[number], string> = {
  SANCTIONS_OFAC: "Sanctions: OFAC",
  SANCTIONS_UN: "Sanctions: UN",
  SANCTIONS_EU: "Sanctions: EU",
  SANCTIONS_UK: "Sanctions: UK",
  SANCTIONS_OTHER: "Sanctions: other list",
  PEP: "PEP list",
};
const REASON_LABELS: Record<(typeof KYC_SCREENING_REASON_CODES)[number], string> = {
  NO_HIT: "No hit",
  FALSE_POSITIVE_CLEARED: "False positive cleared",
  ESCALATED_FOR_REVIEW: "Escalated for compliance review",
  CONFIRMED_HIT: "Confirmed hit",
};

export const MATCH_IN_FORCE_PROBLEM =
  "A match is in force for this person. Tick False positive cleared and every match you reviewed, or record a match outcome.";

const isOutcome = (value: string): value is KycScreening["outcome"] =>
  (KYC_SCREENING_OUTCOMES as readonly string[]).includes(value);

/**
 * What the reviewer must act on for one submission (F-03). The server computes the flags; Ukraine
 * cannot be blocked by country code, so the reviewer checks the region from the documents (D-41).
 */
export function ComplianceFlags({ submission }: { submission: Submission }) {
  const { countryRestricted, regionReviewRequired, ageCheck } = submission.compliance;
  if (!countryRestricted && !regionReviewRequired && ageCheck === "OK") return null;
  return (
    <div className="space-y-3" data-testid="kyc-compliance-flags">
      {countryRestricted && (
        <Notice title="Restricted country" variant="destructive">
          The submission country ({submission.countryCode}) is on the restricted list, so this case
          cannot be approved and payouts for it are blocked. Reject it or escalate it.
        </Notice>
      )}
      {regionReviewRequired && (
        <Notice title="Check the region before approving">
          The submission country is Ukraine. Occupied regions cannot be blocked by country code, so
          check the region on the address and the proof-of-address document. Reject the case if the
          applicant resides in a restricted region.
        </Notice>
      )}
      {ageCheck !== "OK" && (
        <Notice title="Date of birth fails the age check" variant="destructive">
          {ageCheck === "UNDER_MINIMUM_AGE"
            ? "The applicant is under the minimum age, so the case cannot be approved."
            : "The date of birth is not a valid past date, so the case cannot be approved."}
        </Notice>
      )}
    </div>
  );
}

/** "This case" or a link to the other case that recorded a result (F-04B). */
function CaseReference({
  entryCaseId,
  currentCaseId,
}: {
  entryCaseId: string;
  currentCaseId: string;
}) {
  if (entryCaseId === currentCaseId) return <span>This case</span>;
  return (
    <Link to={`/kyc/${entryCaseId}`} className="underline">
      Case {entryCaseId.slice(0, 8)}
    </Link>
  );
}

/** The recorded sanctions/PEP results of this person, newest first. Codes only. */
export function ScreeningHistory({
  attestations,
  caseId,
}: {
  attestations: KycCase["screeningAttestations"];
  caseId: string;
}) {
  return (
    <div className="space-y-3">
      {attestations.map((entry) => (
        <div key={entry.id} className="rounded-md border border-border p-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex flex-wrap items-center gap-2">
              <Badge variant={entry.outcome === "NO_MATCH" ? "success" : "danger"}>
                {entry.outcome.replaceAll("_", " ")}
              </Badge>
              {entry.outcome !== "NO_MATCH" && entry.inForce !== undefined && (
                <Badge variant={entry.inForce ? "danger" : "secondary"}>
                  {entry.inForce ? "In force" : "Cleared"}
                </Badge>
              )}
            </span>
            <DateValue value={entry.attestedAt} />
          </div>
          <p className="mt-2">
            <strong>Lists checked:</strong> {entry.listsChecked.join(", ")}
          </p>
          {entry.reasonCodes.length > 0 && (
            <p className="mt-1 text-muted-foreground">
              <strong>Reason codes:</strong> {entry.reasonCodes.join(", ")}
            </p>
          )}
          <p className="mt-1 font-mono text-xs text-muted-foreground">
            Recorded by {entry.adminId}
            {entry.caseId !== undefined && (
              <>
                {" · "}
                <CaseReference entryCaseId={entry.caseId} currentCaseId={caseId} />
              </>
            )}
          </p>
        </div>
      ))}
      {attestations.length === 0 && (
        <p className="text-sm text-muted-foreground">
          No screening result is recorded. Payout release stays blocked until one is.
        </p>
      )}
    </div>
  );
}

/**
 * Reads the screening fields of a form. Returns the typed screening (or null when nothing was
 * chosen) and the first problem the reviewer can fix. The server enforces the same rules.
 */
export function readScreening(
  values: FormData,
  action: Decision | "RECORD",
  screeningState?: KycCase["screeningState"],
): { screening: KycScreening | null; problem: string | null } {
  const outcomeText = formText(values, "screeningOutcome");
  const lists = values
    .getAll("screeningLists")
    .filter(
      (value): value is KycScreening["listsChecked"][number] =>
        typeof value === "string" && (KYC_SCREENING_LISTS as readonly string[]).includes(value),
    );
  const reasons = values
    .getAll("screeningReasonCodes")
    .filter(
      (value): value is KycScreening["reasonCodes"][number] =>
        typeof value === "string" &&
        (KYC_SCREENING_REASON_CODES as readonly string[]).includes(value),
    );
  const required = action === "APPROVE" || action === "RECORD";
  if (outcomeText === "" && lists.length === 0 && reasons.length === 0) {
    return {
      screening: null,
      problem: required
        ? "Record the sanctions and PEP screening result before approving this case."
        : null,
    };
  }
  if (!isOutcome(outcomeText)) {
    return { screening: null, problem: "Choose the screening outcome." };
  }
  if (lists.length === 0) {
    return { screening: null, problem: "Tick every list you checked." };
  }
  if (formText(values, "screeningConfirmed") !== "yes") {
    return {
      screening: null,
      problem: "Confirm that you screened this applicant against the lists ticked.",
    };
  }
  if (action === "APPROVE" && outcomeText !== "NO_MATCH") {
    return {
      screening: null,
      problem: "A case with a match or possible match cannot be approved. Reject it or escalate.",
    };
  }
  if (
    outcomeText === "NO_MATCH" &&
    (!lists.includes("PEP") || !lists.some((list) => list.startsWith("SANCTIONS_")))
  ) {
    return {
      screening: null,
      problem: "A no-match result must cover the PEP list and at least one sanctions list.",
    };
  }
  const inForce = screeningState?.matchIdsInForce ?? [];
  const reviewed = values
    .getAll("reviewedMatchIds")
    .filter((value): value is string => typeof value === "string" && inForce.includes(value));
  const cleared = reasons.includes("FALSE_POSITIVE_CLEARED");
  if (outcomeText === "NO_MATCH" && inForce.length > 0 && screeningState?.clearable === true) {
    if (!cleared) {
      return { screening: null, problem: MATCH_IN_FORCE_PROBLEM };
    }
    if (reviewed.length < inForce.length) {
      return { screening: null, problem: "Tick every match in force that you reviewed." };
    }
  }
  return {
    screening: {
      outcome: outcomeText,
      listsChecked: lists,
      reasonCodes: reasons,
      ...(outcomeText === "NO_MATCH" && cleared && reviewed.length > 0
        ? { reviewedMatchIds: reviewed }
        : {}),
    },
    problem: null,
  };
}

/** The attestation fields: outcome, lists checked, reason codes and the explicit confirmation. */
export function ScreeningFields({
  legend,
  hint,
  caseId,
  attestations = [],
  screeningState,
}: {
  legend: string;
  hint: string;
  caseId: string;
  attestations?: KycCase["screeningAttestations"];
  screeningState?: KycCase["screeningState"];
}) {
  const inForceIds = screeningState?.matchIdsInForce ?? [];
  const matches = attestations.filter((entry) => inForceIds.includes(entry.id));
  return (
    <fieldset className="grid gap-3 rounded-md border border-border p-4">
      <legend className="px-1 text-sm font-semibold">{legend}</legend>
      <p className="text-xs text-muted-foreground">{hint}</p>
      <label className="block space-y-1 text-sm">
        Screening outcome
        <select name="screeningOutcome" className="admin-select" defaultValue="">
          <option value="">Select the outcome…</option>
          {KYC_SCREENING_OUTCOMES.map((outcome) => (
            <option key={outcome} value={outcome}>
              {OUTCOME_LABELS[outcome]}
            </option>
          ))}
        </select>
      </label>
      {screeningState?.state === "MATCH" && !screeningState.clearable && (
        <Notice title="Confirmed hit on file" variant="destructive">
          A confirmed hit is on file for this person. It cannot be cleared.
        </Notice>
      )}
      {screeningState?.state === "MATCH" && screeningState.clearable && matches.length > 0 && (
        <fieldset className="grid gap-1 rounded-md border border-border p-3 text-sm">
          <legend className="px-1 font-semibold">Matches in force</legend>
          <p className="text-xs text-muted-foreground">
            To clear, tick False positive cleared and every match you reviewed.
          </p>
          {matches.map((entry) => (
            <label key={entry.id} className="flex items-start gap-2">
              <input type="checkbox" name="reviewedMatchIds" value={entry.id} className="mt-1" />
              <span>
                {OUTCOME_LABELS[isOutcome(entry.outcome) ? entry.outcome : "POSSIBLE_MATCH"]},{" "}
                <DateValue value={entry.attestedAt} />,{" "}
                {entry.caseId === undefined || entry.caseId === caseId
                  ? "this case"
                  : `case ${entry.caseId.slice(0, 8)}`}
              </span>
            </label>
          ))}
        </fieldset>
      )}
      <div role="group" aria-label="Lists checked" className="grid gap-1 text-sm sm:grid-cols-2">
        {KYC_SCREENING_LISTS.map((list) => (
          <label key={list} className="flex items-center gap-2">
            <input type="checkbox" name="screeningLists" value={list} /> {LIST_LABELS[list]}
          </label>
        ))}
      </div>
      <div role="group" aria-label="Reason codes" className="grid gap-1 text-sm sm:grid-cols-2">
        {KYC_SCREENING_REASON_CODES.map((code) => (
          <label key={code} className="flex items-center gap-2">
            <input type="checkbox" name="screeningReasonCodes" value={code} /> {REASON_LABELS[code]}
          </label>
        ))}
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="screeningConfirmed" value="yes" className="mt-1" />
        <span>
          I screened this applicant against the lists ticked above and the outcome is recorded
          accurately. Do not type names or other personal data here.
        </span>
      </label>
    </fieldset>
  );
}

/** Adds a result to an already approved case: older approvals and later matches (D-42). */
export function RecordScreeningForm({
  pending,
  onRecord,
  caseId,
  attestations,
  screeningState,
}: {
  pending: boolean;
  onRecord: (screening: KycScreening) => void;
  caseId: string;
  attestations: KycCase["screeningAttestations"];
  screeningState?: KycCase["screeningState"];
}) {
  const [problem, setProblem] = useState<string | null>(null);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = readScreening(new FormData(event.currentTarget), "RECORD", screeningState);
    setProblem(result.problem);
    if (result.screening !== null) onRecord(result.screening);
  }
  return (
    <form onSubmit={submit} className="grid gap-4" aria-label="Record screening result">
      <ScreeningFields
        legend="Record a screening result"
        hint="A match blocks payouts and new Funded accounts for this person until it is cleared."
        caseId={caseId}
        attestations={attestations}
        screeningState={screeningState}
      />
      {problem && (
        <Notice title="Screening not recorded" variant="destructive">
          {problem}
        </Notice>
      )}
      <Button type="submit" disabled={pending}>
        {pending ? "Recording…" : "Record screening result"}
      </Button>
    </form>
  );
}
