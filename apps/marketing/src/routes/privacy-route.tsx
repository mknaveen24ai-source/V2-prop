import { Link } from "react-router-dom";
import { PageIntro, LegalNotice, LegalContents } from "../components/editorial";
import { CONTACT_EMAIL } from "../data/site";
import { PublishedPolicyPage } from "../components/published-policy";
import { publishedPolicy } from "../data/policies";

export function PrivacyRoute() {
  const policy = publishedPolicy("PRIVACY");
  if (policy !== null) return <PublishedPolicyPage policy={policy} category="Privacy notice" />;
  return (
    <>
      <PageIntro category="Website privacy notice" title="Simple website. Clear data practices.">
        <p>
          A draft notice for this static pre-launch website. It does not describe data processing by
          a future trading service.
        </p>
      </PageIntro>
      <div className="container">
        <LegalNotice />
      </div>
      <article className="legal-body container">
        <LegalContents
          label="Privacy notice contents"
          sections={[
            { id: "website-purpose", label: "What this website does" },
            { id: "theme-preference", label: "Your theme preference" },
            { id: "email-communication", label: "Email communication" },
            { id: "hosting-information", label: "Hosting and connection information" },
            { id: "unconfirmed-details", label: "Details requiring confirmation" },
            { id: "future-services", label: "Future services" },
          ]}
        />
        <section>
          <h2 id="website-purpose" tabIndex={-1}>
            What this website does
          </h2>
          <p>
            This site provides product information. It has no account registration, contact form,
            payment processing or waitlist database. The application does not send visitor
            information to a Prop Venturas backend, advertising tracker or analytics service.
          </p>
        </section>
        <section>
          <h2 id="theme-preference" tabIndex={-1}>
            Your theme preference
          </h2>
          <p>
            If you change the light or dark theme, the site stores the choice in your browser's
            local storage under <code>prop-venturas-marketing-theme</code>. It contains only “light”
            or “dark”, stays on your device and is not sent by this application to a server. You can
            remove it by clearing this site's browser storage.
          </p>
          <p>
            This application does not set cookies. Hosting infrastructure may have separate
            practices that must be checked before publication.
          </p>
        </section>
        <section>
          <h2 id="email-communication" tabIndex={-1}>
            Email communication
          </h2>
          <p>
            Email links open your own email app. Nothing is submitted through this website. If you
            choose to send a message, its contents, address and delivery information are handled by
            your email provider and the recipient's email service.
          </p>
          <p>
            If you choose Copy email address, the site writes only the public contact address to
            your clipboard. This does not send a message or create a signup. If copying is
            unavailable, you can select and copy the displayed address yourself.
          </p>
          <p>
            Only share information necessary for your enquiry. Mailbox delivery, the recipient's
            service provider, retention practices and the process for privacy requests need founder
            confirmation.
          </p>
        </section>
        <section>
          <h2 id="hosting-information" tabIndex={-1}>
            Hosting and connection information
          </h2>
          <p>
            A static hosting provider may process technical connection information, including IP
            addresses and request logs, to serve and protect the site. Cloudflare Pages is the
            intended host; its configuration, logging, retention and applicable privacy
            documentation must be reviewed before deployment.
          </p>
        </section>
        <section>
          <h2 id="unconfirmed-details" tabIndex={-1}>
            Details requiring confirmation
          </h2>
          <ul>
            <li>
              The operator's legal identity, contact address and applicable privacy obligations.
            </li>
            <li>
              The actual hosting and email providers, processing locations and retention periods.
            </li>
            <li>
              How access, correction or deletion requests will be handled under applicable law.
            </li>
          </ul>
          <p>
            These details are not established by this draft. Contact{" "}
            <a href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a> with questions, subject to
            mailbox setup and delivery verification.
          </p>
        </section>
        <section>
          <h2 id="future-services" tabIndex={-1}>
            Future services
          </h2>
          <p>
            If registration, analytics tracking, AI services or a trading service are introduced,
            this notice must be reviewed and updated before their use. See the{" "}
            <Link to="/terms">pre-launch website terms</Link>.
          </p>
        </section>
      </article>
    </>
  );
}
