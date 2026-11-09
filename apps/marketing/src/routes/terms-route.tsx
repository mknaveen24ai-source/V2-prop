import { Link } from "react-router-dom";
import { PageIntro, LegalNotice, LegalContents } from "../components/editorial";
import { CONTACT_EMAIL } from "../data/site";
import { PublishedPolicyPage } from "../components/published-policy";
import { publishedPolicy } from "../data/policies";

export function TermsRoute() {
  const policy = publishedPolicy("TERMS");
  if (policy !== null) return <PublishedPolicyPage policy={policy} category="Terms of service" />;
  return (
    <>
      <PageIntro category="Pre-launch website terms" title="Understand what is available today.">
        <p>
          Draft information about using this website. Commercial participation terms require founder
          and legal confirmation before publication.
        </p>
      </PageIntro>
      <div className="container">
        <LegalNotice />
      </div>
      <article className="legal-body container">
        <LegalContents
          label="Website terms contents"
          sections={[
            { id: "purpose-availability", label: "Purpose and availability" },
            { id: "simulation-results", label: "Simulation and results" },
            { id: "early-access-enquiries", label: "Early-access enquiries" },
            { id: "product-information", label: "Product information" },
            { id: "responsible-use", label: "Responsible use" },
            { id: "commercial-details", label: "Commercial and legal details still required" },
            { id: "privacy-contact", label: "Questions and privacy" },
          ]}
        />
        <section>
          <h2 id="purpose-availability" tabIndex={-1}>
            Purpose and availability
          </h2>
          <p>
            This website introduces Prop Venturas, a simulated trading platform in development. It
            provides no trader login, evaluation purchase, checkout or live brokerage service.
            Product descriptions and roadmap items are informational and do not promise a release
            date.
          </p>
        </section>
        <section>
          <h2 id="simulation-results" tabIndex={-1}>
            Simulation and results
          </h2>
          <p>
            Account sizes describe virtual balances. Simulated execution and hypothetical results
            differ from real markets and do not guarantee trading success. Read the{" "}
            <Link to="/risk-disclosure">risk disclosure</Link> before interpreting product
            information.
          </p>
        </section>
        <section>
          <h2 id="early-access-enquiries" tabIndex={-1}>
            Early-access enquiries
          </h2>
          <p>
            Early-access links open an email draft, and early-access buttons explain the email-only
            enquiry flow. Open email draft opens your email app; Copy email address lets you use
            webmail. You decide whether to send a message through your email service. This site does
            not save enquiries, create an account, reserve an evaluation or confirm a waitlist
            position. Access and responses are not guaranteed.
          </p>
        </section>
        <section>
          <h2 id="product-information" tabIndex={-1}>
            Product information
          </h2>
          <p>
            The evaluation figures describe the approved rolling-subscription product configuration
            for One-Step and Two-Step evaluations. Future product availability and participation
            will depend on verified operations and separately confirmed terms.
          </p>
          <p>
            AI integrations are planned, not yet live. No relationship or endorsement by an AI
            provider is represented.
          </p>
        </section>
        <section>
          <h2 id="responsible-use" tabIndex={-1}>
            Responsible use
          </h2>
          <p>
            Please use this information responsibly and avoid attempts to disrupt the website or
            misrepresent Prop Venturas. The site contains no personalized investment advice.
          </p>
        </section>
        <section>
          <h2 id="commercial-details" tabIndex={-1}>
            Commercial and legal details still required
          </h2>
          <p>
            This draft establishes no purchase, refund, payout, arbitration or jurisdiction terms.
            The operator's legal identity, registered address, eligible territories, participation
            requirements and any binding commercial conditions require confirmation and legal review
            before a public service is offered.
          </p>
          <p>Publication of this draft is not a substitute for that review.</p>
        </section>
        <section>
          <h2 id="privacy-contact" tabIndex={-1}>
            Questions and privacy
          </h2>
          <p>
            Contact <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>, subject to mailbox
            setup and delivery verification. See the{" "}
            <Link to="/privacy">website privacy notice</Link> for the current static site's data
            practices.
          </p>
        </section>
      </article>
    </>
  );
}
