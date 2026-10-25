import { useEffect, useId, useRef, useState } from "react";
import { CopyIcon, MailIcon } from "lucide-react";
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
  const [copyState, setCopyState] = useState<"idle" | "copying" | "copied" | "unavailable">("idle");
  const fallbackAddress = useRef<HTMLInputElement>(null);
  const addressId = useId();
  const copyHelpId = useId();
  useEffect(() => {
    if (copyState === "unavailable") {
      fallbackAddress.current?.focus();
      fallbackAddress.current?.select();
    }
  }, [copyState]);

  async function copyEmail() {
    setCopyState("copying");
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(CONTACT_EMAIL);
      setCopyState("copied");
    } catch {
      setCopyState("unavailable");
    }
  }

  return (
    <Dialog onOpenChange={() => setCopyState("idle")}>
      <DialogTrigger asChild>
        <Button
          size={compact ? "default" : "lg"}
          className={compact ? "header-early-access" : undefined}
          aria-label="Request Early Access"
        >
          {compact ? (
            <>
              <span className="early-access-label-full">Request Early Access</span>
              <span className="early-access-label-short">Early access</span>
            </>
          ) : (
            "Request Early Access"
          )}
        </Button>
      </DialogTrigger>
      <DialogContent className="early-access-dialog">
        <DialogHeader>
          <DialogTitle>Request Early Access</DialogTitle>
          <DialogDescription>
            Prop Venturas is in development. Early access is not publicly available yet.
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
          Using webmail? Copy the email address, paste it into a new message in your email service,
          and send your enquiry there.
        </p>
        <p className="secondary-copy">
          This website does not submit or save an access request. Sending an email does not
          guarantee an invitation. Mailbox delivery has not been verified.
        </p>
        <p role="status" aria-live="polite" aria-atomic="true" className="email-copy-status">
          {copyState === "copied"
            ? "Email address copied. Paste it into your email service. No message has been sent."
            : copyState === "unavailable"
              ? "Automatic copy is unavailable. The address below is selected; copy it using your browser or keyboard."
              : ""}
        </p>
        {copyState === "unavailable" ? (
          <div className="email-copy-fallback">
            <label htmlFor={addressId}>Email address</label>
            <input
              id={addressId}
              ref={fallbackAddress}
              readOnly
              value={CONTACT_EMAIL}
              aria-describedby={copyHelpId}
              onFocus={(event) => event.currentTarget.select()}
            />
            <span id={copyHelpId} className="secondary-copy">
              Copy with Ctrl+C or Command+C, or use your browser's copy menu. Then paste the address
              into your email service. No message has been sent.
            </span>
          </div>
        ) : null}
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => void copyEmail()}
            disabled={copyState === "copying"}
          >
            <CopyIcon aria-hidden="true" data-icon="inline-start" />
            {copyState === "copying" ? "Copying address…" : "Copy email address"}
          </Button>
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
