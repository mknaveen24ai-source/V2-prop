import { UnpublishedPolicyPage, PublishedPolicyPage } from "../components/published-policy";
import { CONTACT_EMAIL } from "../data/site";
import { publishedPolicy } from "../data/policies";

export function RefundRoute() {
  const policy = publishedPolicy("REFUND");
  if (policy !== null) return <PublishedPolicyPage policy={policy} category="Refund policy" />;
  return (
    <UnpublishedPolicyPage
      category="Refund policy"
      title="Refund terms are not published yet."
      lead="This page will show the current Refund Policy, its effective date and its version history once the final text is published."
    >
      <section>
        <h2>Status</h2>
        <p>
          The Refund Policy for evaluation purchases has not been finalised or published. This
          website offers no purchases, and this page makes no promise about refunds. Please do not
          rely on it.
        </p>
      </section>
      <section>
        <h2>What will appear here</h2>
        <p>
          The published policy, the version in force, the date it takes effect and the earlier
          versions. Each purchase will record the version that applied at checkout.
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
