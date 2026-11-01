import { ApiClientError, createPublicApiClient, type ApiClient } from "./api-client";

export interface ApiEnvelope<Data> {
  readonly data: Data;
  readonly meta: Readonly<{ requestId: string }>;
}

export interface ChallengeProductPhase {
  readonly phase: number;
  readonly profitTargetPercent: string;
  readonly minimumTradingDays: number | undefined;
  readonly requiredProfitableDays: number | undefined;
  readonly requiredGreenDays: number | undefined;
  readonly qualifyingDayPercent: string | null | undefined;
  readonly requiredProfitableWeeks: number | undefined;
  readonly qualifyingWeekPercent: string | null | undefined;
}

export interface ChallengeProductQualification {
  readonly specialRuleType: "NONE" | "PRECISION_SCORE" | "AXIS_IDEA_RISK";
  readonly precisionRequiredScore: number | null;
  readonly precisionAveragePlannedRiskPercent: string | null;
  readonly precisionMaxBestDayPercent: string | null;
  readonly precisionMaxSingleDayLossPercent: string | null;
  readonly axisMaxCombinedPlannedRiskPercent: string | null;
}

export interface ChallengeProductPermissions {
  readonly eaBotsAllowed: boolean;
  readonly scalpingAllowed: boolean;
  readonly swingAllowed: boolean;
  readonly overnightAllowed: boolean;
  readonly weekendAllowed: boolean;
  readonly copyTradingAllowed: boolean;
  readonly maximumOpenPositions: number | null;
}

export interface ChallengeProductNewsRules {
  readonly enabled?: false;
  readonly provider: "FOREX_FACTORY";
  readonly impact: "HIGH";
  readonly windowMinutes: number;
  readonly strikeLimit: number;
}

export interface ChallengeProduct {
  readonly id: string;
  readonly model: "ONE_STEP";
  readonly billingFrequency: "WEEKLY";
  readonly modelId: string;
  readonly modelName: string;
  readonly modelNumber: number;
  readonly productVersion: number;
  readonly accountSize: string;
  readonly basePrice: string;
  readonly currency: "USD";
  readonly dailyLossPercent: string;
  readonly maxDrawdownPercent: string;
  readonly consistencyPercent: string | null | undefined;
  readonly phaseDurationDays: number | null;
  readonly journeyMinimumTradingDays: number | undefined;
  readonly qualification: ChallengeProductQualification | undefined;
  readonly permissions: ChallengeProductPermissions | undefined;
  readonly news: ChallengeProductNewsRules | undefined;
  readonly phases: readonly ChallengeProductPhase[];
  readonly inventory: Readonly<{
    mode: "LIMITED" | "UNLIMITED" | "UNAVAILABLE" | "CONFIGURATION_ERROR";
    availableQuantity: number | null;
    lowStock: boolean;
    soldOut: boolean;
    reservationDurationMinutes: number | null;
  }>;
  readonly active: true;
}

export interface RegisterTraderInput {
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
  readonly country: string;
  readonly password: string;
  readonly passwordConfirmation: string;
  readonly acceptTerms: true;
  readonly acceptPrivacy: true;
  readonly acceptRiskDisclosure: true;
  readonly acceptMarketing: boolean;
}

export interface LoginTraderInput {
  readonly email: string;
  readonly password: string;
}

export interface ResetPasswordInput {
  readonly token: string;
  readonly password: string;
  readonly passwordConfirmation: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalidResponse(): ApiClientError {
  return new ApiClientError({
    status: 200,
    code: "INVALID_RESPONSE",
    message: "The service returned an invalid response.",
    validation: undefined,
  });
}

function assertEnvelopeFlag(
  value: unknown,
  key: "accepted" | "authenticated" | "verified" | "reset",
): void {
  if (!isRecord(value) || !isRecord(value["data"]) || value["data"][key] !== true) {
    throw invalidResponse();
  }
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.length === 0) throw invalidResponse();
  return value;
}

function numberField(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isFinite(value)) throw invalidResponse();
  return value;
}

function nullableNumberField(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) throw invalidResponse();
  return value;
}

function booleanField(record: Record<string, unknown>, key: string): boolean {
  const value = record[key];
  if (typeof value !== "boolean") throw invalidResponse();
  return value;
}

function nonNegativeIntegerField(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw invalidResponse();
  }
  return value;
}

function positiveIntegerField(record: Record<string, unknown>, key: string): number {
  const value = nonNegativeIntegerField(record, key);
  if (value === 0) throw invalidResponse();
  return value;
}

function optionalNonNegativeIntegerField(
  record: Record<string, unknown>,
  key: string,
): number | undefined {
  return key in record ? nonNegativeIntegerField(record, key) : undefined;
}

function optionalNullableStringField(
  record: Record<string, unknown>,
  key: string,
): string | null | undefined {
  if (!(key in record)) return undefined;
  if (record[key] === null) return null;
  return stringField(record, key);
}

function nullableStringField(record: Record<string, unknown>, key: string): string | null {
  if (!(key in record)) throw invalidResponse();
  const value = optionalNullableStringField(record, key);
  if (value === undefined) throw invalidResponse();
  return value;
}

function parseQualification(value: unknown): ChallengeProductQualification | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw invalidResponse();
  const specialRuleType = value["specialRuleType"];
  if (
    specialRuleType !== "NONE" &&
    specialRuleType !== "PRECISION_SCORE" &&
    specialRuleType !== "AXIS_IDEA_RISK"
  ) {
    throw invalidResponse();
  }
  const precisionRequiredScore = value["precisionRequiredScore"];
  if (
    precisionRequiredScore !== null &&
    (typeof precisionRequiredScore !== "number" ||
      !Number.isSafeInteger(precisionRequiredScore) ||
      precisionRequiredScore <= 0)
  ) {
    throw invalidResponse();
  }
  return Object.freeze({
    specialRuleType,
    precisionRequiredScore,
    precisionAveragePlannedRiskPercent: nullableStringField(
      value,
      "precisionAveragePlannedRiskPercent",
    ),
    precisionMaxBestDayPercent: nullableStringField(value, "precisionMaxBestDayPercent"),
    precisionMaxSingleDayLossPercent: nullableStringField(
      value,
      "precisionMaxSingleDayLossPercent",
    ),
    axisMaxCombinedPlannedRiskPercent: nullableStringField(
      value,
      "axisMaxCombinedPlannedRiskPercent",
    ),
  });
}

function parsePermissions(value: unknown): ChallengeProductPermissions | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw invalidResponse();
  const maximumOpenPositions = value["maximumOpenPositions"];
  if (
    maximumOpenPositions !== null &&
    (typeof maximumOpenPositions !== "number" ||
      !Number.isSafeInteger(maximumOpenPositions) ||
      maximumOpenPositions <= 0)
  ) {
    throw invalidResponse();
  }
  return Object.freeze({
    eaBotsAllowed: booleanField(value, "eaBotsAllowed"),
    scalpingAllowed: booleanField(value, "scalpingAllowed"),
    swingAllowed: booleanField(value, "swingAllowed"),
    overnightAllowed: booleanField(value, "overnightAllowed"),
    weekendAllowed: booleanField(value, "weekendAllowed"),
    copyTradingAllowed: booleanField(value, "copyTradingAllowed"),
    maximumOpenPositions,
  });
}

function parseNewsRules(value: unknown): ChallengeProductNewsRules | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value) || value["provider"] !== "FOREX_FACTORY" || value["impact"] !== "HIGH") {
    throw invalidResponse();
  }
  return Object.freeze({
    provider: "FOREX_FACTORY",
    impact: "HIGH",
    enabled: false,
    windowMinutes: positiveIntegerField(value, "windowMinutes"),
    strikeLimit: positiveIntegerField(value, "strikeLimit"),
  });
}

function isCurrentWeeklyProduct(value: unknown): value is Record<string, unknown> {
  if (
    !isRecord(value) ||
    value["modelId"] !== "PROP_VENTURAS_ONE_STEP" ||
    value["structuralType"] !== "ONE_STEP" ||
    value["billingFrequency"] !== "WEEKLY"
  )
    return false;
  const size = value["accountSize"];
  return typeof size === "string" && /^(10000|25000|50000|100000|200000)(?:\.0+)?$/.test(size);
}

function parseChallengeProduct(value: unknown): ChallengeProduct {
  if (!isRecord(value)) throw invalidResponse();
  const model = value["structuralType"];
  const currency = value["currency"];
  const active = value["active"];
  const rawPhases = value["phases"];

  if (
    model !== "ONE_STEP" ||
    !isCurrentWeeklyProduct(value) ||
    currency !== "USD" ||
    active !== true ||
    !Array.isArray(rawPhases)
  ) {
    throw invalidResponse();
  }

  const phases = rawPhases.map((phase): ChallengeProductPhase => {
    if (!isRecord(phase)) throw invalidResponse();
    return Object.freeze({
      phase:
        "phaseNumber" in phase ? numberField(phase, "phaseNumber") : numberField(phase, "phase"),
      profitTargetPercent: stringField(phase, "profitTargetPercent"),
      minimumTradingDays: optionalNonNegativeIntegerField(phase, "minimumTradingDays"),
      requiredProfitableDays: optionalNonNegativeIntegerField(phase, "requiredProfitableDays"),
      requiredGreenDays: optionalNonNegativeIntegerField(phase, "requiredGreenDays"),
      qualifyingDayPercent: optionalNullableStringField(phase, "qualifyingDayPercent"),
      requiredProfitableWeeks: optionalNonNegativeIntegerField(phase, "requiredProfitableWeeks"),
      qualifyingWeekPercent: optionalNullableStringField(phase, "qualifyingWeekPercent"),
    });
  });

  return Object.freeze({
    id: stringField(value, "id"),
    model,
    billingFrequency: "WEEKLY",
    modelId: stringField(value, "modelId"),
    modelName: stringField(value, "modelName"),
    modelNumber: typeof value["modelNumber"] === "number" ? numberField(value, "modelNumber") : 0,
    productVersion: numberField(value, "productVersion"),
    accountSize: stringField(value, "accountSize"),
    basePrice: stringField(value, "basePrice"),
    currency,
    dailyLossPercent: stringField(value, "dailyLossPercent"),
    maxDrawdownPercent:
      typeof value["overallLossPercent"] === "string"
        ? stringField(value, "overallLossPercent")
        : stringField(value, "maxDrawdownPercent"),
    consistencyPercent: optionalNullableStringField(value, "consistencyPercent"),
    phaseDurationDays:
      "durationDays" in value
        ? nullableNumberField(value, "durationDays")
        : nullableNumberField(value, "phaseDurationDays"),
    journeyMinimumTradingDays: optionalNonNegativeIntegerField(value, "journeyMinimumTradingDays"),
    qualification: parseQualification(value["qualification"]),
    permissions: parsePermissions(value["permissions"]),
    news: parseNewsRules(value["news"]),
    phases: Object.freeze(phases),
    inventory: (() => {
      const rawInventory = value["inventory"];
      if (!isRecord(rawInventory)) {
        return Object.freeze({
          mode: "UNLIMITED" as const,
          availableQuantity: null,
          lowStock: false,
          soldOut: false,
          reservationDurationMinutes: null,
        });
      }
      const mode = rawInventory["mode"];
      if (
        mode !== "LIMITED" &&
        mode !== "UNLIMITED" &&
        mode !== "UNAVAILABLE" &&
        mode !== "CONFIGURATION_ERROR"
      ) {
        throw invalidResponse();
      }
      const available = rawInventory["availableQuantity"];
      const reservation = rawInventory["reservationDurationMinutes"];
      if (
        (available !== null &&
          (typeof available !== "number" || !Number.isSafeInteger(available))) ||
        (reservation !== null &&
          (typeof reservation !== "number" || !Number.isSafeInteger(reservation))) ||
        typeof rawInventory["lowStock"] !== "boolean" ||
        typeof rawInventory["soldOut"] !== "boolean"
      ) {
        throw invalidResponse();
      }
      return Object.freeze({
        mode,
        availableQuantity: available,
        lowStock: rawInventory["lowStock"],
        soldOut: rawInventory["soldOut"],
        reservationDurationMinutes: reservation,
      });
    })(),
    active,
  });
}

export async function listChallengeProducts(
  client: ApiClient = createPublicApiClient(),
): Promise<readonly ChallengeProduct[]> {
  const response = await client.request<unknown>("/api/v1/challenge-products");
  if (!isRecord(response) || !Array.isArray(response["data"])) throw invalidResponse();
  return Object.freeze(response["data"].filter(isCurrentWeeklyProduct).map(parseChallengeProduct));
}

export async function getChallengeProduct(
  productId: string,
  client: ApiClient = createPublicApiClient(),
): Promise<ChallengeProduct> {
  const response = await client.request<unknown>(
    `/api/v1/challenge-products/${encodeURIComponent(productId)}`,
  );
  if (!isRecord(response)) throw invalidResponse();
  return parseChallengeProduct(response["data"]);
}

export async function loginTrader(
  input: LoginTraderInput,
  client: ApiClient = createPublicApiClient(),
): Promise<void> {
  const response = await client.request<unknown>("/api/v1/auth/login", {
    method: "POST",
    json: input,
  });
  assertEnvelopeFlag(response, "authenticated");
}

export async function registerTrader(
  input: RegisterTraderInput,
  client: ApiClient = createPublicApiClient(),
): Promise<void> {
  const response = await client.request<unknown>("/api/v1/auth/register", {
    method: "POST",
    json: input,
  });
  assertEnvelopeFlag(response, "accepted");
}

export async function verifyTraderEmail(
  token: string,
  client: ApiClient = createPublicApiClient(),
): Promise<void> {
  const response = await client.request<unknown>("/api/v1/auth/verify-email", {
    method: "POST",
    json: { token },
  });
  assertEnvelopeFlag(response, "verified");
}

export async function resendTraderVerification(
  email: string,
  client: ApiClient = createPublicApiClient(),
): Promise<void> {
  const response = await client.request<unknown>("/api/v1/auth/resend-verification", {
    method: "POST",
    json: { email },
  });
  assertEnvelopeFlag(response, "accepted");
}

export async function requestPasswordReset(
  email: string,
  client: ApiClient = createPublicApiClient(),
): Promise<void> {
  const response = await client.request<unknown>("/api/v1/auth/forgot-password", {
    method: "POST",
    json: { email },
  });
  assertEnvelopeFlag(response, "accepted");
}

export async function resetTraderPassword(
  input: ResetPasswordInput,
  client: ApiClient = createPublicApiClient(),
): Promise<void> {
  const response = await client.request<unknown>("/api/v1/auth/reset-password", {
    method: "POST",
    json: input,
  });
  assertEnvelopeFlag(response, "reset");
}
