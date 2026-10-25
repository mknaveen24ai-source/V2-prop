import { decimalFromString } from "../decimal/index.js";

/** Rebrand labels at display boundaries without rewriting stored identities or snapshots. */
export function challengeModelDisplayName(storedName: string): string;
export function challengeModelDisplayName(storedName: null): null;
export function challengeModelDisplayName(storedName: string | null): string | null;
export function challengeModelDisplayName(storedName: string | null): string | null {
  return storedName?.replace(/^pipzora\b/i, "Prop Venturas") ?? null;
}

export const PROP_VENTURAS_ACCOUNT_SIZES = [
  "10000.00000000",
  "25000.00000000",
  "50000.00000000",
  "100000.00000000",
  "200000.00000000",
] as const;
export const PROP_VENTURAS_PRICES = {
  "10000.00000000": "9.00000000",
  "25000.00000000": "19.00000000",
  "50000.00000000": "29.00000000",
  "100000.00000000": "49.00000000",
  "200000.00000000": "99.00000000",
} as const;
export function weeklyProduct(accountSize: string, modelId = "PIPZORA_ONE_STEP") {
  const parsed = decimalFromString(accountSize);
  const size = parsed.toFixed(8);
  if (!parsed.equals(size)) throw new Error("WEEKLY_PRODUCT_NOT_SALEABLE");
  if (
    modelId !== "PIPZORA_ONE_STEP" ||
    !PROP_VENTURAS_ACCOUNT_SIZES.includes(size as PropVenturasAccountSize)
  ) {
    throw new Error("WEEKLY_PRODUCT_NOT_SALEABLE");
  }
  const weeklyFee = PROP_VENTURAS_PRICES[size as PropVenturasAccountSize];
  return Object.freeze({
    accountSize: size,
    weeklyFee,
    unlockFee: decimalFromString(weeklyFee).times(3).toFixed(8),
  });
}
export const PROP_VENTURAS_MODEL_IDS = ["PIPZORA_ONE_STEP"] as const;
export type PropVenturasModelId = (typeof PROP_VENTURAS_MODEL_IDS)[number];
export type PropVenturasAccountSize = (typeof PROP_VENTURAS_ACCOUNT_SIZES)[number];

export type PropVenturasChallengeType = "ONE_STEP";
export type PropVenturasSpecialRule = "NONE";

export interface PropVenturasPhaseRule {
  readonly phaseNumber: number;
  readonly profitTargetPercent: string;
  readonly minimumTradingDays: number;
  readonly requiredProfitableDays: number;
  readonly requiredGreenDays: number;
  readonly qualifyingDayPercent: string | null;
  readonly requiredProfitableWeeks: number;
  readonly qualifyingWeekPercent: string | null;
}

export interface PropVenturasEvaluationPermissions {
  readonly eaBotsAllowed: true;
  readonly scalpingAllowed: true;
  readonly swingAllowed: true;
  readonly overnightAllowed: true;
  readonly weekendAllowed: true;
  readonly copyTradingAllowed: true;
  readonly maximumOpenPositions: null;
}

export interface PropVenturasModelRule {
  readonly modelId: PropVenturasModelId;
  readonly modelNumber: number;
  readonly modelName: string;
  readonly challengeType: PropVenturasChallengeType;
  readonly ruleVersion: 3;
  readonly dailyLossPercent: string;
  readonly overallLossPercent: string;
  readonly consistencyPercent: string | null;
  readonly durationDays: number | null;
  readonly journeyMinimumTradingDays: number;
  readonly specialRule: PropVenturasSpecialRule;
  readonly permissions: PropVenturasEvaluationPermissions;
  readonly news: {
    readonly enabled: false;
    readonly provider: "FOREX_FACTORY";
    readonly impact: "HIGH";
    readonly windowMinutes: 3;
    readonly strikeLimit: 2;
  };
  readonly phases: readonly PropVenturasPhaseRule[];
}

const PERMISSIONS: PropVenturasEvaluationPermissions = Object.freeze({
  eaBotsAllowed: true,
  scalpingAllowed: true,
  swingAllowed: true,
  overnightAllowed: true,
  weekendAllowed: true,
  copyTradingAllowed: true,
  maximumOpenPositions: null,
});

const NEWS = Object.freeze({
  enabled: false as const,
  provider: "FOREX_FACTORY" as const,
  impact: "HIGH" as const,
  windowMinutes: 3 as const,
  strikeLimit: 2 as const,
});

interface PhaseInput {
  readonly target: string;
  readonly minimumDays?: number;
  readonly profitableDays?: number;
  readonly greenDays?: number;
  readonly qualifyingDayPercent?: string;
  readonly profitableWeeks?: number;
  readonly qualifyingWeekPercent?: string;
}

function phase(phaseNumber: number, input: PhaseInput): PropVenturasPhaseRule {
  return Object.freeze({
    phaseNumber,
    profitTargetPercent: input.target,
    minimumTradingDays: input.minimumDays ?? 0,
    requiredProfitableDays: input.profitableDays ?? 0,
    requiredGreenDays: input.greenDays ?? 0,
    qualifyingDayPercent: input.qualifyingDayPercent ?? null,
    requiredProfitableWeeks: input.profitableWeeks ?? 0,
    qualifyingWeekPercent: input.qualifyingWeekPercent ?? null,
  });
}

interface ModelInput {
  readonly id: PropVenturasModelId;
  readonly number: number;
  readonly name: string;
  readonly type: PropVenturasChallengeType;
  readonly daily: string;
  readonly overall: string;
  readonly consistency: string | null;
  readonly duration: number | null;
  readonly phases: readonly PhaseInput[];
  readonly journeyDays?: number;
  readonly special?: PropVenturasSpecialRule;
}

function model(input: ModelInput): PropVenturasModelRule {
  return Object.freeze({
    modelId: input.id,
    modelNumber: input.number,
    modelName: input.name,
    challengeType: input.type,
    ruleVersion: 3 as const,
    dailyLossPercent: input.daily,
    overallLossPercent: input.overall,
    consistencyPercent: input.consistency,
    durationDays: input.duration,
    journeyMinimumTradingDays: input.journeyDays ?? 0,
    specialRule: input.special ?? "NONE",
    permissions: PERMISSIONS,
    news: NEWS,
    phases: Object.freeze(input.phases.map((value, index) => phase(index + 1, value))),
  });
}

/** Current development policy; existing One-Step accounts adopt the same rules. */
export const PROP_VENTURAS_MODELS: readonly PropVenturasModelRule[] = Object.freeze([
  model({
    id: "PIPZORA_ONE_STEP",
    number: 25,
    name: "Prop Venturas One-Step",
    type: "ONE_STEP",
    daily: "2.00000000",
    overall: "4.00000000",
    consistency: "35.00000000",
    duration: null,
    phases: [{ target: "12.00000000" }],
  }),
]);

export const PROP_VENTURAS_MODEL_BY_ID: ReadonlyMap<PropVenturasModelId, PropVenturasModelRule> =
  new Map(PROP_VENTURAS_MODELS.map((value) => [value.modelId, value]));

function positivePercent(value: string, field: string): void {
  const decimal = decimalFromString(value);
  if (!decimal.isPositive() || decimal.greaterThan(100)) {
    throw new RangeError(`${field} must be greater than zero and at most 100`);
  }
}

export function validatePropVenturasCatalogue(
  models: readonly PropVenturasModelRule[] = PROP_VENTURAS_MODELS,
): void {
  if (models.length !== 1) throw new RangeError("Prop Venturas offers one challenge model");
  const value = models[0];
  if (
    value === undefined ||
    value.modelId !== "PIPZORA_ONE_STEP" ||
    value.challengeType !== "ONE_STEP" ||
    value.ruleVersion !== 3 ||
    value.phases.length !== 1 ||
    value.phases[0]?.phaseNumber !== 1 ||
    value.phases[0]?.profitTargetPercent !== "12.00000000" ||
    value.dailyLossPercent !== "2.00000000" ||
    value.overallLossPercent !== "4.00000000" ||
    value.consistencyPercent !== "35.00000000" ||
    value.durationDays !== null
  ) {
    throw new RangeError("One-step business rules are invalid");
  }
  positivePercent(value.dailyLossPercent, "dailyLossPercent");
}

export function propVenturasPrice(accountSize: PropVenturasAccountSize): string {
  return PROP_VENTURAS_PRICES[accountSize];
}

validatePropVenturasCatalogue();
