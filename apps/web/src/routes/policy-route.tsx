import { useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { Card, CardContent, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import { ContentContainer } from "../components/content-container";
import { useDocumentMeta } from "../hooks/use-document-meta";
import { ApiClientError } from "../lib/api-client";
import {
  POLICY_DRAFT_BANNER,
  getPolicyPage,
  getPolicyVersion,
  policyName,
  policyPath,
  policyTypeFromSlug,
  type PolicyPageView,
  type PolicyVersionContent,
} from "../lib/policy-api";

type Loaded =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "page"; page: PolicyPageView }
  | { status: "version"; document: PolicyVersionContent };

function utcDate(value: string | null): string {
  return value === null ? "not scheduled" : new Date(value).toUTCString();
}

/**
 * L-01: the current version of a policy document, rendered from `policy_documents`, with its
 * version history. Until the founder publishes a reviewed version the page stays marked as a draft.
 */
export function PolicyRoute() {
  const { slug } = useParams();
  const [search] = useSearchParams();
  const type = policyTypeFromSlug(slug);
  const requestedVersion = search.get("version");
  const name = type === null ? "Policy" : policyName(type);
  useDocumentMeta(`${name} — Prop Venturas`, `The current Prop Venturas ${name}.`);
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" });

  useEffect(() => {
    if (type === null) {
      setLoaded({ status: "error", message: "This policy document does not exist." });
      return;
    }
    const controller = new AbortController();
    setLoaded({ status: "loading" });
    const request =
      requestedVersion === null
        ? getPolicyPage(type, controller.signal).then((page) => ({ status: "page", page }) as const)
        : getPolicyVersion(type, requestedVersion, controller.signal).then(
            (document) => ({ status: "version", document }) as const,
          );
    request.then(setLoaded).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setLoaded({
        status: "error",
        message:
          error instanceof ApiClientError && error.status === 404
            ? "This policy version was not found."
            : "The policy could not be loaded. Try again shortly.",
      });
    });
    return () => controller.abort();
  }, [type, requestedVersion]);

  const document =
    loaded.status === "page"
      ? loaded.page.display.document
      : loaded.status === "version"
        ? loaded.document
        : null;
  const draft =
    loaded.status === "page"
      ? loaded.page.display.kind !== "PUBLISHED"
      : loaded.status === "version" && loaded.document.publishedAt === null;

  return (
    <main className="min-h-screen bg-background py-10">
      <ContentContainer>
        <Card className="mx-auto max-w-3xl">
          <CardHeader>
            <CardTitle asChild>
              <h1>{document?.title ?? name}</h1>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {loaded.status === "loading" && <p role="status">Loading…</p>}
            {loaded.status === "error" && <p role="alert">{loaded.message}</p>}
            {draft && (
              <p role="note" className="font-semibold">
                {POLICY_DRAFT_BANNER}
              </p>
            )}
            {loaded.status === "page" && document === null && (
              <p>This document has not been published yet.</p>
            )}
            {document !== null && (
              <>
                <p className="text-sm text-muted-foreground">
                  Version {document.version}
                  {document.publishedAt !== null && ` · effective ${utcDate(document.effectiveAt)}`}
                </p>
                <div className="whitespace-pre-wrap break-words">{document.content}</div>
              </>
            )}
            {loaded.status === "version" && type !== null && (
              <Link to={policyPath(type)}>View the current version</Link>
            )}
            {loaded.status === "page" && loaded.page.upcoming !== null && (
              <p role="status">
                Version {loaded.page.upcoming.version} takes effect on{" "}
                {utcDate(loaded.page.upcoming.effectiveAt)}.
              </p>
            )}
            {loaded.status === "page" && type !== null && loaded.page.history.length > 0 && (
              <section aria-labelledby="policy-history">
                <h2 id="policy-history" className="font-semibold">
                  Version history
                </h2>
                <ul>
                  {loaded.page.history.map((entry) => (
                    <li key={entry.id}>
                      {entry.legacy ? (
                        <>Accepted before document versioning (text not recorded)</>
                      ) : (
                        <Link
                          to={`${policyPath(type)}?version=${encodeURIComponent(entry.version)}`}
                        >
                          Version {entry.version}
                        </Link>
                      )}{" "}
                      · effective {utcDate(entry.effectiveAt)}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </CardContent>
        </Card>
      </ContentContainer>
    </main>
  );
}
