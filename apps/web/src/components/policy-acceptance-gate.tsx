import * as React from "react";
import { useLocation } from "react-router-dom";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@propfirm/ui/components/alert-dialog";
import { Button } from "@propfirm/ui/components/button";
import { Checkbox } from "@propfirm/ui/components/checkbox";
import { ApiClientError, POLICY_ACCEPTANCE_REQUIRED_EVENT } from "../lib/api-client";
import {
  acceptPolicies,
  getTraderPolicyStatus,
  policyPath,
  type PolicyAcceptanceStatus,
} from "../lib/policy-api";

function isTraderArea(pathname: string): boolean {
  return pathname === "/app" || pathname.startsWith("/app/");
}

/**
 * L-03 (D-09): when a new Terms, Privacy Notice or Risk Disclosure version is in effect, the API
 * refuses trader requests until it is accepted. This dialog blocks the trader area, shows exactly
 * the outstanding versions and records the acceptance; the server stays the enforcement point.
 */
export function PolicyAcceptanceGate() {
  const { pathname } = useLocation();
  const traderArea = isTraderArea(pathname);
  const [checkVersion, requestCheck] = React.useReducer((value: number) => value + 1, 0);
  const [outstanding, setOutstanding] = React.useState<readonly PolicyAcceptanceStatus[]>([]);
  const [agreed, setAgreed] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // A page request was already refused, so the page reloads once acceptance is recorded.
  const refusedRequest = React.useRef(false);

  React.useEffect(() => {
    const onRequired = () => {
      refusedRequest.current = true;
      requestCheck();
    };
    window.addEventListener(POLICY_ACCEPTANCE_REQUIRED_EVENT, onRequired);
    return () => window.removeEventListener(POLICY_ACCEPTANCE_REQUIRED_EVENT, onRequired);
  }, []);

  React.useEffect(() => {
    if (!traderArea) return;
    const controller = new AbortController();
    void getTraderPolicyStatus(controller.signal)
      .then((status) => {
        setOutstanding(status.blocked ? status.outstanding : []);
        setAgreed(false);
      })
      .catch(() => {
        // Signed-out visitors and outages are handled by the page; the API keeps enforcing.
      });
    return () => controller.abort();
  }, [traderArea, checkVersion]);

  async function accept() {
    setPending(true);
    setError(null);
    try {
      const status = await acceptPolicies(outstanding.map((document) => document.id));
      if (status.blocked) {
        setOutstanding(status.outstanding);
        setAgreed(false);
        setError("A newer version was published. Review it and accept again.");
        return;
      }
      setOutstanding([]);
      if (refusedRequest.current) window.location.reload();
    } catch (cause) {
      if (cause instanceof ApiClientError && cause.code === "POLICY_DOCUMENT_NOT_CURRENT") {
        setError("A newer version was published. Review it and accept again.");
        requestCheck();
      } else {
        setError(
          cause instanceof ApiClientError
            ? cause.message
            : "Your acceptance could not be recorded. Try again.",
        );
      }
    } finally {
      setPending(false);
    }
  }

  if (!traderArea || outstanding.length === 0) return null;
  return (
    <AlertDialog open>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Review updated documents</AlertDialogTitle>
          <AlertDialogDescription>
            We published new versions of the documents below. Read them and accept to continue using
            your account.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="flex flex-col gap-1">
          {outstanding.map((document) => (
            <li key={document.id}>
              <a
                href={`${policyPath(document.documentType)}?version=${encodeURIComponent(document.version)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="underline"
              >
                {document.title}
              </a>{" "}
              · version {document.version}
            </li>
          ))}
        </ul>
        <div className="flex items-start gap-2">
          <Checkbox
            id="accept-updated-policies"
            checked={agreed}
            disabled={pending}
            onCheckedChange={(checked) => setAgreed(checked === true)}
          />
          <label htmlFor="accept-updated-policies">I have read and accept these versions.</label>
        </div>
        {error && <p role="alert">{error}</p>}
        <AlertDialogFooter>
          <Button disabled={!agreed || pending} onClick={() => void accept()}>
            {pending ? "Recording acceptance…" : "Accept and continue"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
