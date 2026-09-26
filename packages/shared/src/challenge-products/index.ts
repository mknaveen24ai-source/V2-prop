import { decimalFromString } from "../decimal/index.js";

export const PIPZORA_ACCOUNT_SIZES = ["5000.00000000", "10000.00000000"] as const;
export const PIPZORA_PRICES = {
  "5000.00000000": "10.00000000",
  "10000.00000000": "15.00000000",
} as const;

export const PIPZORA_MODEL_IDS = [
  "PIPZORA_PULSE",
  "PIPZORA_STRIKE",
  "PIPZORA_VECTOR",
  "PIPZORA_APEX",
  "PIPZORA_FLUX",
  "PIPZORA_SURGE",
  "PIPZORA_IGNITE",
  "PIPZORA_PRECISION",
  "PIPZORA_DELTA",
  "PIPZORA_NEXUS",
  "PIPZORA_PIVOT",
  "PIPZORA_VERTEX",
  "PIPZORA_PRIME",
  "PIPZORA_MATRIX",
  "PIPZORA_AXIS",
  "PIPZORA_MOMENTUM",
  "PIPZORA_ASCEND",
  "PIPZORA_CASCADE",
  "PIPZORA_HORIZON",
  "PIPZORA_ODYSSEY",
  "PIPZORA_TRIAD",
  "PIPZORA_SUMMIT",
  "PIPZORA_CONTINUUM",
  "PIPZORA_LADDER",
] as const;

export type PipzoraModelId = (typeof PIPZORA_MODEL_IDS)[number];
export type PipzoraAccountSize = (typeof PIPZORA_ACCOUNT_SIZES)[number];
export type PipzoraChallengeType = "ONE_STEP" | "TWO_STEP" | "THREE_STEP";
export type PipzoraSpecialRule = "NONE" | "PRECISION_SCORE" | "AXIS_IDEA_RISK";

export interface PipzoraPhaseRule {
  readonly phaseNumber: number;
  readonly profitTargetPercent: string;
  readonly minimumTradingDays: number;
  readonly requiredProfitableDays: number;
  readonly requiredGreenDays: number;
  readonly qualifyingDayPercent: string | null;
  readonly requiredProfitableWeeks: number;
  readonly qualifyingWeekPercent: string | null;
}

export interface PipzoraEvaluationPermissions {
  readonly eaBotsAllowed: true;
  readonly scalpingAllowed: true;
  readonly swingAllowed: true;
  readonly overnightAllowed: true;
  readonly weekendAllowed: true;
  readonly copyTradingAllowed: true;
  readonly maximumOpenPositions: null;
}

export interface PipzoraModelRule {
  readonly modelId: PipzoraModelId;
  readonly modelNumber: number;
  readonly modelName: string;
  readonly challengeType: PipzoraChallengeType;
  readonly ruleVersion: 1;
  readonly dailyLossPercent: string;
  readonly overallLossPercent: string;
  readonly consistencyPercent: string | null;
  readonly durationDays: number | null;
  readonly journeyMinimumTradingDays: number;
  readonly specialRule: PipzoraSpecialRule;
  readonly permissions: PipzoraEvaluationPermissions;
  readonly news: {
    readonly provider: "FOREX_FACTORY";
    readonly impact: "HIGH";
    readonly windowMinutes: 3;
    readonly strikeLimit: 2;
  };
  readonly phases: readonly PipzoraPhaseRule[];
}

const PERMISSIONS: PipzoraEvaluationPermissions = Object.freeze({
  eaBotsAllowed: true,
  scalpingAllowed: true,
  swingAllowed: true,
  overnightAllowed: true,
  weekendAllowed: true,
  copyTradingAllowed: true,
  maximumOpenPositions: null,
});

const NEWS = Object.freeze({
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

function phase(phaseNumber: number, input: PhaseInput): PipzoraPhaseRule {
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
  readonly id: PipzoraModelId;
  readonly number: number;
  readonly name: string;
  readonly type: PipzoraChallengeType;
  readonly daily: string;
  readonly overall: string;
  readonly consistency: string | null;
  readonly duration: number | null;
  readonly phases: readonly PhaseInput[];
  readonly journeyDays?: number;
  readonly special?: PipzoraSpecialRule;
}

function model(input: ModelInput): PipzoraModelRule {
  return Object.freeze({
    modelId: input.id,
    modelNumber: input.number,
    modelName: input.name,
    challengeType: input.type,
    ruleVersion: 1 as const,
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

export const PIPZORA_MODELS: readonly PipzoraModelRule[] = Object.freeze([
  model({
    id: "PIPZORA_PULSE",
    number: 1,
    name: "Pipzora Pulse",
    type: "ONE_STEP",
    daily: "2.00000000",
    overall: "4.00000000",
    consistency: "20.00000000",
    duration: 30,
    phases: [{ target: "15.00000000" }],
  }),
  model({
    id: "PIPZORA_STRIKE",
    number: 2,
    name: "Pipzora Strike",
    type: "ONE_STEP",
    daily: "2.00000000",
    overall: "4.00000000",
    consistency: "20.00000000",
    duration: 30,
    phases: [{ target: "8.00000000", minimumDays: 7, profitableDays: 4 }],
  }),
  model({
    id: "PIPZORA_VECTOR",
    number: 3,
    name: "Pipzora Vector",
    type: "ONE_STEP",
    daily: "2.50000000",
    overall: "5.00000000",
    consistency: "25.00000000",
    duration: 45,
    phases: [
      { target: "8.00000000", minimumDays: 20, greenDays: 12, qualifyingDayPercent: "0.30000000" },
    ],
  }),
  model({
    id: "PIPZORA_APEX",
    number: 4,
    name: "Pipzora Apex",
    type: "ONE_STEP",
    daily: "2.50000000",
    overall: "5.00000000",
    consistency: "25.00000000",
    duration: 30,
    phases: [{ target: "12.00000000", minimumDays: 7, profitableDays: 4 }],
  }),
  model({
    id: "PIPZORA_FLUX",
    number: 5,
    name: "Pipzora Flux",
    type: "ONE_STEP",
    daily: "3.00000000",
    overall: "6.00000000",
    consistency: "30.00000000",
    duration: 45,
    phases: [{ target: "8.00000000", greenDays: 10, qualifyingDayPercent: "0.30000000" }],
  }),
  model({
    id: "PIPZORA_SURGE",
    number: 6,
    name: "Pipzora Surge",
    type: "ONE_STEP",
    daily: "3.00000000",
    overall: "6.00000000",
    consistency: "15.00000000",
    duration: 30,
    phases: [{ target: "10.00000000", minimumDays: 8, profitableDays: 5 }],
  }),
  model({
    id: "PIPZORA_IGNITE",
    number: 7,
    name: "Pipzora Ignite",
    type: "ONE_STEP",
    daily: "2.50000000",
    overall: "5.00000000",
    consistency: "25.00000000",
    duration: 35,
    phases: [{ target: "8.00000000", profitableWeeks: 3, qualifyingWeekPercent: "0.75000000" }],
  }),
  model({
    id: "PIPZORA_PRECISION",
    number: 8,
    name: "Pipzora Precision",
    type: "ONE_STEP",
    daily: "2.00000000",
    overall: "5.00000000",
    consistency: null,
    duration: null,
    special: "PRECISION_SCORE",
    phases: [{ target: "7.00000000", minimumDays: 8, profitableDays: 5 }],
  }),
  model({
    id: "PIPZORA_DELTA",
    number: 9,
    name: "Pipzora Delta",
    type: "TWO_STEP",
    daily: "2.00000000",
    overall: "4.00000000",
    consistency: "20.00000000",
    duration: 30,
    phases: [{ target: "7.50000000" }, { target: "7.50000000" }],
  }),
  model({
    id: "PIPZORA_NEXUS",
    number: 10,
    name: "Pipzora Nexus",
    type: "TWO_STEP",
    daily: "3.00000000",
    overall: "6.00000000",
    consistency: "35.00000000",
    duration: 30,
    phases: [
      { target: "10.00000000", minimumDays: 5, profitableDays: 3 },
      { target: "6.00000000", minimumDays: 5, profitableDays: 3 },
    ],
  }),
  model({
    id: "PIPZORA_PIVOT",
    number: 11,
    name: "Pipzora Pivot",
    type: "TWO_STEP",
    daily: "2.50000000",
    overall: "5.00000000",
    consistency: "30.00000000",
    duration: 30,
    phases: [
      { target: "8.00000000", minimumDays: 5 },
      { target: "6.00000000", minimumDays: 5 },
    ],
  }),
  model({
    id: "PIPZORA_VERTEX",
    number: 12,
    name: "Pipzora Vertex",
    type: "TWO_STEP",
    daily: "2.00000000",
    overall: "5.00000000",
    consistency: "20.00000000",
    duration: 45,
    phases: [
      { target: "12.00000000", minimumDays: 8, profitableDays: 5 },
      { target: "8.00000000", minimumDays: 8, profitableDays: 5 },
    ],
  }),
  model({
    id: "PIPZORA_PRIME",
    number: 13,
    name: "Pipzora Prime",
    type: "TWO_STEP",
    daily: "2.50000000",
    overall: "5.00000000",
    consistency: "25.00000000",
    duration: 30,
    phases: [
      { target: "12.00000000", minimumDays: 5 },
      { target: "4.00000000", minimumDays: 5 },
    ],
  }),
  model({
    id: "PIPZORA_MATRIX",
    number: 14,
    name: "Pipzora Matrix",
    type: "TWO_STEP",
    daily: "2.00000000",
    overall: "4.00000000",
    consistency: "25.00000000",
    duration: 30,
    phases: [
      { target: "7.00000000", profitableDays: 5, qualifyingDayPercent: "0.25000000" },
      { target: "5.00000000", profitableDays: 5, qualifyingDayPercent: "0.25000000" },
    ],
  }),
  model({
    id: "PIPZORA_AXIS",
    number: 15,
    name: "Pipzora Axis",
    type: "TWO_STEP",
    daily: "3.00000000",
    overall: "6.00000000",
    consistency: "30.00000000",
    duration: 30,
    special: "AXIS_IDEA_RISK",
    phases: [
      { target: "9.00000000", minimumDays: 5 },
      { target: "5.00000000", minimumDays: 5 },
    ],
  }),
  model({
    id: "PIPZORA_MOMENTUM",
    number: 16,
    name: "Pipzora Momentum",
    type: "TWO_STEP",
    daily: "2.00000000",
    overall: "5.00000000",
    consistency: "20.00000000",
    duration: 30,
    phases: [
      { target: "6.00000000", minimumDays: 7, profitableDays: 4 },
      { target: "6.00000000", minimumDays: 7, profitableDays: 4 },
    ],
  }),
  model({
    id: "PIPZORA_ASCEND",
    number: 17,
    name: "Pipzora Ascend",
    type: "THREE_STEP",
    daily: "2.00000000",
    overall: "4.00000000",
    consistency: "20.00000000",
    duration: 30,
    phases: [{ target: "6.00000000" }, { target: "6.00000000" }, { target: "6.00000000" }],
  }),
  model({
    id: "PIPZORA_CASCADE",
    number: 18,
    name: "Pipzora Cascade",
    type: "THREE_STEP",
    daily: "3.00000000",
    overall: "6.00000000",
    consistency: "30.00000000",
    duration: 30,
    phases: [
      { target: "7.00000000", minimumDays: 4, profitableDays: 3 },
      { target: "5.00000000", minimumDays: 4, profitableDays: 3 },
      { target: "4.00000000", minimumDays: 4, profitableDays: 3 },
    ],
  }),
  model({
    id: "PIPZORA_HORIZON",
    number: 19,
    name: "Pipzora Horizon",
    type: "THREE_STEP",
    daily: "2.50000000",
    overall: "5.00000000",
    consistency: "25.00000000",
    duration: 30,
    journeyDays: 15,
    phases: [
      { target: "6.00000000", minimumDays: 5 },
      { target: "5.00000000", minimumDays: 5 },
      { target: "4.00000000", minimumDays: 5 },
    ],
  }),
  model({
    id: "PIPZORA_ODYSSEY",
    number: 20,
    name: "Pipzora Odyssey",
    type: "THREE_STEP",
    daily: "2.00000000",
    overall: "4.00000000",
    consistency: "20.00000000",
    duration: 45,
    journeyDays: 21,
    phases: [
      { target: "8.00000000", minimumDays: 7, profitableDays: 5 },
      { target: "6.00000000", minimumDays: 7, profitableDays: 5 },
      { target: "5.00000000", minimumDays: 7, profitableDays: 5 },
    ],
  }),
  model({
    id: "PIPZORA_TRIAD",
    number: 21,
    name: "Pipzora Triad",
    type: "THREE_STEP",
    daily: "3.00000000",
    overall: "6.00000000",
    consistency: "30.00000000",
    duration: 30,
    phases: [
      { target: "5.00000000", minimumDays: 4 },
      { target: "5.00000000", minimumDays: 4 },
      { target: "5.00000000", minimumDays: 4 },
    ],
  }),
  model({
    id: "PIPZORA_SUMMIT",
    number: 22,
    name: "Pipzora Summit",
    type: "THREE_STEP",
    daily: "2.50000000",
    overall: "5.00000000",
    consistency: "25.00000000",
    duration: 30,
    phases: [
      { target: "8.00000000", minimumDays: 5 },
      { target: "5.00000000", minimumDays: 5 },
      { target: "3.00000000", minimumDays: 5 },
    ],
  }),
  model({
    id: "PIPZORA_CONTINUUM",
    number: 23,
    name: "Pipzora Continuum",
    type: "THREE_STEP",
    daily: "2.50000000",
    overall: "5.00000000",
    consistency: "25.00000000",
    duration: 30,
    phases: [
      { target: "9.00000000", minimumDays: 5 },
      { target: "6.00000000", minimumDays: 5 },
      { target: "3.00000000", minimumDays: 5 },
    ],
  }),
  model({
    id: "PIPZORA_LADDER",
    number: 24,
    name: "Pipzora Ladder",
    type: "THREE_STEP",
    daily: "2.50000000",
    overall: "5.00000000",
    consistency: "25.00000000",
    duration: 30,
    phases: [
      { target: "7.00000000", minimumDays: 5, profitableDays: 3 },
      { target: "7.00000000", minimumDays: 5, profitableDays: 3 },
      { target: "7.00000000", minimumDays: 5, profitableDays: 3 },
    ],
  }),
]);

export const PIPZORA_MODEL_BY_ID: ReadonlyMap<PipzoraModelId, PipzoraModelRule> = new Map(
  PIPZORA_MODELS.map((value) => [value.modelId, value]),
);

function positivePercent(value: string, field: string): void {
  const decimal = decimalFromString(value);
  if (!decimal.isPositive() || decimal.greaterThan(100)) {
    throw new RangeError(`${field} must be greater than zero and at most 100`);
  }
}

export function validatePipzoraCatalogue(
  models: readonly PipzoraModelRule[] = PIPZORA_MODELS,
): void {
  if (models.length !== 24) throw new RangeError("Pipzora catalogue must contain 24 models");
  const ids = new Set<PipzoraModelId>();
  const numbers = new Set<number>();
  const counts = new Map<PipzoraChallengeType, number>();
  for (const value of models) {
    if (ids.has(value.modelId) || numbers.has(value.modelNumber)) {
      throw new RangeError("Pipzora model identities and numbers must be unique");
    }
    ids.add(value.modelId);
    numbers.add(value.modelNumber);
    counts.set(value.challengeType, (counts.get(value.challengeType) ?? 0) + 1);
    const requiredPhases =
      value.challengeType === "ONE_STEP" ? 1 : value.challengeType === "TWO_STEP" ? 2 : 3;
    if (value.phases.length !== requiredPhases)
      throw new RangeError(`${value.modelId} phase count is invalid`);
    positivePercent(value.dailyLossPercent, `${value.modelId}.dailyLossPercent`);
    positivePercent(value.overallLossPercent, `${value.modelId}.overallLossPercent`);
    if (value.consistencyPercent !== null)
      positivePercent(value.consistencyPercent, `${value.modelId}.consistencyPercent`);
    for (const rule of value.phases)
      positivePercent(rule.profitTargetPercent, `${value.modelId}.profitTargetPercent`);
  }
  for (const type of ["ONE_STEP", "TWO_STEP", "THREE_STEP"] as const) {
    if (counts.get(type) !== 8) throw new RangeError(`${type} must contain exactly 8 models`);
  }
}

export function pipzoraPrice(accountSize: PipzoraAccountSize): string {
  return PIPZORA_PRICES[accountSize];
}

validatePipzoraCatalogue();
