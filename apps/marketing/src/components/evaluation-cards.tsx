import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { AccountSizeSelector } from "@propfirm/ui/landing";
import { evaluationCatalog } from "../data/evaluation-catalog";
import { TRADER_REGISTER_URL } from "../data/site";

export function EvaluationRules({ summary = false }: { summary?: boolean }) {
  return (
    <dl className="rule-grid" aria-label="Current evaluation rules for both plans">
      {evaluationCatalog.rules
        .filter((rule) => !summary || rule.headline)
        .map((rule) => (
          <div key={rule.label}>
            <dt>{rule.label}</dt>
            <dd className={rule.value.length > 16 ? "rule-text" : undefined}>{rule.value}</dd>
            <p>{rule.description}</p>
          </div>
        ))}
    </dl>
  );
}

/** Simulation and legal context that stays beside every purchase call to action. */
export function PurchaseDisclosure() {
  return (
    <p className="purchase-disclosure">
      Simulated trading with virtual balances. Hypothetical results; no guarantee of trading
      success. Weekly fees are charged per 168-hour week. Read the{" "}
      <Link to="/risk-disclosure">Risk disclosure</Link>, <Link to="/terms">Website terms</Link> and{" "}
      <Link to="/refund">Refund policy</Link> before you buy.
    </p>
  );
}

/**
 * Plan toggle, account-size cards and purchase summary. Plans, sizes, weekly fees and card rules
 * all come from the generated evaluation catalog; fees stay exact decimal strings until the
 * shared formatter renders them. The CTA opens the trader app sign-up route.
 */
export function EvaluationSelector({
  eyebrow,
  heading,
  description,
}: {
  readonly eyebrow?: string;
  readonly heading?: ReactNode;
  readonly description?: ReactNode;
}) {
  return (
    <AccountSizeSelector
      className="marketing-selector"
      plans={evaluationCatalog.plans}
      tiers={evaluationCatalog.tiers}
      rules={evaluationCatalog.rules
        .filter((rule) => rule.card)
        .map((rule) => ({ label: rule.label, value: rule.value }))}
      ctaLabel="Buy an Account"
      {...(eyebrow ? { eyebrow } : {})}
      {...(heading ? { heading } : {})}
      {...(description ? { description } : {})}
      disclosure={<PurchaseDisclosure />}
      renderCta={({ className, children, selection }) => (
        <a
          className={className}
          data-account-size={selection.accountSize}
          data-plan={selection.planId}
          href={TRADER_REGISTER_URL}
        >
          {children}
        </a>
      )}
    />
  );
}
