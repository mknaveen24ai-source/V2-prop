import { ArrowRight } from "lucide-react";
import { useId, useState } from "react";
import type { ReactNode } from "react";
import { formatWeeklyFee, resolveSelection } from "./format.js";

/** Bad fee strings already reported, so a malformed fee logs once instead of on every render. */
const reportedBadFees = new Set<string>();

/**
 * Formats a fee for display; a malformed value renders as an em dash instead of crashing and is
 * logged once per distinct bad value.
 */
function safeFee(fee: string): string {
  try {
    return formatWeeklyFee(fee);
  } catch (error) {
    if (!reportedBadFees.has(fee)) {
      reportedBadFees.add(fee);
      console.error("AccountSizeSelector: invalid weekly fee", error);
    }
    return "—";
  }
}

function resolveFirstAvailable(
  plans: readonly SelectorPlan[],
  tiers: Readonly<Record<string, readonly SelectorTier[]>>,
): AccountSizeSelection | null {
  for (const candidate of plans) {
    const resolved = resolveSelection(tiers, candidate.id, undefined);
    if (resolved) {
      return resolved;
    }
  }
  return null;
}

export interface SelectorPlan {
  readonly id: string;
  readonly name: string;
  /** Display text, for example "One phase". */
  readonly phases: string;
  /** Display text, for example "12%" or "6% + 6%". */
  readonly target: string;
}

export interface SelectorTier {
  /** Exact account size identifier, for example "10000". Passed back unchanged to the CTA. */
  readonly accountSize: string;
  /** Display label, for example "$10,000". */
  readonly displaySize: string;
  /** Exact decimal string, for example "14.99000000". Never converted through Number. */
  readonly weeklyFee: string;
}

export interface SelectorRule {
  readonly label: string;
  readonly value: string;
}

export interface AccountSizeSelection {
  readonly planId: string;
  readonly accountSize: string;
}

export interface SelectorCtaRenderProps {
  readonly className: string;
  readonly children: ReactNode;
  readonly selection: AccountSizeSelection;
}

export interface AccountSizeSelectorProps {
  readonly plans: readonly SelectorPlan[];
  /** Tiers keyed by plan id. */
  readonly tiers: Readonly<Record<string, readonly SelectorTier[]>>;
  /** Rules shown on the selected card and summary (profit target comes from the plan). */
  readonly rules: readonly SelectorRule[];
  /** Renders the CTA; receives the current selection so the app can build its link. */
  readonly renderCta: (props: SelectorCtaRenderProps) => ReactNode;
  readonly ctaLabel?: string;
  readonly defaultPlanId?: string;
  readonly defaultAccountSize?: string;
  readonly onSelectionChange?: (selection: AccountSizeSelection) => void;
  readonly eyebrow?: string;
  readonly heading?: ReactNode;
  readonly description?: ReactNode;
  /** Risk / simulation disclosure shown under the summary. */
  readonly disclosure?: ReactNode;
  readonly weeklyLabel?: string;
  /**
   * Shown (inside the section, under the heading) while no plan has any tiers yet, for example a
   * skeleton while the catalog loads. When omitted the component renders nothing until tiers
   * arrive. Tiers and plans may change between renders; the effective selection follows them.
   */
  readonly empty?: ReactNode;
  readonly className?: string;
}

/**
 * Plan toggle + account-size cards + summary panel.
 *
 * Both controls are native radio groups (fieldset/legend, one `name` each), so arrow-key
 * navigation, checked state and focus order come from the platform; the inputs are visually
 * transparent but cover their card, and `:checked` / `:focus-visible` drive the styling.
 * All data arrives through props; fees are formatted from exact decimal strings.
 */
export function AccountSizeSelector({
  className,
  ctaLabel = "Buy an Account",
  defaultAccountSize,
  defaultPlanId,
  description,
  disclosure,
  empty,
  eyebrow,
  heading,
  onSelectionChange,
  plans,
  renderCta,
  rules,
  tiers,
  weeklyLabel = "per week",
}: AccountSizeSelectorProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  // State holds only what the user explicitly chose. The effective selection is derived during
  // render, so tiers arriving later (or a selected size disappearing) are reflected without an
  // effect and without a stale seed.
  const [choice, setChoice] = useState<AccountSizeSelection | null>(null);
  const defaultPlan = plans.find((candidate) => candidate.id === defaultPlanId) ?? plans[0];
  const choicePlanId = plans.find((candidate) => candidate.id === choice?.planId)?.id;
  const preferredPlanId = choicePlanId ?? defaultPlan?.id ?? "";
  const preferredAccountSize = choicePlanId ? choice?.accountSize : defaultAccountSize;
  // When the preferred plan has no tiers (yet), fall back to the first plan that does, so the
  // selector never shows tiers with nothing selected and no CTA.
  const selection =
    resolveSelection(tiers, preferredPlanId, preferredAccountSize) ??
    resolveFirstAvailable(plans, tiers);

  const plan = plans.find((candidate) => candidate.id === selection?.planId);
  const planTiers = plan ? (tiers[plan.id] ?? []) : [];
  const tier = planTiers.find((candidate) => candidate.accountSize === selection?.accountSize);
  const hasTiers = plans.some((candidate) => (tiers[candidate.id]?.length ?? 0) > 0);

  function commit(next: AccountSizeSelection | null) {
    if (!next) {
      return;
    }
    setChoice(next);
    onSelectionChange?.(next);
  }

  function choosePlan(planId: string) {
    commit(resolveSelection(tiers, planId, selection?.accountSize));
  }

  function chooseSize(accountSize: string) {
    if (plan) {
      commit({ planId: plan.id, accountSize });
    }
  }

  const headingId = `pv-sel-heading-${uid}`;
  const rulesToShow: readonly SelectorRule[] = plan
    ? [{ label: "Profit target", value: plan.target }, ...rules]
    : rules;

  if (!hasTiers && !empty) {
    return null;
  }

  return (
    <section
      aria-labelledby={heading ? headingId : undefined}
      className={className ? `pv-selector ${className}` : "pv-selector"}
    >
      <div className="pv-selector__inner">
        <div className="pv-selector__head">
          {eyebrow ? <p className="pv-selector__eyebrow">{eyebrow}</p> : null}
          {heading ? (
            <h2 className="pv-selector__heading" id={headingId}>
              {heading}
            </h2>
          ) : null}
          {description ? <div className="pv-selector__description">{description}</div> : null}
        </div>

        {hasTiers ? (
          <>
            <fieldset className="pv-toggle">
              <legend className="pv-visually-hidden">Evaluation plan</legend>
              {plans.map((candidate) => (
                <label className="pv-toggle__option" key={candidate.id}>
                  <input
                    checked={candidate.id === selection?.planId}
                    className="pv-toggle__input"
                    name={`pv-plan-${uid}`}
                    onChange={() => {
                      choosePlan(candidate.id);
                    }}
                    type="radio"
                    value={candidate.id}
                  />
                  <span className="pv-toggle__body">
                    <span className="pv-toggle__name">{candidate.name}</span>
                    <span className="pv-toggle__meta">{candidate.phases}</span>
                  </span>
                </label>
              ))}
            </fieldset>

            <fieldset className="pv-sizes">
              <legend className="pv-visually-hidden">
                {plan ? `${plan.name} account size` : "Account size"}
              </legend>
              {planTiers.map((candidate) => {
                const checked = candidate.accountSize === selection?.accountSize;
                const cardId = `pv-size-${uid}-${candidate.accountSize.replace(/[^a-zA-Z0-9_-]/g, "")}`;
                return (
                  <label className="pv-size" key={candidate.accountSize}>
                    <input
                      aria-describedby={`${cardId}-rules`}
                      aria-labelledby={`${cardId}-amount ${cardId}-fee`}
                      checked={checked}
                      className="pv-size__input"
                      name={`pv-size-${uid}`}
                      onChange={() => {
                        chooseSize(candidate.accountSize);
                      }}
                      type="radio"
                      value={candidate.accountSize}
                    />
                    <span className="pv-size__body">
                      <span className="pv-size__dot" aria-hidden="true" />
                      <span className="pv-size__amount" id={`${cardId}-amount`}>
                        {candidate.displaySize}
                      </span>
                      <span className="pv-size__fee" id={`${cardId}-fee`}>
                        <strong>{safeFee(candidate.weeklyFee)}</strong> {weeklyLabel}
                      </span>
                      <dl className="pv-size__rules" id={`${cardId}-rules`}>
                        {rulesToShow.map((rule) => (
                          <div key={rule.label}>
                            <dt>{rule.label}</dt>
                            <dd>{rule.value}</dd>
                          </div>
                        ))}
                      </dl>
                    </span>
                  </label>
                );
              })}
            </fieldset>

            {plan && tier && selection ? (
              <div className="pv-summary">
                <p
                  aria-atomic="true"
                  aria-live="polite"
                  className="pv-visually-hidden"
                  role="status"
                >
                  {`${plan.name}, ${tier.displaySize} account, ${safeFee(tier.weeklyFee)} ${weeklyLabel}`}
                </p>
                <div aria-hidden="true" className="pv-summary__details">
                  <p className="pv-summary__plan">
                    {plan.name} <span>· {plan.phases}</span>
                  </p>
                  <p className="pv-summary__size">{tier.displaySize} account</p>
                  <p className="pv-summary__fee">
                    <strong>{safeFee(tier.weeklyFee)}</strong> {weeklyLabel}
                  </p>
                </div>
                {renderCta({
                  className: "pv-cta pv-cta--primary",
                  selection,
                  children: (
                    <>
                      <span className="pv-cta__label">{ctaLabel}</span>
                      <span aria-hidden="true" className="pv-cta__chip">
                        <ArrowRight className="pv-cta__arrow" strokeWidth={2} />
                      </span>
                    </>
                  ),
                })}
              </div>
            ) : null}
          </>
        ) : (
          empty
        )}

        {disclosure ? <div className="pv-selector__disclosure">{disclosure}</div> : null}
      </div>
    </section>
  );
}
