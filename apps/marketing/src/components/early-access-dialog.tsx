import { MailIcon } from "lucide-react";
import { Button } from "@propfirm/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@propfirm/ui/components/dialog";
import { CONTACT_EMAIL, EARLY_ACCESS_URL } from "../data/site";

export function EarlyAccessDialog({ compact = false }: { readonly compact?: boolean }) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button size={compact ? "default" : "lg"}>Request Early Access</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Request Early Access</DialogTitle>
          <DialogDescription>
            PIPZORA is in development. Early access is not publicly available yet.
          </DialogDescription>
        </DialogHeader>
        <p>
          Email your interest or questions to{" "}
          <a className="inline-link" href={`mailto:${CONTACT_EMAIL}`}>
            {CONTACT_EMAIL}
          </a>
          . The button below opens your email app with a draft you can review and send.
        </p>
        <p className="secondary-copy">
          This website does not submit or save an access request. Sending an email does not
          guarantee an invitation. Mailbox delivery has not been verified.
        </p>
        <DialogFooter>
          <Button asChild>
            <a href={EARLY_ACCESS_URL}>
              <MailIcon aria-hidden="true" data-icon="inline-start" />
              Open email draft
            </a>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
