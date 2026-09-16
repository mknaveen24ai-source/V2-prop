import { ApiClientError, createPublicApiClient, type ApiClient } from "./api-client";

export interface ApiEnvelope<Data> {
  readonly data: Data;
  readonly meta: Readonly<{ requestId: string }>;
}

export interface ChallengeProductPhase {
  readonly phase: number;
  readonly profitTargetPercent: string;
}

export interface ChallengeProduct {
  readonly id: string;
  readonly model: "ONE_STEP" | "TWO_STEP" | "THREE_STEP";
  readonly productVersion: number;
  readonly accountSize: string;
  readonly basePrice: string;
  readonly currency: "USD";
  readonly dailyLossPercent: string;
  readonly maxDrawdownPercent: string;
  readonly phaseDurationDays: number;
  readonly phases: readonly ChallengeProductPhase[];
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

function parseChallengeProduct(value: unknown): ChallengeProduct {
  if (!isRecord(value)) throw invalidResponse();
  const model = value["model"];
  const currency = value["currency"];
  const active = value["active"];
  const rawPhases = value["phases"];

  if (
    (model !== "ONE_STEP" && model !== "TWO_STEP" && model !== "THREE_STEP") ||
    currency !== "USD" ||
    active !== true ||
    !Array.isArray(rawPhases)
  ) {
    throw invalidResponse();
  }

  const phases = rawPhases.map((phase): ChallengeProductPhase => {
    if (!isRecord(phase)) throw invalidResponse();
    return Object.freeze({
      phase: numberField(phase, "phase"),
      profitTargetPercent: stringField(phase, "profitTargetPercent"),
    });
  });

  return Object.freeze({
    id: stringField(value, "id"),
    model,
    productVersion: numberField(value, "productVersion"),
    accountSize: stringField(value, "accountSize"),
    basePrice: stringField(value, "basePrice"),
    currency,
    dailyLossPercent: stringField(value, "dailyLossPercent"),
    maxDrawdownPercent: stringField(value, "maxDrawdownPercent"),
    phaseDurationDays: numberField(value, "phaseDurationDays"),
    phases: Object.freeze(phases),
    active,
  });
}

export async function listChallengeProducts(
  client: ApiClient = createPublicApiClient(),
): Promise<readonly ChallengeProduct[]> {
  const response = await client.request<unknown>("/api/v1/challenge-products");
  if (!isRecord(response) || !Array.isArray(response["data"])) throw invalidResponse();
  return Object.freeze(response["data"].map(parseChallengeProduct));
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
