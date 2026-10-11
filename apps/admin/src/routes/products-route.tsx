import { useCallback, useState, type ComponentProps, type FormEvent } from "react";
import { Button } from "@propfirm/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@propfirm/ui/components/card";
import { Checkbox } from "@propfirm/ui/components/checkbox";
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@propfirm/ui/components/field";
import { Input } from "@propfirm/ui/components/input";
import { Textarea } from "@propfirm/ui/components/textarea";
import { DateValue, Notice, ResourcePanel, Status } from "../components/ui";
import { errorMessage, useResource } from "../hooks/use-resource";
import { formText } from "../lib/form-data";
import {
  productAdministration,
  publishProductRule,
  type ProductModel,
} from "../lib/operations-api";

type ActiveRule = ProductModel["activeRule"];

function RuleInput({
  label,
  name,
  ...props
}: ComponentProps<typeof Input> & { label: string; name: string }) {
  return (
    <Field>
      <FieldLabel htmlFor={name}>{label}</FieldLabel>
      <Input id={name} name={name} {...props} />
    </Field>
  );
}

function RuleCheckbox({ label, name, checked }: { label: string; name: string; checked: boolean }) {
  return (
    <Field orientation="horizontal">
      <Checkbox id={name} name={name} defaultChecked={checked} />
      <FieldLabel htmlFor={name}>{label}</FieldLabel>
    </Field>
  );
}

function rulePatch(rule: ActiveRule, values: FormData): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  const set = (name: string, previous: unknown, next: unknown) => {
    if (previous !== next) patch[name] = next;
  };
  const decimal = (name: string) => formText(values, name).trim();
  const nullableDecimal = (name: string) => decimal(name) || null;
  const nullableInteger = (name: string) =>
    decimal(name) === "" ? null : Number(values.get(name));
  set("dailyLossPercent", rule.dailyLossPercent, decimal("dailyLossPercent"));
  set("overallLossPercent", rule.overallLossPercent, decimal("overallLossPercent"));
  set("consistencyPercent", rule.consistencyPercent, nullableDecimal("consistencyPercent"));
  set("durationDays", rule.durationDays, nullableInteger("durationDays"));
  set(
    "journeyMinimumTradingDays",
    rule.journeyMinimumTradingDays,
    Number(values.get("journeyMinimumTradingDays")),
  );
  set("maximumOpenPositions", rule.maximumOpenPositions, nullableInteger("maximumOpenPositions"));
  set("newsWindowMinutes", rule.newsWindowMinutes, Number(values.get("newsWindowMinutes")));
  set("newsStrikeLimit", rule.newsStrikeLimit, Number(values.get("newsStrikeLimit")));
  for (const name of [
    "eaBotsAllowed",
    "scalpingAllowed",
    "swingAllowed",
    "overnightAllowed",
    "weekendAllowed",
    "copyTradingAllowed",
  ] as const) {
    set(name, rule[name], values.has(name));
  }
  const phases = rule.phases.flatMap((phase) => {
    const suffix = String(phase.phaseNumber);
    const next: Record<string, unknown> = { phaseNumber: phase.phaseNumber };
    const phaseSet = (name: string, previous: unknown, value: unknown) => {
      if (previous !== value) next[name] = value;
    };
    phaseSet("profitTargetPercent", phase.profitTargetPercent, decimal(`target-${suffix}`));
    phaseSet("minimumTradingDays", phase.minimumTradingDays, Number(values.get(`days-${suffix}`)));
    phaseSet(
      "requiredProfitableDays",
      phase.requiredProfitableDays,
      Number(values.get(`profitable-${suffix}`)),
    );
    phaseSet("requiredGreenDays", phase.requiredGreenDays, Number(values.get(`green-${suffix}`)));
    phaseSet(
      "qualifyingDayPercent",
      phase.qualifyingDayPercent,
      nullableDecimal(`qualifying-day-${suffix}`),
    );
    phaseSet(
      "requiredProfitableWeeks",
      phase.requiredProfitableWeeks,
      Number(values.get(`weeks-${suffix}`)),
    );
    phaseSet(
      "qualifyingWeekPercent",
      phase.qualifyingWeekPercent,
      nullableDecimal(`qualifying-week-${suffix}`),
    );
    return Object.keys(next).length > 1 ? [next] : [];
  });
  if (phases.length > 0) patch["phases"] = phases;
  return patch;
}

export function ProductsRoute() {
  const resource = useResource(useCallback(productAdministration, []));
  const [modelId, setModelId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const selected =
    resource.data?.models.find((model) => model.id === modelId) ??
    resource.data?.models.find((model) => model.status === "ACTIVE") ??
    resource.data?.models[0];

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      selected === undefined ||
      pending ||
      selected.code === "PIPZORA_ONE_STEP" ||
      selected.status !== "ACTIVE"
    )
      return;
    const values = new FormData(event.currentTarget);
    const reason = formText(values, "reason").trim();
    if (reason.length < 3) {
      setNotice("Enter a reason of at least three characters.");
      return;
    }
    const patch = rulePatch(selected.activeRule, values);
    if (Object.keys(patch).length === 0) {
      setNotice("No rule values changed. Edit a field before publishing a new version.");
      return;
    }
    setPending(true);
    setNotice(null);
    try {
      await publishProductRule(selected.id, selected.activeRule.ruleVersion, reason, patch);
      setNotice("Rule publication confirmed. Refreshing active authority and audit history.");
    } catch (error) {
      setNotice(
        `Publication not confirmed: ${errorMessage(error)} Refresh before retrying to avoid a stale version.`,
      );
    } finally {
      resource.reload();
      setPending(false);
    }
  }

  return (
    <>
      <div>
        <p className="text-sm font-medium text-foreground-secondary">Product authority</p>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight sm:text-3xl">Challenge models</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          One-step products and prices, with historical model rules and immutable change evidence.
        </p>
      </div>
      {notice && <Notice title="Rule publication">{notice}</Notice>}
      <ResourcePanel loading={resource.loading} error={resource.error} onRetry={resource.reload}>
        {resource.data && (
          <div className="grid gap-5 xl:grid-cols-[18rem_minmax(0,1fr)]">
            <Card className="h-fit">
              <CardHeader>
                <CardTitle>Models</CardTitle>
                <CardDescription>{resource.data.models.length} configured</CardDescription>
              </CardHeader>
              <CardContent className="max-h-[44rem] space-y-1 overflow-y-auto">
                {resource.data.models.map((model) => (
                  <Button
                    key={model.id}
                    type="button"
                    variant={selected?.id === model.id ? "secondary" : "ghost"}
                    className="h-auto w-full justify-between py-3 text-left"
                    onClick={() => {
                      setModelId(model.id);
                      setNotice(null);
                    }}
                  >
                    <span className="min-w-0 truncate">
                      {String(model.number).padStart(2, "0")} · {model.name}
                    </span>
                    <span className="ml-2 text-xs text-muted-foreground">
                      v{model.activeRule.ruleVersion}
                    </span>
                  </Button>
                ))}
              </CardContent>
            </Card>
            {selected && (
              <div className="space-y-5">
                <Card className="border-border-strong">
                  <CardHeader>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <CardTitle asChild>
                          <h2>{selected.name}</h2>
                        </CardTitle>
                        <CardDescription className="admin-break">
                          {selected.code} · {selected.challengeType.replaceAll("_", " ")} · active
                          since <DateValue value={selected.activeRule.effectiveAt} />
                        </CardDescription>
                      </div>
                      <Status value={selected.status} />
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-5">
                    <div className="grid gap-3 sm:grid-cols-2">
                      {selected.products.map((product) => (
                        <div
                          key={product.id}
                          className="rounded-md border border-border bg-background-secondary p-4"
                        >
                          <div className="flex justify-between gap-3">
                            <strong className="text-lg">${product.accountSize}</strong>
                            <Status value={product.status} />
                          </div>
                          <p className="mt-2 font-mono text-sm">
                            ${product.basePrice}{" "}
                            {product.status === "ACTIVE" ? "purchase price" : "historical price"}
                          </p>
                          <p className="admin-break mt-2 font-mono text-xs text-muted-foreground">
                            {product.id}
                          </p>
                        </div>
                      ))}
                    </div>
                    <form
                      key={`${selected.id}:${selected.activeRule.ruleVersion}`}
                      onSubmit={(event) => void publish(event)}
                      className="space-y-5"
                    >
                      <fieldset
                        disabled={
                          selected.code === "PIPZORA_ONE_STEP" || selected.status !== "ACTIVE"
                        }
                        className="space-y-5"
                      >
                        <FieldGroup className="grid gap-4 sm:grid-cols-2">
                          <RuleInput
                            name="dailyLossPercent"
                            label="Daily loss %"
                            defaultValue={selected.activeRule.dailyLossPercent}
                            required
                            inputMode="decimal"
                          />
                          <RuleInput
                            name="overallLossPercent"
                            label="Overall loss %"
                            defaultValue={selected.activeRule.overallLossPercent}
                            required
                            inputMode="decimal"
                          />
                          <RuleInput
                            name="consistencyPercent"
                            label="Consistency % (blank if none)"
                            defaultValue={selected.activeRule.consistencyPercent ?? ""}
                            inputMode="decimal"
                          />
                          <RuleInput
                            name="durationDays"
                            label="Duration days (blank if unlimited)"
                            type="number"
                            min="1"
                            defaultValue={selected.activeRule.durationDays ?? ""}
                          />
                          <RuleInput
                            name="journeyMinimumTradingDays"
                            label="Journey minimum trading days"
                            type="number"
                            min="0"
                            defaultValue={selected.activeRule.journeyMinimumTradingDays}
                            required
                          />
                          <RuleInput
                            name="maximumOpenPositions"
                            label="Maximum open positions (blank if unlimited)"
                            type="number"
                            min="1"
                            defaultValue={selected.activeRule.maximumOpenPositions ?? ""}
                          />
                        </FieldGroup>
                        <FieldSet>
                          <FieldLegend>
                            {selected.code === "PIPZORA_ONE_STEP"
                              ? "Evaluation qualification"
                              : "Historical phase qualification"}
                          </FieldLegend>
                          <div className="grid gap-3 lg:grid-cols-3">
                            {selected.activeRule.phases.map((phase) => (
                              <FieldSet
                                key={phase.phaseNumber}
                                className="rounded-md border border-border p-4"
                              >
                                <FieldLegend variant="label">
                                  {selected.code === "PIPZORA_ONE_STEP"
                                    ? "Evaluation"
                                    : `Historical phase ${phase.phaseNumber}`}
                                </FieldLegend>
                                <FieldGroup className="gap-3">
                                  <RuleInput
                                    name={`target-${phase.phaseNumber}`}
                                    label="Profit target %"
                                    defaultValue={phase.profitTargetPercent}
                                    required
                                    inputMode="decimal"
                                  />
                                  <RuleInput
                                    name={`days-${phase.phaseNumber}`}
                                    label="Minimum trading days"
                                    type="number"
                                    min="0"
                                    defaultValue={phase.minimumTradingDays}
                                    required
                                  />
                                  <RuleInput
                                    name={`profitable-${phase.phaseNumber}`}
                                    label="Profitable days"
                                    type="number"
                                    min="0"
                                    defaultValue={phase.requiredProfitableDays}
                                    required
                                  />
                                  <RuleInput
                                    name={`green-${phase.phaseNumber}`}
                                    label="Green days"
                                    type="number"
                                    min="0"
                                    defaultValue={phase.requiredGreenDays}
                                    required
                                  />
                                  <RuleInput
                                    name={`qualifying-day-${phase.phaseNumber}`}
                                    label="Qualifying day % (blank if none)"
                                    defaultValue={phase.qualifyingDayPercent ?? ""}
                                    inputMode="decimal"
                                  />
                                  <RuleInput
                                    name={`weeks-${phase.phaseNumber}`}
                                    label="Profitable weeks"
                                    type="number"
                                    min="0"
                                    defaultValue={phase.requiredProfitableWeeks}
                                    required
                                  />
                                  <RuleInput
                                    name={`qualifying-week-${phase.phaseNumber}`}
                                    label="Qualifying week % (blank if none)"
                                    defaultValue={phase.qualifyingWeekPercent ?? ""}
                                    inputMode="decimal"
                                  />
                                </FieldGroup>
                              </FieldSet>
                            ))}
                          </div>
                        </FieldSet>
                        <details className="rounded-md border border-border p-4">
                          <summary className="cursor-pointer font-semibold">
                            Trading permissions and news guard
                          </summary>
                          <FieldGroup className="mt-4 grid gap-4 sm:grid-cols-2">
                            <RuleInput
                              name="newsWindowMinutes"
                              label="News window minutes"
                              type="number"
                              min="1"
                              max="60"
                              defaultValue={selected.activeRule.newsWindowMinutes}
                              required
                            />
                            <RuleInput
                              name="newsStrikeLimit"
                              label="News strike limit"
                              type="number"
                              min="1"
                              max="10"
                              defaultValue={selected.activeRule.newsStrikeLimit}
                              required
                            />
                          </FieldGroup>
                          <FieldSet className="mt-4">
                            <FieldLegend variant="label">Allowed activity</FieldLegend>
                            <FieldGroup className="grid gap-4 sm:grid-cols-2">
                              <RuleCheckbox
                                name="eaBotsAllowed"
                                label="EA and bots"
                                checked={selected.activeRule.eaBotsAllowed}
                              />
                              <RuleCheckbox
                                name="scalpingAllowed"
                                label="Scalping"
                                checked={selected.activeRule.scalpingAllowed}
                              />
                              <RuleCheckbox
                                name="swingAllowed"
                                label="Swing trading"
                                checked={selected.activeRule.swingAllowed}
                              />
                              <RuleCheckbox
                                name="overnightAllowed"
                                label="Overnight positions"
                                checked={selected.activeRule.overnightAllowed}
                              />
                              <RuleCheckbox
                                name="weekendAllowed"
                                label="Weekend positions"
                                checked={selected.activeRule.weekendAllowed}
                              />
                              <RuleCheckbox
                                name="copyTradingAllowed"
                                label="Copy trading"
                                checked={selected.activeRule.copyTradingAllowed}
                              />
                            </FieldGroup>
                          </FieldSet>
                        </details>
                        <Field>
                          <FieldLabel htmlFor="rule-reason">Mutation reason</FieldLabel>
                          <Textarea
                            id="rule-reason"
                            name="reason"
                            minLength={3}
                            maxLength={1000}
                            required
                            placeholder="Explain the authorized configuration change"
                          />
                        </Field>
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <p className="max-w-xl text-xs text-muted-foreground">
                            One-step business rules are fixed: 12% target, 2% daily DD at 00:00 UTC,
                            4% trailing DD with no lock, and 35% consistency. Retired multi-phase
                            contracts retain their original model rules.
                          </p>
                          <Button
                            type="submit"
                            disabled={
                              pending ||
                              selected.code === "PIPZORA_ONE_STEP" ||
                              selected.status !== "ACTIVE"
                            }
                          >
                            {pending
                              ? "Publishing…"
                              : `Publish version ${selected.activeRule.ruleVersion + 1}`}
                          </Button>
                        </div>
                      </fieldset>
                    </form>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <CardTitle>Rule audit history</CardTitle>
                    <CardDescription>
                      Latest 500 changes across all challenge models.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-2">
                    {resource.data.auditHistory
                      .filter((audit) => audit.targetEntity === `challenge_model:${selected.code}`)
                      .map((audit) => (
                        <div
                          key={audit.id}
                          className="grid gap-2 rounded-md border border-border p-3 text-sm sm:grid-cols-[1fr_auto]"
                        >
                          <div>
                            <strong>{audit.attributeName}</strong>
                            <p className="text-muted-foreground">{audit.reason}</p>
                          </div>
                          <div className="text-xs text-muted-foreground">
                            v{audit.ruleVersion} · <DateValue value={audit.effectiveAt} />
                          </div>
                        </div>
                      ))}
                    {resource.data.auditHistory.every(
                      (audit) => audit.targetEntity !== `challenge_model:${selected.code}`,
                    ) && (
                      <p className="text-sm text-muted-foreground">
                        No published mutations in the recent audit window.
                      </p>
                    )}
                  </CardContent>
                </Card>
              </div>
            )}
          </div>
        )}
      </ResourcePanel>
    </>
  );
}
