import { Fragment, type ReactNode } from "react";
import { PageIntro, LegalNotice } from "./editorial";
import { CONTACT_EMAIL } from "../data/site";
import type { PublishedPolicy } from "../data/policies";

/** UTC calendar date, so the prerendered HTML does not depend on the build machine's zone. */
const day = (iso: string) => iso.slice(0, 10);

/** Plain text: blank lines separate paragraphs, single line breaks are kept. Never interpreted as markup. */
function PolicyText({ content }: { readonly content: string }) {
  return (
    <section className="policy-text" aria-label="Policy text">
      {content
        .split(/\n{2,}/)
        .filter((paragraph) => paragraph.trim().length > 0)
        .map((paragraph, index) => (
          <p key={index}>
            {paragraph.split("\n").map((line, lineIndex) => (
              <Fragment key={lineIndex}>
                {lineIndex > 0 ? <br /> : null}
                {line}
              </Fragment>
            ))}
          </p>
        ))}
    </section>
  );
}

/** A founder-published version, with its number, effective date, content hash and history. */
export function PublishedPolicyPage({
  policy,
  category,
}: {
  readonly policy: PublishedPolicy;
  readonly category: string;
}) {
  return (
    <>
      <PageIntro category={category} title={policy.title}>
        <p>
          Version {policy.version}, effective{" "}
          <time dateTime={policy.effectiveAt}>{day(policy.effectiveAt)}</time>.
        </p>
      </PageIntro>
      <article className="legal-body container">
        <dl className="policy-meta">
          <div>
            <dt>Version</dt>
            <dd>{policy.version}</dd>
          </div>
          <div>
            <dt>Effective</dt>
            <dd>
              <time dateTime={policy.effectiveAt}>{day(policy.effectiveAt)}</time>
            </dd>
          </div>
          <div>
            <dt>Published</dt>
            <dd>
              <time dateTime={policy.publishedAt}>{day(policy.publishedAt)}</time>
            </dd>
          </div>
          <div>
            <dt>Content hash (SHA-256)</dt>
            <dd>
              <code>{policy.contentSha256.slice(0, 16)}</code>
            </dd>
          </div>
        </dl>
        <PolicyText content={policy.content} />
        {policy.history.length > 0 && (
          <section>
            <h2>Version history</h2>
            <ul>
              {policy.history.map((entry) => (
                <li key={entry.version}>
                  Version {entry.version}, effective{" "}
                  <time dateTime={entry.effectiveAt}>{day(entry.effectiveAt)}</time>
                  {entry.version === policy.version ? " (current)" : ""}
                </li>
              ))}
            </ul>
          </section>
        )}
        <p>
          Questions: <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>.
        </p>
      </article>
    </>
  );
}

/** The page shown for a document the founder has not published yet. It promises nothing. */
export function UnpublishedPolicyPage({
  category,
  title,
  lead,
  children,
}: {
  readonly category: string;
  readonly title: string;
  readonly lead: string;
  readonly children: ReactNode;
}) {
  return (
    <>
      <PageIntro category={category} title={title}>
        <p>{lead}</p>
      </PageIntro>
      <div className="container">
        <LegalNotice />
      </div>
      <article className="legal-body container">{children}</article>
    </>
  );
}
