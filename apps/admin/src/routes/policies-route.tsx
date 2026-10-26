import { useCallback, useState, type FormEvent } from "react";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { Input } from "@propfirm/ui/components/input";
import { Textarea } from "@propfirm/ui/components/textarea";
import { Badge } from "@propfirm/ui/components/badge";
import { DateValue, FactGrid, Notice, ResourcePanel } from "../components/ui";
import { errorMessage, useResource } from "../hooks/use-resource";
import { formText } from "../lib/form-data";
import {
  POLICY_DOCUMENT_TYPES,
  POLICY_TYPE_LABELS,
  POLICY_VERSION_PATTERN,
  REACCEPTANCE_TYPES,
  createPolicyDraft,
  discardPolicyDraft,
  policyDetail,
  policyList,
  publishPolicy,
  type AdminPolicyVersion,
  type PolicyContent,
  type PolicyDocumentType,
} from "../lib/policies-api";

const LEGACY_LABEL = "legacy-unversioned";

const isDocumentType = (value: string): value is PolicyDocumentType =>
  (POLICY_DOCUMENT_TYPES as readonly string[]).includes(value);

function StatusBadge({ row }: { row: AdminPolicyVersion }) {
  if (row.legacy) return <Badge variant="outline">Placeholder (before versioning)</Badge>;
  if (row.status === "PUBLISHED") return <Badge variant="success">Published</Badge>;
  if (row.status === "SCHEDULED") return <Badge variant="warning">Scheduled</Badge>;
  return <Badge variant="outline">Draft</Badge>;
}

function publishWarning(type: PolicyDocumentType): string {
  if (REACCEPTANCE_TYPES.includes(type)) {
    return "Every trader must accept this version before they can continue to use the platform (D-09). Use a later effective date to give notice.";
  }
  if (type === "REFUND") {
    return "The Refund Policy is shown on its page and recorded when a trader confirms checkout. It does not block existing traders.";
  }
  return "The Payout Terms are shown on their page and where payouts are requested. They do not block existing traders.";
}

/** A draft's publish and discard controls. Publishing is final: a published version is never edited. */
function DraftActions({
  document,
  pending,
  onPublish,
  onDiscard,
}: {
  document: PolicyContent;
  pending: boolean;
  onPublish: (effectiveAt: string | undefined) => void;
  onDiscard: () => void;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    if (formText(values, "confirmPublish") !== "yes") {
      setProblem("Confirm that this text is reviewed and final before publishing.");
      return;
    }
    const effective = formText(values, "effectiveAt");
    let effectiveAt: string | undefined;
    if (effective !== "") {
      const parsed = new Date(effective);
      if (Number.isNaN(parsed.valueOf()) || parsed.getTime() < Date.now() - 60_000) {
        setProblem("The effective date must be valid and not in the past.");
        return;
      }
      effectiveAt = parsed.toISOString();
    }
    setProblem(null);
    onPublish(effectiveAt);
  }
  return (
    <div className="space-y-4">
      <form onSubmit={publish} className="grid gap-3" aria-label="Publish this version">
        <Notice title="Publishing is final">
          {publishWarning(document.documentType)} A published version cannot be edited or deleted;
          publish a new version to change the text.
        </Notice>
        <label className="block space-y-1 text-sm">
          Effective from (leave empty to apply immediately)
          <Input name="effectiveAt" type="datetime-local" />
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="confirmPublish" value="yes" className="mt-1" />
          <span>I have reviewed this text, including legal review, and want to publish it.</span>
        </label>
        {problem && (
          <Notice title="Not published" variant="destructive">
            {problem}
          </Notice>
        )}
        <div className="flex flex-wrap gap-3">
          <Button type="submit" disabled={pending}>
            {pending ? "Working…" : "Publish version"}
          </Button>
          <Button type="button" variant="outline" disabled={pending} onClick={onDiscard}>
            Discard draft
          </Button>
        </div>
      </form>
    </div>
  );
}

export function PoliciesRoute() {
  const [type, setType] = useState<PolicyDocumentType>("TERMS");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [draftProblem, setDraftProblem] = useState<string | null>(null);
  const versions = useResource(
    useCallback((signal: AbortSignal) => policyList(type, signal), [type]),
  );
  const detail = useResource(
    useCallback(
      (signal: AbortSignal) =>
        selectedId === null ? Promise.resolve(null) : policyDetail(selectedId, signal),
      [selectedId],
    ),
  );

  async function mutate(operation: () => Promise<unknown>, success: string) {
    if (pending) return;
    setPending(true);
    setNotice(null);
    try {
      await operation();
      setNotice({ ok: true, text: success });
    } catch (error) {
      setNotice({ ok: false, text: `Action not confirmed: ${errorMessage(error)}` });
    } finally {
      versions.reload();
      detail.reload();
      setPending(false);
    }
  }

  function createDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const documentType = formText(values, "documentType");
    const version = formText(values, "version").trim();
    if (!isDocumentType(documentType)) {
      setDraftProblem("Choose the document type.");
      return;
    }
    if (!POLICY_VERSION_PATTERN.test(version) || version === LEGACY_LABEL) {
      setDraftProblem(
        "The version label uses letters, digits, dots, dashes and underscores (up to 64 characters, starting with a letter or digit).",
      );
      return;
    }
    setDraftProblem(null);
    void mutate(async () => {
      const created = await createPolicyDraft({
        documentType,
        version,
        title: formText(values, "title").trim(),
        content: formText(values, "content"),
      });
      setType(created.documentType);
      setSelectedId(created.id);
      form.reset();
    }, "Draft saved. Review it below, then publish when the text is final.");
  }

  const selected = detail.data;
  const selectedRow = versions.data?.find((row) => row.id === selectedId);

  return (
    <>
      <div>
        <p className="text-sm font-medium text-foreground-secondary">Compliance</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">Legal documents</h1>
        <p className="mt-2 max-w-3xl text-sm text-muted-foreground">
          Terms, Refund, Payout, Risk Disclosure and Privacy pages are shown to traders from the
          current published version. Until you publish a version, the pages stay marked{" "}
          <strong>DRAFT — REQUIRES LEGAL REVIEW</strong>. The text here is yours: this page does not
          provide legal terms.
        </p>
      </div>
      {notice && (
        <Notice title="Policy operation" variant={notice.ok ? "success" : "destructive"}>
          {notice.text}
        </Notice>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Versions</CardTitle>
          <CardDescription>
            History is kept: each published version stays readable and each acceptance records the
            version and its content hash.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <label className="block max-w-xs space-y-1 text-sm">
            Document type
            <select
              className="admin-select"
              value={type}
              onChange={(event) => {
                if (isDocumentType(event.target.value)) {
                  setType(event.target.value);
                  setSelectedId(null);
                }
              }}
            >
              {POLICY_DOCUMENT_TYPES.map((value) => (
                <option key={value} value={value}>
                  {POLICY_TYPE_LABELS[value]}
                </option>
              ))}
            </select>
          </label>
          <ResourcePanel
            loading={versions.loading}
            error={versions.error}
            onRetry={versions.reload}
          >
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th scope="col">Version</th>
                    <th scope="col">Status</th>
                    <th scope="col">Published</th>
                    <th scope="col">Effective</th>
                    <th scope="col">Accepted by</th>
                    <th scope="col">Content hash</th>
                  </tr>
                </thead>
                <tbody>
                  {versions.data?.map((row) => (
                    <tr key={row.id}>
                      <td className="admin-break">
                        <button
                          type="button"
                          className="font-mono underline-offset-4 hover:underline"
                          aria-label={`Open version ${row.version}`}
                          onClick={() => setSelectedId(row.id)}
                        >
                          {row.version}
                        </button>
                      </td>
                      <td>
                        <StatusBadge row={row} />
                      </td>
                      <td>
                        <DateValue value={row.publishedAt} />
                      </td>
                      <td>
                        <DateValue value={row.effectiveAt} />
                      </td>
                      <td>{row.acceptanceCount}</td>
                      <td className="font-mono text-xs">{row.contentSha256.slice(0, 12)}…</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {versions.data?.length === 0 && (
              <p className="text-sm text-muted-foreground">
                No version of this document exists yet. The public page shows its built-in text,
                marked DRAFT — REQUIRES LEGAL REVIEW.
              </p>
            )}
          </ResourcePanel>
        </CardContent>
      </Card>
      {selectedId !== null && (
        <Card>
          <CardHeader>
            <CardTitle>{selected ? selected.title : "Version"}</CardTitle>
            <CardDescription>
              Plain text, shown to traders as written; line breaks and blank lines are kept.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <ResourcePanel loading={detail.loading} error={detail.error} onRetry={detail.reload}>
              {selected && (
                <>
                  <FactGrid
                    facts={[
                      { label: "Document", value: POLICY_TYPE_LABELS[selected.documentType] },
                      { label: "Version", value: selected.version },
                      {
                        label: "SHA-256",
                        value: <span className="font-mono text-xs">{selected.contentSha256}</span>,
                      },
                      { label: "Published", value: <DateValue value={selected.publishedAt} /> },
                      { label: "Effective", value: <DateValue value={selected.effectiveAt} /> },
                    ]}
                  />
                  <pre
                    aria-label="Policy text"
                    className="max-h-[28rem] overflow-auto whitespace-pre-wrap rounded-md border border-border bg-background-secondary p-4 text-sm"
                  >
                    {selected.content}
                  </pre>
                  {selected.publishedAt === null && selectedRow?.status === "DRAFT" && (
                    <DraftActions
                      document={selected}
                      pending={pending}
                      onPublish={(effectiveAt) =>
                        void mutate(
                          () => publishPolicy(selected.id, effectiveAt),
                          "Version published.",
                        )
                      }
                      onDiscard={() =>
                        void mutate(async () => {
                          await discardPolicyDraft(selected.id);
                          setSelectedId(null);
                        }, "Draft discarded.")
                      }
                    />
                  )}
                </>
              )}
            </ResourcePanel>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader>
          <CardTitle>New draft</CardTitle>
          <CardDescription>
            Save the text as a draft first. Nothing reaches traders until you publish it.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={createDraft} className="grid gap-4" aria-label="New policy draft">
            <label className="block space-y-1 text-sm">
              Draft document type
              <select name="documentType" className="admin-select" defaultValue={type}>
                {POLICY_DOCUMENT_TYPES.map((value) => (
                  <option key={value} value={value}>
                    {POLICY_TYPE_LABELS[value]}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1 text-sm">
              Version label
              <Input name="version" required maxLength={64} placeholder="2026-11" />
            </label>
            <label className="block space-y-1 text-sm">
              Title
              <Input name="title" required maxLength={200} />
            </label>
            <label className="block space-y-1 text-sm">
              Text
              <Textarea name="content" required rows={14} maxLength={200000} />
            </label>
            {draftProblem && (
              <Notice title="Draft not saved" variant="destructive">
                {draftProblem}
              </Notice>
            )}
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Save draft"}
            </Button>
          </form>
        </CardContent>
      </Card>
    </>
  );
}
