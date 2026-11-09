import { useCallback, useRef, useState } from "react";
import type {
  AffiliateDiscountFields,
  AffiliateDiscountPreview,
  AffiliateDiscountVersion,
} from "@propfirm/contracts/admin-operations";
import { Button } from "@propfirm/ui/components/button";
import { Textarea } from "@propfirm/ui/components/textarea";
import { useCommandKey } from "../hooks/use-command-key";
import { useDetailedResource } from "../hooks/use-detailed-resource";
import {
  activateDiscount,
  createDiscountDraft,
  disableDiscount,
  discountVersions,
  previewDiscount,
  reauthenticateAffiliate,
  updateDiscountDraft,
} from "../lib/affiliate-api";
import { formatInstant, formatSize, formatUsd } from "../lib/affiliate-format";
import { FAILURE_LABEL, failureKind, isRetryableFailure } from "../lib/phase-history-api";
import { CheckGroup, LabeledInput, LabeledSelect, LoadingBlock, Unset } from "./affiliate-ui";
import { GuardedActionDialog } from "./guarded-action-dialog";
import { FailureNotice } from "./phase-history-ui";
import { Notice } from "./ui";

type Plan = "ONE_STEP" | "TWO_STEP";
type Purpose = "PURCHASE" | "RENEWAL" | "REACTIVATION";

const PLANS: readonly { value: Plan; label: string }[] = [
  { value: "ONE_STEP", label: "One-Step" },
  { value: "TWO_STEP", label: "Two-Step" },
];
const PURPOSES: readonly { value: Purpose; label: string }[] = [
  { value: "PURCHASE", label: "Purchase" },
  { value: "RENEWAL", label: "Renewal" },
  { value: "REACTIVATION", label: "Reactivation" },
];
const SIZES = ["10000", "25000", "50000", "100000", "200000"].map((value) => ({
  value,
  label: formatSize(value),
}));

interface Form {
  discountType: "" | "PERCENTAGE" | "FIXED";
  value: string;
  capKind: "" | "NONE" | "USD_MAX";
  capUsd: string;
  validFrom: string;
  validUntil: string;
  plans: Plan[];
  sizes: string[];
  purposes: Purpose[];
  reason: string;
}

const EMPTY: Form = {
  discountType: "",
  value: "",
  capKind: "",
  capUsd: "",
  validFrom: "",
  validUntil: "",
  plans: [],
  sizes: [],
  purposes: [],
  reason: "",
};

const toLocal = (iso: string | null) =>
  iso === null ? "" : new Date(iso).toISOString().slice(0, 19);
const toInstant = (local: string) => `${local}Z`;

function formOf(version: AffiliateDiscountVersion): Form {
  return {
    discountType: version.discountType ?? "",
    value: version.value ?? "",
    capKind: version.capKind ?? "",
    capUsd: version.capUsd ?? "",
    validFrom: toLocal(version.validFrom),
    validUntil: toLocal(version.validUntil),
    plans: version.eligiblePlans ?? [],
    sizes: (version.eligibleSizes ?? []).map((size) => size.split(".")[0] ?? size),
    purposes: version.eligiblePurposes ?? [],
    reason: "",
  };
}

/** A new draft sends only what was entered: a blank field stays unset. */
function createFields(form: Form): AffiliateDiscountFields {
  return {
    ...(form.discountType === "" ? {} : { discountType: form.discountType }),
    ...(form.value.trim() === "" ? {} : { value: form.value.trim() }),
    ...(form.capKind === "" ? {} : { capKind: form.capKind }),
    ...(form.capUsd.trim() === "" ? {} : { capUsd: form.capUsd.trim() }),
    ...(form.validFrom === "" ? {} : { validFrom: toInstant(form.validFrom) }),
    ...(form.validUntil === "" ? {} : { validUntil: toInstant(form.validUntil) }),
    ...(form.plans.length === 0 ? {} : { eligiblePlans: form.plans }),
    ...(form.sizes.length === 0 ? {} : { eligibleSizes: form.sizes }),
    ...(form.purposes.length === 0 ? {} : { eligiblePurposes: form.purposes }),
  };
}

/** A draft edit sends every field; an explicit null clears it back to unset. */
function patchFields(form: Form): AffiliateDiscountFields {
  return {
    discountType: form.discountType === "" ? null : form.discountType,
    value: form.value.trim() === "" ? null : form.value.trim(),
    capKind: form.capKind === "" ? null : form.capKind,
    capUsd: form.capUsd.trim() === "" ? null : form.capUsd.trim(),
    validFrom: form.validFrom === "" ? null : toInstant(form.validFrom),
    validUntil: form.validUntil === "" ? null : toInstant(form.validUntil),
    eligiblePlans: form.plans.length === 0 ? null : form.plans,
    eligibleSizes: form.sizes.length === 0 ? null : form.sizes,
    eligiblePurposes: form.purposes.length === 0 ? null : form.purposes,
  };
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="admin-break text-sm">{children}</dd>
    </div>
  );
}

function VersionSummary({ version }: { version: AffiliateDiscountVersion }) {
  return (
    <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-3">
      <Field label="Type">{version.discountType ?? <Unset />}</Field>
      <Field label="Value">
        {version.value === null ? (
          <Unset />
        ) : version.discountType === "PERCENTAGE" ? (
          `${version.value}%`
        ) : (
          formatUsd(version.value)
        )}
      </Field>
      <Field label="Cap">
        {version.capKind === null ? (
          <Unset />
        ) : version.capKind === "NONE" ? (
          "No cap"
        ) : version.capUsd === null ? (
          <Unset />
        ) : (
          formatUsd(version.capUsd)
        )}
      </Field>
      <Field label="Valid from">
        {version.validFrom === null ? <Unset /> : formatInstant(version.validFrom)}
      </Field>
      <Field label="Valid until">
        {version.validUntil === null ? <Unset /> : formatInstant(version.validUntil)}
      </Field>
      <Field label="Plans">{version.eligiblePlans?.join(", ") ?? <Unset />}</Field>
      <Field label="Account sizes">
        {version.eligibleSizes?.map(formatSize).join(", ") ?? <Unset />}
      </Field>
      <Field label="Purposes">{version.eligiblePurposes?.join(", ") ?? <Unset />}</Field>
    </dl>
  );
}

function PreviewResult({ preview }: { preview: AffiliateDiscountPreview }) {
  if (!preview.complete)
    return (
      <Notice title="Incomplete: cannot be activated" variant="destructive">
        Missing required fields: {preview.missing.join(", ")}. No value is assumed for them, and
        affected discount cases stay refused until they are configured.
      </Notice>
    );
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">
        Server preview for one-week invoices. The higher actual USD discount wins and discounts
        never stack.
      </p>
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
              <th scope="col">Plan</th>
              <th scope="col">Size</th>
              <th scope="col">Purpose</th>
              <th scope="col">List price</th>
              <th scope="col">This draft</th>
              <th scope="col">Winner</th>
              <th scope="col">Winning discount</th>
              <th scope="col">Net</th>
              <th scope="col">Commission basis</th>
            </tr>
          </thead>
          <tbody>
            {preview.lines.map((line) => (
              <tr key={`${line.plan}-${line.size}-${line.purpose}`}>
                <td>{line.plan}</td>
                <td>{formatSize(line.size)}</td>
                <td>{line.purpose}</td>
                <td>{formatUsd(line.listPrice)}</td>
                <td>{formatUsd(line.candidateDiscount)}</td>
                <td>{line.winningSource.replace("_", " ")}</td>
                <td>{formatUsd(line.winningDiscount)}</td>
                <td>{formatUsd(line.net)}</td>
                <td>{formatUsd(line.commissionBasis)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {preview.unsafe.length > 0 && (
        <Notice title="Combinations the server marks unsafe" variant="destructive">
          <ul className="list-disc pl-4">
            {preview.unsafe.map((item) => (
              <li key={`${item.plan}-${item.size}`}>
                {item.plan} {item.size}: {item.detail}
              </li>
            ))}
          </ul>
        </Notice>
      )}
    </div>
  );
}

/**
 * D10 discount configuration for the global scope (`codeId` null) or one affiliate code. Every
 * field is optional: unset is shown as Unset and is never submitted as zero. Activation needs a
 * complete server preview in this session, a reason and a fresh scoped reauthentication.
 */
export function DiscountPanel({ codeId, title }: { codeId: string | null; title: string }) {
  const resource = useDetailedResource(
    useCallback((signal: AbortSignal) => discountVersions(codeId, signal), [codeId]),
  );
  const [form, setForm] = useState<Form>(EMPTY);
  const [editing, setEditing] = useState<AffiliateDiscountVersion | null>(null);
  const [notice, setNotice] = useState<{
    tone: "success" | "destructive";
    title: string;
    text: string;
  } | null>(null);
  const [previews, setPreviews] = useState<Record<string, AffiliateDiscountPreview>>({});
  const [previewing, setPreviewing] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [dialog, setDialog] = useState<{
    kind: "activate" | "disable";
    version: AffiliateDiscountVersion;
  } | null>(null);
  const keys = useCommandKey();
  const returnFocus = useRef<HTMLElement | null>(null);
  const versions = resource.data;

  const set = <K extends keyof Form>(key: K, value: Form[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  if (resource.loading) return <LoadingBlock />;
  if (resource.error !== null || versions === null)
    return <FailureNotice error={resource.error} onRetry={resource.reload} />;

  const active = versions.find((version) => version.status === "ACTIVE") ?? null;
  const latest = versions.reduce((max, version) => Math.max(max, version.versionNumber), 0);

  function failure(error: unknown, what: string) {
    if (!isRetryableFailure(error)) keys.reset();
    setNotice({
      tone: "destructive",
      title: FAILURE_LABEL[failureKind(error)],
      text:
        failureKind(error) === "STALE" || failureKind(error) === "CONFLICT"
          ? `${what} was not applied because the configuration changed. The list was refreshed.`
          : error instanceof Error
            ? error.message
            : `${what} was not applied.`,
    });
    if (failureKind(error) === "STALE" || failureKind(error) === "CONFLICT") resource.refresh();
  }

  async function saveDraft() {
    if (saving) return;
    setSaving(true);
    setNotice(null);
    try {
      const reason = form.reason.trim();
      if (editing === null) {
        const body = { fields: createFields(form), reason, expectedLatestVersion: latest };
        await createDiscountDraft(
          codeId,
          body,
          keys.keyFor(`create|${codeId}|${JSON.stringify(body)}`),
        );
      } else {
        const body = { fields: patchFields(form), ...(reason === "" ? {} : { reason }) };
        await updateDiscountDraft(
          codeId,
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
        text: "The draft has no effect on pricing until it is previewed and activated.",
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

  async function runPreview(version: AffiliateDiscountVersion) {
    setPreviewing(version.id);
    setNotice(null);
    try {
      const preview = await previewDiscount(codeId, version.id);
      setPreviews((current) => ({ ...current, [version.id]: preview }));
    } catch (error) {
      failure(error, "The preview");
    } finally {
      setPreviewing(null);
    }
  }

  async function confirm(input: { reason: string; password: string; totpCode: string }) {
    if (dialog === null) return false;
    const { kind, version } = dialog;
    const fingerprint = `${kind}|${version.id}|${active?.versionNumber ?? "none"}|${input.reason}`;
    const proof = await reauthenticateAffiliate(
      "AFFILIATE_DISCOUNT_CHANGE",
      input.password,
      input.totpCode,
    );
    try {
      if (kind === "activate")
        await activateDiscount(
          codeId,
          version.id,
          {
            reason: input.reason,
            expectedActiveVersion: active === null ? null : active.versionNumber,
          },
          proof,
          keys.keyFor(fingerprint),
        );
      else await disableDiscount(codeId, version.id, input.reason, proof, keys.keyFor(fingerprint));
      keys.reset();
      setNotice({
        tone: "success",
        title: kind === "activate" ? "Discount activated" : "Discount disabled",
        text:
          kind === "activate"
            ? `Version ${version.versionNumber} applies to newly issued invoices only. Existing invoices keep their original terms.`
            : `Version ${version.versionNumber} no longer applies to newly issued invoices.`,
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
    <section aria-label={title} className="space-y-4">
      <h3 className="text-base font-semibold">{title}</h3>
      <p className="text-xs text-muted-foreground">
        Applies to newly issued invoices only. The higher actual USD discount wins; discounts never
        stack with another coupon. Required fields have no default: an incomplete version cannot be
        activated.
      </p>
      {notice && (
        <Notice title={notice.title} variant={notice.tone}>
          {notice.text}
        </Notice>
      )}
      <div className="space-y-2 rounded-md border border-border p-3">
        <h4 className="text-sm font-semibold">Active version</h4>
        {active === null ? (
          <p className="text-sm text-muted-foreground">
            No active discount. Newly issued invoices carry no affiliate discount from this scope.
          </p>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              Version {active.versionNumber}, activated {formatInstant(active.activatedAt)}
            </p>
            <VersionSummary version={active} />
          </>
        )}
      </div>

      <div className="space-y-3 rounded-md border border-border p-3">
        <h4 className="text-sm font-semibold">
          {editing === null ? "New draft" : `Edit draft version ${editing.versionNumber}`}
        </h4>
        <div className="grid gap-3 sm:grid-cols-3">
          <LabeledSelect
            label="Discount type"
            value={form.discountType}
            onChange={(value) => set("discountType", value as Form["discountType"])}
            options={[
              { value: "", label: "Unset" },
              { value: "PERCENTAGE", label: "Percentage" },
              { value: "FIXED", label: "Fixed USD" },
            ]}
          />
          <LabeledInput
            label={form.discountType === "FIXED" ? "Value (USD)" : "Value (percent)"}
            value={form.value}
            onChange={(value) => set("value", value)}
            inputMode="decimal"
            placeholder="Unset"
          />
          <LabeledSelect
            label="Cap"
            value={form.capKind}
            onChange={(value) => set("capKind", value as Form["capKind"])}
            options={[
              { value: "", label: "Unset" },
              { value: "NONE", label: "No cap" },
              { value: "USD_MAX", label: "Maximum USD" },
            ]}
          />
          <LabeledInput
            label="Cap amount (USD)"
            value={form.capUsd}
            onChange={(value) => set("capUsd", value)}
            inputMode="decimal"
            placeholder="Unset"
            disabled={form.capKind !== "USD_MAX"}
          />
          <LabeledInput
            label="Valid from (UTC)"
            type="datetime-local"
            value={form.validFrom}
            onChange={(value) => set("validFrom", value)}
          />
          <LabeledInput
            label="Valid until (UTC, exclusive)"
            type="datetime-local"
            value={form.validUntil}
            onChange={(value) => set("validUntil", value)}
          />
        </div>
        <CheckGroup
          legend="Eligible plans"
          options={PLANS}
          selected={form.plans}
          onChange={(next) => set("plans", next)}
          hint="Nothing selected leaves the field unset."
        />
        <CheckGroup
          legend="Eligible account sizes"
          options={SIZES}
          selected={form.sizes}
          onChange={(next) => set("sizes", next)}
          hint="Nothing selected leaves the field unset."
        />
        <CheckGroup
          legend="Eligible purposes"
          options={PURPOSES}
          selected={form.purposes}
          onChange={(next) => set("purposes", next)}
          hint="Nothing selected leaves the field unset."
        />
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
        <h4 className="text-sm font-semibold">Version history (newest first)</h4>
        {versions.length === 0 ? (
          <p className="text-sm text-muted-foreground">No versions yet. Every field is unset.</p>
        ) : (
          <ul className="space-y-3">
            {versions.map((version) => {
              const preview = previews[version.id];
              return (
                <li key={version.id} className="space-y-2 rounded-md border border-border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-medium">
                      Version {version.versionNumber} · {version.status}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {version.status === "DRAFT" && (
                        <>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => {
                              setEditing(version);
                              setForm(formOf(version));
                            }}
                          >
                            Edit draft {version.versionNumber}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={previewing === version.id}
                            onClick={() => void runPreview(version)}
                          >
                            Preview draft {version.versionNumber}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            disabled={preview === undefined || !preview.complete}
                            title={
                              preview?.complete === true
                                ? undefined
                                : "Preview the draft first; an incomplete draft cannot be activated."
                            }
                            onClick={(event) => {
                              returnFocus.current = event.currentTarget;
                              setDialog({ kind: "activate", version });
                            }}
                          >
                            Activate draft {version.versionNumber}
                          </Button>
                        </>
                      )}
                      {version.status === "ACTIVE" && (
                        <Button
                          type="button"
                          size="sm"
                          variant="destructive"
                          onClick={(event) => {
                            returnFocus.current = event.currentTarget;
                            setDialog({ kind: "disable", version });
                          }}
                        >
                          Disable version {version.versionNumber}
                        </Button>
                      )}
                    </div>
                  </div>
                  <VersionSummary version={version} />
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
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
        returnFocusRef={returnFocus}
        title={
          dialog?.kind === "disable"
            ? `Disable discount version ${dialog.version.versionNumber}`
            : `Activate discount version ${dialog?.version.versionNumber ?? ""}`
        }
        description={
          dialog?.kind === "disable"
            ? "New invoices stop using this discount. Issued invoices keep their terms. Requires a reason and fresh reauthentication."
            : "The version applies to newly issued invoices only; issued invoices keep their terms and any protected commission rate is unchanged. Requires a reason and fresh reauthentication."
        }
        actionLabel={dialog?.kind === "disable" ? "Disable" : "Activate"}
        destructive={dialog?.kind === "disable"}
        onConfirm={confirm}
      />
    </section>
  );
}
