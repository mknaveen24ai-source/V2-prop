import { Checkbox } from "@propfirm/ui/components/checkbox";
import { policyPath } from "../lib/policy-api";

/** Acceptance of the Terms, Refund Policy and Risk Disclosure, same wording as the rolling panel. */
export function CheckoutPolicyAcceptance({
  id,
  checked,
  disabled,
  onCheckedChange,
}: {
  readonly id: string;
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-start gap-2">
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(value) => onCheckedChange(value === true)}
      />
      <label htmlFor={id}>
        I agree to the{" "}
        <a
          className="underline focus-visible:outline-2 focus-visible:outline-offset-2"
          href={policyPath("TERMS")}
          target="_blank"
          rel="noopener noreferrer"
        >
          Terms
        </a>
        , the{" "}
        <a
          className="underline focus-visible:outline-2 focus-visible:outline-offset-2"
          href={policyPath("REFUND")}
          target="_blank"
          rel="noopener noreferrer"
        >
          Refund Policy
        </a>{" "}
        and the{" "}
        <a
          className="underline focus-visible:outline-2 focus-visible:outline-offset-2"
          href={policyPath("RISK_DISCLOSURE")}
          target="_blank"
          rel="noopener noreferrer"
        >
          Risk Disclosure
        </a>
        .
      </label>
    </div>
  );
}
