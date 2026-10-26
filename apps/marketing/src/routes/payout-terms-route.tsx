import { UnpublishedPolicyPage, PublishedPolicyPage } from "../components/published-policy";
import { CONTACT_EMAIL } from "../data/site";
import { publishedPolicy } from "../data/policies";

export function PayoutTermsRoute() {
  const policy = publishedPolicy("PAYOUT");
  if (policy !== null) return <PublishedPolicyPage policy={policy} category="Payout terms" />;
  return (
    <UnpublishedPolicyPage
      category="Payout terms"
      title="Payout terms are not published yet."
      lead="This page will show the current payout terms, their effective date and their version history once the final text is published."
    >
      <section>
        <h2>Status</h2>
        <p>
          The payout terms have not been finalised or published. This website offers no accounts or
          payouts, and nothing on this page promises a payout, an amount or a date. Please do not
          rely on it.
        </p>
      </section>
      <section>
        <h2>What will appear here</h2>
        <p>
          The published terms, the version in force, the date they take effect and the earlier
          versions.
        </p>
      </section>
      <section>
        <h2>Questions</h2>
        <p>
          Contact <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>, subject to mailbox setup
          and delivery verification.
        </p>
      </section>
    </UnpublishedPolicyPage>
  );
}
