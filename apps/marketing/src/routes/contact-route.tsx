import { MailIcon } from "lucide-react";
import { Button } from "@propfirm/ui/components/button";
import { PageIntro, Photo } from "../components/editorial";
import { CONTACT_EMAIL, EARLY_ACCESS_URL } from "../data/site";

export function ContactRoute() {
  return (
    <>
      <PageIntro category="Contact Prop Venturas" title="A conversation starts here.">
        <p>Questions about the product, its development or early access? Write to the founder.</p>
      </PageIntro>
      <section className="section">
        <div className="container editorial-grid">
          <div className="contact-panel">
            <p className="section-label">Email</p>
            <a className="contact-email" href={`mailto:${CONTACT_EMAIL}`}>
              {CONTACT_EMAIL}
            </a>
            <p>For product questions and early-access interest.</p>
            <Button asChild size="lg">
              <a href={EARLY_ACCESS_URL}>
                <MailIcon aria-hidden="true" data-icon="inline-start" />
                Request Early Access
              </a>
            </Button>
            <p className="secondary-copy">
              This opens a draft in your email app. Review and send it there. The website does not
              collect submissions or confirm a waitlist place.
            </p>
            <p className="secondary-copy">
              Mailbox setup and email delivery have not been verified. No response time or
              invitation is guaranteed.
            </p>
          </div>
          <Photo name="water" alt="Calm water beside a concrete architectural facade" />
        </div>
      </section>
    </>
  );
}
