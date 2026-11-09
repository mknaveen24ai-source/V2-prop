import { Badge } from "@propfirm/ui/components/badge";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { evaluationCatalog } from "../data/evaluation-catalog";
import { EARLY_ACCESS_URL } from "../data/site";

/** Formats an exact `NNN.NNNNNNNN` fee string as dollars with two decimals, without number conversion. */
function formatWeeklyFee(fee: string) {
  const [whole, fraction = ""] = fee.split(".");
  return `$${BigInt(whole!).toString()}.${fraction.slice(0, 2).padEnd(2, "0")}`;
}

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

export function EvaluationCards() {
  return (
    <div className="evaluation-groups">
      {evaluationCatalog.plans.map((plan) => (
        <section key={plan.id} aria-labelledby={`plan-${plan.id}`} className="evaluation-group">
          <h3 id={`plan-${plan.id}`} className="evaluation-group-title">
            {plan.name}
          </h3>
          <p className="evaluation-group-summary">{plan.summary}</p>
          <div
            className="evaluation-grid"
            aria-label={`Five weekly pre-launch ${plan.name} evaluation tiers`}
          >
            {evaluationCatalog.tiers[plan.id].map((tier) => (
              <Card
                key={`${plan.id}-${tier.accountSize}`}
                className="evaluation-card"
                aria-label={`${plan.name} ${tier.displaySize} simulated evaluation`}
              >
                <CardHeader>
                  <Badge variant="outline">Pre-launch</Badge>
                  <CardTitle asChild>
                    <h4>{tier.displaySize}</h4>
                  </CardTitle>
                  <CardDescription>
                    Virtual account balance · {plan.name} · {plan.phases}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <p>{formatWeeklyFee(tier.weeklyFee)} per week</p>
                  <dl className="tier-rules">
                    <div>
                      <dt>Profit target</dt>
                      <dd>{plan.target}</dd>
                    </div>
                    {evaluationCatalog.rules
                      .filter((rule) => rule.card)
                      .map((rule) => (
                        <div key={rule.label}>
                          <dt>{rule.label}</dt>
                          <dd>{rule.value}</dd>
                        </div>
                      ))}
                  </dl>
                </CardContent>
                <CardFooter>
                  <Button asChild variant="outline" className="w-full">
                    <a
                      href={EARLY_ACCESS_URL}
                      aria-label={`Request early access information for the ${plan.name} ${tier.displaySize} evaluation`}
                    >
                      Request Early Access
                    </a>
                  </Button>
                </CardFooter>
              </Card>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
