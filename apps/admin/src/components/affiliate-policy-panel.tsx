import { useCallback, useRef, useState } from "react";
import {
  AFFILIATE_FIRST_FUNDED_ACTIVATION_CATEGORIES,
  type AffiliateCategoryPolicyPreview,
  type AffiliateCategoryPolicyValues,
  type AffiliateCategoryPolicyVersion,
} from "@propfirm/contracts/admin-operations";
import { Button } from "@propfirm/ui/components/button";
import { Textarea } from "@propfirm/ui/components/textarea";
import { useCommandKey } from "../hooks/use-command-key";
import { useDetailedResource } from "../hooks/use-detailed-resource";
import {
  activatePolicy,
  categoryPolicyOverview,
  createPolicyDraft,
  previewPolicy,
  reauthenticateAffiliate,
  updatePolicyDraft,
} from "../lib/affiliate-api";
import { formatInstant } from "../lib/affiliate-format";
import { FAILURE_LABEL, failureKind, isRetryableFailure } from "../lib/phase-history-api";
import { LabeledInput, LabeledSelect, LoadingBlock, Unset } from "./affiliate-ui";
import { GuardedActionDialog } from "./guarded-action-dialog";
import { FailureNotice } from "./phase-history-ui";
import { Notice } from "./ui";

const WEEKS = ["2", "3", "4"] as const;

interface Form {
  reactivation: "" | "TRUE" | "FALSE";
  firstFunded: "" | (typeof AFFILIATE_FIRST_FUNDED_ACTIVATION_CATEGORIES)[number];
  multiweek: Record<(typeof WEEKS)[number], string>;
  reason: string;
}

const EMPTY: Form = {
  reactivation: "",
  firstFunded: "",
  multiweek: { "2": "", "3": "", "4": "" },
  reason: "",
};

type Part = { category: "FIRST_PURCHASE" | "ORDINARY_RENEWAL"; weeks: number };

function partsText(parts: readonly Part[] | undefined): string {
  return parts === undefined
    ? ""
    : parts.map((part) => `${part.category}:${part.weeks}`).join(", ");
}

function parseParts(text: string): Part[] | "INVALID" | null {
  if (text.trim() === "") return null;
  const parts: Part[] = [];
  for (const raw of text.split(",")) {
    const match = /^\s*(FIRST_PURCHASE|ORDINARY_RENEWAL):([1-9]\d?)\s*$/.exec(raw);
    if (match === null) return "INVALID";
    parts.push({ category: match[1] as Part["category"], weeks: Number(match[2]) });
  }
  return parts;
}

function formOf(version: AffiliateCategoryPolicyVersion): Form {
  const allocation = version.multiweekFirstPurchaseAllocation ?? {};
  return {
    reactivation:
      version.reactivationCountsTowardRenewals === null
        ? ""
        : version.reactivationCountsTowardRenewals
          ? "TRUE"
          : "FALSE",
    firstFunded: version.firstFundedActivationCategory ?? "",
    multiweek: {
      "2": partsText(allocation["2"]),
      "3": partsText(allocation["3"]),
      "4": partsText(allocation["4"]),
    },
    reason: "",
  };
}

/** `undefined` when an allocation row is malformed. `null` means unset. */
function valuesOf(form: Form): AffiliateCategoryPolicyValues | undefined {
  const allocation: Record<string, Part[]> = {};
  for (const weeks of WEEKS) {
    const parsed = parseParts(form.multiweek[weeks]);
    if (parsed === "INVALID") return undefined;
    if (parsed !== null) allocation[weeks] = parsed;
  }
  return {
    multiweekFirstPurchaseAllocation: Object.keys(allocation).length === 0 ? null : allocation,
    firstFundedActivationCategory: form.firstFunded === "" ? null : form.firstFunded,
    reactivationCountsTowardRenewals:
      form.reactivation === "" ? null : form.reactivation === "TRUE",
  };
}

function BooleanValue({ value }: { value: boolean | null }) {
  if (value === null) return <Unset />;
  return <span>{value ? "Yes (true)" : "No (false)"}</span>;
}

function Values({ version }: { version: AffiliateCategoryPolicyVersion }) {
  const allocation = version.multiweekFirstPurchaseAllocation;
  return (
    <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-3">
      <div>
        <dt className="text-xs text-muted-foreground">Reactivation counts toward renewals</dt>
        <dd className="text-sm">
          <BooleanValue value={version.reactivationCountsTowardRenewals} />
        </dd>
      </div>
      <div>
        <dt className="text-xs text-muted-foreground">First Funded activation category</dt>
        <dd className="text-sm">{version.firstFundedActivationCategory ?? <Unset />}</dd>
      </div>
      <div>
        <dt className="text-xs text-muted-foreground">Multi-week first-purchase allocation</dt>
        <dd className="admin-break text-sm">
          {allocation === null ? (
            <Unset />
          ) : (
            WEEKS.map((weeks) => (
              <span key={weeks} className="block">
                {weeks} weeks:{" "}
                {allocation[weeks] === undefined ? <Unset /> : partsText(allocation[weeks])}
              </span>
            ))
          )}
        </dd>
      </div>
    </dl>
  );
}

function PreviewResult({ preview }: { preview: AffiliateCategoryPolicyPreview }) {
  return (
    <div className="space-y-2 text-sm">
      <p className="font-medium">Affected cases (server preview)</p>
      <ul className="list-disc pl-4">
        {preview.multiweekAllocation.map((row) => (
          <li key={row.weeks}>
            {row.weeks}-week first purchase:{" "}
            {row.configured ? "allocation configured" : "gated (unset)"}
          </li>
        ))}
        <li>
          Reactivation counting rule: {preview.reactivationCountRuleSet ? "set" : "gated (unset)"}
        </li>
        <li>
          First Funded activation category:{" "}
          {preview.firstFundedActivationCategorySet ? "set" : "gated (unset)"}
        </li>
      </ul>
      {preview.closedGates.length > 0 ? (
        <Notice title="Gates this version leaves closed">
          These cases stay refused by the server until the values are configured:{" "}
          {preview.closedGates.join(", ")}.
        </Notice>
      ) : (
        <Notice title="No closed gates" variant="success">
          This version configures every D18 value.
        </Notice>
      )}
    </div>
  );
}

/**
 * D18 category policy. Unset is not false: "unset" keeps the dependent cases gated, "No" is an
 * explicit configured value. Drafts have no effect until previewed and activated with a reason and
 * a scoped reauthentication.
 */
export function CategoryPolicyPanel() {
  const resource = useDetailedResource(
    useCallback((signal: AbortSignal) => categoryPolicyOverview(signal), []),
  );
  const [form, setForm] = useState<Form>(EMPTY);
  const [editing, setEditing] = useState<AffiliateCategoryPolicyVersion | null>(null);
  const [notice, setNotice] = useState<{
    tone: "success" | "destructive";
    title: string;
    text: string;
  } | null>(null);
  const [previews, setPreviews] = useState<Record<string, AffiliateCategoryPolicyPreview>>({});
  const [saving, setSaving] = useState(false);
  const [target, setTarget] = useState<AffiliateCategoryPolicyVersion | null>(null);
  const keys = useCommandKey();
  const returnFocus = useRef<HTMLElement | null>(null);
  const overview = resource.data;
  const set = <K extends keyof Form>(key: K, value: Form[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  if (resource.loading) return <LoadingBlock />;
  if (resource.error !== null || overview === null)
    return <FailureNotice error={resource.error} onRetry={resource.reload} />;

  const latest = overview.versions.reduce(
    (max, version) => Math.max(max, version.versionNumber),
    0,
  );

  function failure(error: unknown, what: string) {
    const kind = failureKind(error);
    if (!isRetryableFailure(error)) keys.reset();
    setNotice({
      tone: "destructive",
      title: FAILURE_LABEL[kind],
      text:
        kind === "STALE" || kind === "CONFLICT"
          ? `${what} was not applied because the policy changed. The list was refreshed.`
          : error instanceof Error
            ? error.message
            : `${what} was not applied.`,
    });
    if (kind === "STALE" || kind === "CONFLICT") resource.refresh();
  }

  async function saveDraft() {
    if (saving) return;
    const values = valuesOf(form);
    if (values === undefined) {
      setNotice({
        tone: "destructive",
        title: "Invalid allocation",
        text: "Write each allocation as CATEGORY:weeks pairs, for example FIRST_PURCHASE:1, ORDINARY_RENEWAL:1.",
      });
      return;
    }
    setSaving(true);
    setNotice(null);
    try {
      const reason = form.reason.trim();
      if (editing === null) {
        const body = { values, reason, expectedLatestVersion: latest };
        await createPolicyDraft(body, keys.keyFor(`create|${JSON.stringify(body)}`));
      } else {
        const body = { values, ...(reason === "" ? {} : { reason }) };
        await updatePolicyDraft(
          editing.id,
          body,
          keys.keyFor(`patch|${editing.id}|${JSON.stringify(body)}`),
        );
        setPreviews((current) => {
          const next = { ...current };
          delete next[editing.id];
          return next;
        });
      }
      keys.reset();
      setNotice({
        tone: "success",
        title: editing === null ? "Draft saved" : "Draft updated",
        text: "The draft has no effect until it is previewed and activated.",
      });
      setForm(EMPTY);
      setEditing(null);
      resource.refresh();
    } catch (error) {
      failure(error, "The draft");
    } finally {
      setSaving(false);
    }
  }

  async function runPreview(version: AffiliateCategoryPolicyVersion) {
    setNotice(null);
    try {
      const preview = await previewPolicy(version.id);
      setPreviews((current) => ({ ...current, [version.id]: preview }));
    } catch (error) {
      failure(error, "The preview");
    }
  }

  async function confirm(input: { reason: string; password: string; totpCode: string }) {
    if (target === null) return false;
    const expected = overview?.active?.versionNumber ?? null;
    const fingerprint = `activate|${target.id}|${expected ?? "none"}|${input.reason}`;
    const proof = await reauthenticateAffiliate(
      "AFFILIATE_CATEGORY_POLICY_ACTIVATE",
      input.password,
      input.totpCode,
    );
    try {
      await activatePolicy(
        target.id,
        { reason: input.reason, expectedActiveVersion: expected },
        proof,
        keys.keyFor(fingerprint),
      );
      keys.reset();
      setNotice({
        tone: "success",
        title: "Category policy activated",
        text: `Version ${target.versionNumber} is active. Cases whose values are unset stay gated.`,
      });
      resource.refresh();
      return true;
    } catch (error) {
      if (!isRetryableFailure(error)) {
        keys.reset();
        resource.refresh();
      }
      throw error;
    }
  }

  return (
    <section aria-label="Category policy" className="space-y-4">
      <h3 className="text-base font-semibold">Category policy (D18)</h3>
      <p className="text-xs text-muted-foreground">
        Unset is not false. An unset value keeps the dependent case refused; the editor never
        supplies a default.
      </p>
      {notice && (
        <Notice title={notice.title} variant={notice.tone}>
          {notice.text}
        </Notice>
      )}
      <div className="space-y-2 rounded-md border border-border p-3">
        <h4 className="text-sm font-semibold">Active policy</h4>
        {overview.active === null ? (
          <p className="text-sm text-muted-foreground">
            No active policy. Every D18 value is unset and the affected cases are gated.
          </p>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              Version {overview.active.versionNumber}, activated{" "}
              {formatInstant(overview.active.activatedAt)}
            </p>
            <Values version={overview.active} />
          </>
        )}
      </div>

      <div className="space-y-3 rounded-md border border-border p-3">
        <h4 className="text-sm font-semibold">
          {editing === null ? "New draft" : `Edit draft version ${editing.versionNumber}`}
        </h4>
        <div className="grid gap-3 sm:grid-cols-2">
          <LabeledSelect
            label="Reactivation counts toward renewals"
            value={form.reactivation}
            onChange={(value) => set("reactivation", value as Form["reactivation"])}
            options={[
              { value: "", label: "Unset" },
              { value: "TRUE", label: "Yes (true)" },
              { value: "FALSE", label: "No (false)" },
            ]}
          />
          <LabeledSelect
            label="First Funded activation category"
            value={form.firstFunded}
            onChange={(value) => set("firstFunded", value as Form["firstFunded"])}
            options={[
              { value: "", label: "Unset" },
              ...AFFILIATE_FIRST_FUNDED_ACTIVATION_CATEGORIES.map((category) => ({
                value: category,
                label: category.replaceAll("_", " "),
              })),
            ]}
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          {WEEKS.map((weeks) => (
            <LabeledInput
              key={weeks}
              label={`${weeks}-week first-purchase allocation`}
              value={form.multiweek[weeks]}
              placeholder="Unset"
              onChange={(value) =>
                setForm((current) => ({
                  ...current,
                  multiweek: { ...current.multiweek, [weeks]: value },
                }))
              }
            />
          ))}
        </div>
        <p className="text-xs text-muted-foreground">
          Allocation: CATEGORY:weeks pairs (FIRST_PURCHASE or ORDINARY_RENEWAL), comma separated.
          Blank leaves the purchase length unset and gated.
        </p>
        <label className="block space-y-1 text-sm font-medium">
          Reason for this draft
          <Textarea
            value={form.reason}
            maxLength={1000}
            onChange={(event) => set("reason", event.target.value)}
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            onClick={() => void saveDraft()}
            disabled={saving || (editing === null && form.reason.trim().length < 3)}
          >
            {saving ? "Saving…" : editing === null ? "Save draft" : "Update draft"}
          </Button>
          {editing !== null && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setEditing(null);
                setForm(EMPTY);
              }}
            >
              Cancel edit
            </Button>
          )}
        </div>
      </div>

      <div className="space-y-2">
        <h4 className="text-sm font-semibold">History (newest first)</h4>
        {overview.versions.length === 0 ? (
          <p className="text-sm text-muted-foreground">No versions yet.</p>
        ) : (
          <ul className="space-y-3">
            {overview.versions.map((version) => {
              const preview = previews[version.id];
              return (
                <li key={version.id} className="space-y-2 rounded-md border border-border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-medium">
                      Version {version.versionNumber} · {version.status}
                    </p>
                    {version.status === "DRAFT" && (
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            setEditing(version);
                            setForm(formOf(version));
                          }}
                        >
                          Edit policy draft {version.versionNumber}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => void runPreview(version)}
                        >
                          Preview policy draft {version.versionNumber}
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          disabled={preview === undefined}
                          title={preview === undefined ? "Preview the draft first." : undefined}
                          onClick={(event) => {
                            returnFocus.current = event.currentTarget;
                            setTarget(version);
                          }}
                        >
                          Activate policy draft {version.versionNumber}
                        </Button>
                      </div>
                    )}
                  </div>
                  <Values version={version} />
                  <p className="admin-break text-xs text-muted-foreground">
                    Reason: {version.reason} · created {formatInstant(version.createdAt)}
                  </p>
                  {preview !== undefined && <PreviewResult preview={preview} />}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <GuardedActionDialog
        open={target !== null}
        onOpenChange={(open) => {
          if (!open) setTarget(null);
        }}
        returnFocusRef={returnFocus}
        title={`Activate category policy version ${target?.versionNumber ?? ""}`}
        description="The policy applies to new commission decisions. Values left unset keep their cases gated. Requires a reason and fresh reauthentication."
        actionLabel="Activate"
        onConfirm={confirm}
      />
    </section>
  );
}
