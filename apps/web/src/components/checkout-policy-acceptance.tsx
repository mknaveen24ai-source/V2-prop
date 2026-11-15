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
        <a href={policyPath("TERMS")} target="_blank" rel="noopener noreferrer">
          Terms
        </a>
        , the{" "}
        <a href={policyPath("REFUND")} target="_blank" rel="noopener noreferrer">
          Refund Policy
        </a>{" "}
        and the{" "}
        <a href={policyPath("RISK_DISCLOSURE")} target="_blank" rel="noopener noreferrer">
          Risk Disclosure
        </a>
        .
      </label>
    </div>
  );
}
