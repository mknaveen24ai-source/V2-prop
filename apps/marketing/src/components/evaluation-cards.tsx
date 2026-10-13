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

export function EvaluationRules() {
  return (
    <dl className="rule-grid" aria-label="Current one-step evaluation rules">
      {evaluationCatalog.rules.map((rule) => (
        <div key={rule.label}>
          <dt>{rule.label}</dt>
          <dd>{rule.value}</dd>
          <p>{rule.description}</p>
        </div>
      ))}
    </dl>
  );
}

export function EvaluationCards() {
  return (
    <div className="evaluation-grid" aria-label="Five weekly pre-launch evaluation tiers">
      {evaluationCatalog.tiers.map((tier) => (
        <Card
          key={tier.accountSize}
          className="evaluation-card"
          aria-label={`${tier.displaySize} simulated evaluation`}
        >
          <CardHeader>
            <Badge variant="outline">Pre-launch</Badge>
            <CardTitle asChild>
              <h3>{tier.displaySize}</h3>
            </CardTitle>
            <CardDescription>Virtual account balance · One step</CardDescription>
          </CardHeader>
          <CardContent>
            <p>${BigInt(tier.weeklyFee.split(".")[0]!).toString()} per week</p>
            <dl className="tier-rules">
              {evaluationCatalog.rules.map((rule) => (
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
                aria-label={`Request early access information for the ${tier.displaySize} evaluation`}
              >
                Request Early Access
              </a>
            </Button>
          </CardFooter>
        </Card>
      ))}
    </div>
  );
}
