import { useState, type FormEvent, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@propfirm/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@propfirm/ui/components/card";
import { Input } from "@propfirm/ui/components/input";
import { Textarea } from "@propfirm/ui/components/textarea";
import { Notice } from "./ui";
import { errorMessage } from "../hooks/use-resource";
import { createCompetition, type AdminCompetitionDetail } from "../lib/competition-api";

type StartMode = "FIXED_SCHEDULE" | "PARTICIPANT_THRESHOLD";
type RankingMethod = "PROFIT_PERCENT" | "NET_PNL";
type LiveBasis = "EQUITY" | "SETTLED_BALANCE";
type RewardType = "CASH" | "FREE_CHALLENGE" | "CERTIFICATE" | "BADGE";

interface RewardDraft {
  readonly key: string;
  readonly placementFrom: string;
  readonly placementTo: string;
  readonly rewardType: RewardType;
  readonly value: string;
}

interface BuilderState {
  readonly slug: string;
  readonly title: string;
  readonly description: string;
  readonly startMode: StartMode;
  readonly registrationOpensAt: string;
  readonly registrationClosesAt: string;
  readonly scheduledStartAt: string;
  readonly participantThreshold: string;
  readonly durationHours: string;
  readonly maxRealParticipants: string;
  readonly excludedCountries: string;
  readonly minimumAccountAgeDays: string;
  readonly requireKycAtEntry: boolean;
  readonly startingBalance: string;
  readonly forexLeverage: string;
  readonly metalLeverage: string;
  readonly indexLeverage: string;
  readonly allowedSymbols: string;
  readonly maxOpenPositions: string;
  readonly maxLotSize: string;
  readonly hedgingAllowed: boolean;
  readonly rankingMethod: RankingMethod;
  readonly liveBasis: LiveBasis;
  readonly maxDailyLossPercent: string;
  readonly maxDrawdownPercent: string;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function value(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

function localDateTime(value: string | null | undefined): string {
  if (!value) return "";
  const parsed = new Date(value);
  if (Number.isNaN(parsed.valueOf())) return "";
  const local = new Date(parsed.valueOf() - parsed.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

function initialBuilder(source?: AdminCompetitionDetail): BuilderState {
  const rules = record(source?.rules.snapshot);
  const leverage = record(rules["leverageByAssetClass"]);
  const ranking = record(rules["ranking"]);
  const risk = record(rules["risk"]);
  const eligibility = record(source?.eligibility);
  return {
    slug: source ? `${source.slug}-copy` : "",
    title: source ? `${source.title} copy` : "",
    description: source?.description ?? "",
    startMode:
      source?.startMode === "PARTICIPANT_THRESHOLD" ? "PARTICIPANT_THRESHOLD" : "FIXED_SCHEDULE",
    registrationOpensAt: localDateTime(source?.registrationOpensAt),
    registrationClosesAt: localDateTime(source?.registrationClosesAt),
    scheduledStartAt: localDateTime(source?.scheduledStartAt),
    participantThreshold: value(source?.participantThreshold),
    durationHours: source ? String(source.durationSeconds / 3600) : "",
    maxRealParticipants: value(source?.capacity.maximum),
    excludedCountries: Array.isArray(eligibility["excludedCountries"])
      ? eligibility["excludedCountries"].join(", ")
      : "",
    minimumAccountAgeDays: value(eligibility["minimumAccountAgeDays"]),
    requireKycAtEntry: eligibility["requireKycAtEntry"] === true,
    startingBalance: value(rules["startingBalance"]),
    forexLeverage: value(leverage["FOREX"]),
    metalLeverage: value(leverage["METAL"]),
    indexLeverage: value(leverage["INDEX"]),
    allowedSymbols: Array.isArray(rules["allowedSymbols"])
      ? rules["allowedSymbols"].join(", ")
      : "",
    maxOpenPositions: value(rules["maxOpenPositions"]),
    maxLotSize: value(rules["maxLotSize"]),
    hedgingAllowed: rules["hedgingAllowed"] === true,
    rankingMethod: ranking["method"] === "NET_PNL" ? "NET_PNL" : "PROFIT_PERCENT",
    liveBasis: ranking["liveBasis"] === "SETTLED_BALANCE" ? "SETTLED_BALANCE" : "EQUITY",
    maxDailyLossPercent: value(risk["maxDailyLossPercent"]),
    maxDrawdownPercent: value(risk["maxDrawdownPercent"]),
  };
}

function initialRewards(source?: AdminCompetitionDetail): RewardDraft[] {
  return (
    source?.rewards.map((reward, index) => {
      const config = reward.config;
      const configured =
        reward.rewardType === "CASH"
          ? config["amount"]
          : reward.rewardType === "FREE_CHALLENGE"
            ? config["challengeProductId"]
            : reward.rewardType === "CERTIFICATE"
              ? config["title"]
              : config["key"];
      return {
        key: `${index}-${crypto.randomUUID()}`,
        placementFrom: String(reward.placementFrom),
        placementTo: String(reward.placementTo),
        rewardType: reward.rewardType as RewardType,
        value: value(configured),
      };
    }) ?? []
  );
}

function isoDate(value: string, label: string): string {
  const parsed = new Date(value);
  if (!value || Number.isNaN(parsed.valueOf())) throw new Error(`Enter a valid ${label}.`);
  return parsed.toISOString();
}

function positiveInteger(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1)
    throw new Error(`${label} must be a positive whole number.`);
  return parsed;
}

function riskPercent(value: string): string | null {
  const trimmed = value.trim();
  if (/\.\d{3,}/.test(trimmed)) throw new Error("Use at most 2 decimal places.");
  return trimmed || null;
}

function rewardConfig(reward: RewardDraft): Record<string, unknown> {
  const configured = reward.value.trim();
  if (!configured)
    throw new Error(
      `Enter the configured value for the ${reward.rewardType.replaceAll("_", " ")} reward.`,
    );
  if (reward.rewardType === "CASH") return { currency: "USD", amount: configured };
  if (reward.rewardType === "FREE_CHALLENGE") return { challengeProductId: configured };
  if (reward.rewardType === "CERTIFICATE") return { title: configured };
  return { key: configured };
}

export function CompetitionCreateForm({
  source,
  onCancel,
}: {
  source?: AdminCompetitionDetail;
  onCancel: () => void;
}) {
  const navigate = useNavigate();
  const [form, setForm] = useState(() => initialBuilder(source));
  const [rewards, setRewards] = useState<RewardDraft[]>(() => initialRewards(source));
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const set = <K extends keyof BuilderState>(key: K, next: BuilderState[K]) =>
    setForm((current) => ({ ...current, [key]: next }));

  function updateReward(key: string, patch: Partial<RewardDraft>) {
    setRewards((current) =>
      current.map((reward) => (reward.key === key ? { ...reward, ...patch } : reward)),
    );
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setFailure(null);
    try {
      const durationHours = Number(form.durationHours);
      if (!Number.isFinite(durationHours) || durationHours < 1 / 60) {
        throw new Error("Duration must be at least one minute.");
      }
      const countries = form.excludedCountries
        .split(",")
        .map((country) => country.trim().toUpperCase())
        .filter(Boolean);
      const symbols = form.allowedSymbols
        .split(",")
        .map((symbol) => symbol.trim().toUpperCase())
        .filter(Boolean);
      if (symbols.length === 0) throw new Error("Select at least one supported launch symbol.");
      const created = await createCompetition({
        slug: form.slug.trim().toLowerCase(),
        title: form.title.trim(),
        description: form.description.trim(),
        startMode: form.startMode,
        registrationOpensAt: isoDate(form.registrationOpensAt, "registration open time"),
        registrationClosesAt: isoDate(form.registrationClosesAt, "registration close time"),
        scheduledStartAt:
          form.startMode === "FIXED_SCHEDULE"
            ? isoDate(form.scheduledStartAt, "scheduled start time")
            : null,
        participantThreshold:
          form.startMode === "PARTICIPANT_THRESHOLD"
            ? positiveInteger(form.participantThreshold, "Participant threshold")
            : null,
        durationSeconds: Math.round(durationHours * 3600),
        maxRealParticipants:
          form.maxRealParticipants.trim() === ""
            ? null
            : positiveInteger(form.maxRealParticipants, "Real participant capacity"),
        eligibility: {
          excludedCountries: countries,
          minimumAccountAgeDays: Number(form.minimumAccountAgeDays || "0"),
          requireKycAtEntry: form.requireKycAtEntry,
        },
        ruleSnapshot: {
          schema: "PROP_VENTURAS_COMPETITION_RULES",
          version: 1,
          startingBalance: form.startingBalance.trim(),
          currency: "USD",
          leverageByAssetClass: {
            FOREX: form.forexLeverage.trim(),
            METAL: form.metalLeverage.trim(),
            INDEX: form.indexLeverage.trim(),
          },
          allowedSymbols: symbols,
          maxOpenPositions: positiveInteger(form.maxOpenPositions, "Maximum open positions"),
          maxLotSize: form.maxLotSize.trim(),
          hedgingAllowed: form.hedgingAllowed,
          ranking: {
            method: form.rankingMethod,
            version: 1,
            liveBasis: form.liveBasis,
            finalBasis: "SETTLED_BALANCE",
            tieBreakers: [
              "LOWER_MAX_DRAWDOWN",
              "EARLIER_SCORE_REACHED",
              "EARLIER_REGISTRATION",
              "ENTRY_PUBLIC_ID",
            ],
          },
          risk: {
            maxDailyLossPercent: riskPercent(form.maxDailyLossPercent),
            maxDrawdownPercent: riskPercent(form.maxDrawdownPercent),
            dailyReference: "BROKER_DAY_START_BALANCE",
            maximumDrawdownReference: "STARTING_BALANCE",
            consequence: "DISQUALIFY",
          },
          endPolicy: { positionHandling: "FORCE_CLOSE", stalePricePolicy: "HOLD_FINALIZATION" },
        },
        rewards: rewards.map((reward) => ({
          placementFrom: positiveInteger(reward.placementFrom, "Reward start placement"),
          placementTo: positiveInteger(reward.placementTo, "Reward end placement"),
          rewardType: reward.rewardType,
          config: rewardConfig(reward),
        })),
      });
      void navigate(`/competitions/${created.id}`);
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-foreground-secondary">Competition builder</p>
          <h2 className="mt-1 text-xl font-semibold">
            {source ? "Clone as a new draft" : "Create draft"}
          </h2>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            All times are entered in {Intl.DateTimeFormat().resolvedOptions().timeZone} and stored
            as UTC. The account, ranking, risk, and reward configuration is snapshotted at creation.
          </p>
        </div>
        <Button type="button" variant="outline" onClick={onCancel} disabled={pending}>
          Close builder
        </Button>
      </div>
      {failure && (
        <Notice title="Draft could not be created" variant="destructive">
          {failure}
        </Notice>
      )}
      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h3>Basics and schedule</h3>
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            <Field label="Slug">
              <Input
                value={form.slug}
                onChange={(event) => set("slug", event.target.value)}
                pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
                required
              />
            </Field>
            <Field label="Title">
              <Input
                value={form.title}
                onChange={(event) => set("title", event.target.value)}
                minLength={3}
                maxLength={160}
                required
              />
            </Field>
            <Field label="Description" wide>
              <Textarea
                value={form.description}
                onChange={(event) => set("description", event.target.value)}
                minLength={10}
                maxLength={5000}
                required
              />
            </Field>
            <Field label="Start mode">
              <select
                className="admin-select"
                value={form.startMode}
                onChange={(event) => set("startMode", event.target.value as StartMode)}
              >
                <option value="FIXED_SCHEDULE">Fixed schedule</option>
                <option value="PARTICIPANT_THRESHOLD">Participant threshold</option>
              </select>
            </Field>
            <Field label="Duration (hours)">
              <Input
                type="number"
                min="0.0166667"
                step="0.25"
                value={form.durationHours}
                onChange={(event) => set("durationHours", event.target.value)}
                required
              />
            </Field>
            <Field label="Registration opens">
              <Input
                type="datetime-local"
                value={form.registrationOpensAt}
                onChange={(event) => set("registrationOpensAt", event.target.value)}
                required
              />
            </Field>
            <Field label="Registration closes">
              <Input
                type="datetime-local"
                value={form.registrationClosesAt}
                onChange={(event) => set("registrationClosesAt", event.target.value)}
                required
              />
            </Field>
            {form.startMode === "FIXED_SCHEDULE" ? (
              <Field label="Scheduled start">
                <Input
                  type="datetime-local"
                  value={form.scheduledStartAt}
                  onChange={(event) => set("scheduledStartAt", event.target.value)}
                  required
                />
              </Field>
            ) : (
              <Field label="Real participant threshold">
                <Input
                  type="number"
                  min={2}
                  step={1}
                  value={form.participantThreshold}
                  onChange={(event) => set("participantThreshold", event.target.value)}
                  required
                />
              </Field>
            )}
            <Field
              label="Real participant capacity"
              hint="Leave blank for unlimited real participants."
            >
              <Input
                type="number"
                min={1}
                step={1}
                value={form.maxRealParticipants}
                onChange={(event) => set("maxRealParticipants", event.target.value)}
                placeholder="Unlimited"
              />
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h3>Eligibility</h3>
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            <Field
              label="Excluded country codes"
              wide
              hint="Comma-separated ISO two-letter codes. Global restrictions still win."
            >
              <Input
                value={form.excludedCountries}
                onChange={(event) => set("excludedCountries", event.target.value)}
                placeholder="US, CA"
              />
            </Field>
            <Field label="Minimum account age (days)">
              <Input
                type="number"
                min={0}
                max={3650}
                step={1}
                value={form.minimumAccountAgeDays}
                onChange={(event) => set("minimumAccountAgeDays", event.target.value)}
                required
              />
            </Field>
            <label className="flex min-h-11 items-center gap-3 rounded-md border border-border px-3 text-sm font-medium">
              <input
                type="checkbox"
                checked={form.requireKycAtEntry}
                onChange={(event) => set("requireKycAtEntry", event.target.checked)}
              />
              Require approved KYC to enter
            </label>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h3>Trading account rules</h3>
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            <Field label="Starting balance (USD)">
              <Input
                inputMode="decimal"
                value={form.startingBalance}
                onChange={(event) => set("startingBalance", event.target.value)}
                required
              />
            </Field>
            <Field label="Maximum open positions">
              <Input
                type="number"
                min={1}
                max={100}
                step={1}
                value={form.maxOpenPositions}
                onChange={(event) => set("maxOpenPositions", event.target.value)}
                required
              />
            </Field>
            <Field label="Maximum lot size">
              <Input
                inputMode="decimal"
                value={form.maxLotSize}
                onChange={(event) => set("maxLotSize", event.target.value)}
                required
              />
            </Field>
            <label className="flex min-h-11 items-center gap-3 rounded-md border border-border px-3 text-sm font-medium">
              <input
                type="checkbox"
                checked={form.hedgingAllowed}
                onChange={(event) => set("hedgingAllowed", event.target.checked)}
              />
              Hedging allowed
            </label>
            <Field label="Forex leverage">
              <Input
                inputMode="decimal"
                value={form.forexLeverage}
                onChange={(event) => set("forexLeverage", event.target.value)}
                required
              />
            </Field>
            <Field label="Metal leverage">
              <Input
                inputMode="decimal"
                value={form.metalLeverage}
                onChange={(event) => set("metalLeverage", event.target.value)}
                required
              />
            </Field>
            <Field label="Index leverage">
              <Input
                inputMode="decimal"
                value={form.indexLeverage}
                onChange={(event) => set("indexLeverage", event.target.value)}
                required
              />
            </Field>
            <div className="flex items-end">
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  setForm((current) => ({
                    ...current,
                    forexLeverage: "30",
                    metalLeverage: "10",
                    indexLeverage: "10",
                  }))
                }
              >
                Use platform standard
              </Button>
            </div>
            <Field
              label="Allowed launch symbols"
              wide
              hint="Comma-separated canonical Forex, Metal, or Index symbols. Global symbol controls still win."
            >
              <Textarea
                value={form.allowedSymbols}
                onChange={(event) => set("allowedSymbols", event.target.value)}
                placeholder="EURUSD, GBPUSD, XAUUSD, US30"
                required
              />
            </Field>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle asChild>
              <h3>Risk and ranking</h3>
            </CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3 sm:grid-cols-2">
            <Field
              label="Daily loss limit (%)"
              hint="Up to 2 decimal places. Leave blank to disable."
            >
              <Input
                inputMode="decimal"
                value={form.maxDailyLossPercent}
                onChange={(event) => set("maxDailyLossPercent", event.target.value)}
              />
            </Field>
            <Field
              label="Maximum drawdown (%)"
              hint="Up to 2 decimal places. Leave blank to disable."
            >
              <Input
                inputMode="decimal"
                value={form.maxDrawdownPercent}
                onChange={(event) => set("maxDrawdownPercent", event.target.value)}
              />
            </Field>
            <Field label="Ranking method">
              <select
                className="admin-select"
                value={form.rankingMethod}
                onChange={(event) => set("rankingMethod", event.target.value as RankingMethod)}
              >
                <option value="PROFIT_PERCENT">Profit percent</option>
                <option value="NET_PNL">Net P&amp;L</option>
              </select>
            </Field>
            <Field label="Live leaderboard basis">
              <select
                className="admin-select"
                value={form.liveBasis}
                onChange={(event) => set("liveBasis", event.target.value as LiveBasis)}
              >
                <option value="EQUITY">Equity</option>
                <option value="SETTLED_BALANCE">Settled balance</option>
              </select>
            </Field>
            <div className="rounded-md border border-border bg-background-secondary p-3 text-xs text-muted-foreground sm:col-span-2">
              Final scoring always uses settled balance. Ties resolve by lower maximum drawdown,
              earlier score reach, earlier registration, then public entry ID. End processing
              force-closes positions and holds finalization when authoritative prices are stale.
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="flex-row items-center justify-between gap-3">
          <div>
            <CardTitle asChild>
              <h3>Reward definitions</h3>
            </CardTitle>
            <p className="mt-1 text-sm text-muted-foreground">
              Only final-ranked REAL participants can receive these configured rewards.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              setRewards((current) => [
                ...current,
                {
                  key: crypto.randomUUID(),
                  placementFrom: "",
                  placementTo: "",
                  rewardType: "CASH",
                  value: "",
                },
              ])
            }
          >
            Add reward
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          {rewards.length === 0 ? (
            <p className="rounded-md border border-dashed border-border p-4 text-sm text-muted-foreground">
              No rewards configured. The competition can still rank participants without issuing
              prizes.
            </p>
          ) : (
            rewards.map((reward, index) => (
              <div
                key={reward.key}
                className="grid gap-3 rounded-md border border-border p-3 sm:grid-cols-[7rem_7rem_12rem_minmax(12rem,1fr)_auto]"
              >
                <Field label={`From #${index + 1}`}>
                  <Input
                    type="number"
                    min={1}
                    step={1}
                    value={reward.placementFrom}
                    onChange={(event) =>
                      updateReward(reward.key, { placementFrom: event.target.value })
                    }
                    required
                  />
                </Field>
                <Field label="To">
                  <Input
                    type="number"
                    min={1}
                    step={1}
                    value={reward.placementTo}
                    onChange={(event) =>
                      updateReward(reward.key, { placementTo: event.target.value })
                    }
                    required
                  />
                </Field>
                <Field label="Reward">
                  <select
                    className="admin-select"
                    value={reward.rewardType}
                    onChange={(event) =>
                      updateReward(reward.key, {
                        rewardType: event.target.value as RewardType,
                        value: "",
                      })
                    }
                  >
                    <option value="CASH">Cash (USD)</option>
                    <option value="FREE_CHALLENGE">Free challenge</option>
                    <option value="CERTIFICATE">Certificate</option>
                    <option value="BADGE">Badge</option>
                  </select>
                </Field>
                <Field
                  label={
                    reward.rewardType === "CASH"
                      ? "USD amount"
                      : reward.rewardType === "FREE_CHALLENGE"
                        ? "Challenge product UUID"
                        : reward.rewardType === "CERTIFICATE"
                          ? "Certificate title"
                          : "Canonical badge key"
                  }
                >
                  <Input
                    value={reward.value}
                    onChange={(event) => updateReward(reward.key, { value: event.target.value })}
                    required
                  />
                </Field>
                <div className="flex items-end">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() =>
                      setRewards((current) => current.filter((item) => item.key !== reward.key))
                    }
                  >
                    Remove
                  </Button>
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <div className="flex flex-wrap justify-end gap-3">
        <Button type="button" variant="outline" onClick={onCancel} disabled={pending}>
          Cancel
        </Button>
        <Button type="submit" disabled={pending}>
          {pending ? "Creating draft…" : "Create immutable draft version"}
        </Button>
      </div>
    </form>
  );
}

function Field({
  label,
  hint,
  wide = false,
  children,
}: {
  label: string;
  hint?: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <label className={`space-y-1 text-sm font-medium ${wide ? "sm:col-span-2" : ""}`}>
      <span>{label}</span>
      {children}
      {hint && <span className="block text-xs font-normal text-muted-foreground">{hint}</span>}
    </label>
  );
}
