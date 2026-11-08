import type { RollingPayoutEligibility } from "@propfirm/contracts/rolling-billing";
import { ApiClientError, createPublicApiClient, type ApiClient } from "./api-client";
import { parseRollingPayoutEligibility } from "./rolling-billing-api";

type Data = Record<string, unknown>;

function invalid(): ApiClientError {
  return new ApiClientError({
    status: 200,
    code: "INVALID_RESPONSE",
    message: "The service returned an invalid response.",
    validation: undefined,
  });
}

function record(value: unknown): Data {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid();
  return value as Data;
}

function data(value: unknown): unknown {
  return record(value)["data"];
}

function string(value: Data, key: string): string {
  const field = value[key];
  if (typeof field !== "string" || field.length === 0) throw invalid();
  return field;
}

function nullableString(value: Data, key: string): string | null {
  const field = value[key];
  if (field === null) return null;
  if (typeof field !== "string" || field.length === 0) throw invalid();
  return field;
}

function integer(value: Data, key: string): number {
  const field = value[key];
  if (typeof field !== "number" || !Number.isSafeInteger(field) || field < 0) throw invalid();
  return field;
}

function boolean(value: Data, key: string): boolean {
  const field = value[key];
  if (typeof field !== "boolean") throw invalid();
  return field;
}

export interface TraderKycStatus {
  readonly caseId: string | null;
  readonly status: string;
  readonly sourceChallengeId: string | null;
  readonly submittedAt: string | null;
  readonly reviewedAt: string | null;
  readonly customerSafeReason: string | null;
  readonly requiredCorrections: readonly string[];
  readonly version: string | null;
}

export async function getKycStatus(
  client: ApiClient = createPublicApiClient(),
): Promise<TraderKycStatus> {
  const item = record(data(await client.request<unknown>("/api/v1/kyc")));
  const status = string(item, "status");
  if (status === "NOT_REQUIRED") {
    return Object.freeze({
      caseId: null,
      status,
      sourceChallengeId: null,
      submittedAt: null,
      reviewedAt: null,
      customerSafeReason: null,
      requiredCorrections: Object.freeze([]),
      version: null,
    });
  }
  const corrections = item["requiredCorrections"];
  if (!Array.isArray(corrections) || !corrections.every((value) => typeof value === "string")) {
    throw invalid();
  }
  return Object.freeze({
    caseId: string(item, "caseId"),
    status,
    sourceChallengeId: nullableString(item, "sourceChallengeId"),
    submittedAt: nullableString(item, "submittedAt"),
    reviewedAt: nullableString(item, "reviewedAt"),
    customerSafeReason: nullableString(item, "customerSafeReason"),
    requiredCorrections: Object.freeze(corrections),
    version: string(item, "version"),
  });
}

export interface KycDocumentUpload {
  readonly kind: "GOVERNMENT_ID" | "SELFIE" | "PROOF_OF_ADDRESS";
  readonly contentType: "image/jpeg" | "image/png" | "application/pdf";
  readonly base64: string;
}

export async function submitKyc(
  caseId: string,
  input: Readonly<{
    firstName: string;
    lastName: string;
    dateOfBirth: string;
    residentialAddress: string;
    countryCode: string;
    phone: string;
    documents: readonly KycDocumentUpload[];
  }>,
  client: ApiClient = createPublicApiClient(),
): Promise<void> {
  await client.request(`/api/v1/kyc/${encodeURIComponent(caseId)}/submissions`, {
    method: "POST",
    json: input,
  });
}

export interface UniversalFundedAccount {
  readonly fundedAccountId: string;
  readonly publicAccountId: string;
  readonly originalFundedSize: string;
  readonly status: string;
  readonly activatedAt: string | null;
  readonly lastClosedTradeAt: string | null;
  readonly inactivityDeadlineAt: string | null;
  readonly tradingAccountId: string | null;
  readonly balance: string | null;
  readonly equity: string | null;
  readonly staticFloor: string | null;
}

function funded(value: unknown): UniversalFundedAccount {
  const item = record(value);
  return Object.freeze({
    fundedAccountId: string(item, "fundedAccountId"),
    publicAccountId: string(item, "publicAccountId"),
    originalFundedSize: string(item, "originalFundedSize"),
    status: string(item, "status"),
    activatedAt: nullableString(item, "activatedAt"),
    lastClosedTradeAt: nullableString(item, "lastClosedTradeAt"),
    inactivityDeadlineAt: nullableString(item, "inactivityDeadlineAt"),
    tradingAccountId: nullableString(item, "tradingAccountId"),
    balance: nullableString(item, "balance"),
    equity: nullableString(item, "equity"),
    staticFloor: nullableString(item, "staticFloor"),
  });
}

export async function listFundedAccounts(
  client: ApiClient = createPublicApiClient(),
): Promise<readonly UniversalFundedAccount[]> {
  const value = data(await client.request<unknown>("/api/v1/funded"));
  if (!Array.isArray(value)) throw invalid();
  return Object.freeze(value.map(funded));
}

/** Legacy calendar eligibility (no `model` key): historical until Phase 9/10. */
export interface LegacyPayoutEligibility {
  readonly model?: undefined;
  readonly paymentWindowOpen: boolean;
  readonly billingAllowed: boolean;
  readonly payoutProgression: readonly string[];
  readonly fundedAccountId: string;
  readonly fundedAccountStatus: string;
  readonly kycApproved: boolean;
  readonly hasActivePayout: boolean;
  readonly openPositionCount: number;
  readonly pendingOrderCount: number;
  readonly paidPayoutCount: number;
  readonly nextPayoutNumber: number;
  readonly nextTraderSplitPct: string;
  readonly eligibleGrossAmount: string;
  readonly minimumGrossAmount: string;
  readonly minimumMet: boolean;
  readonly cycleStartedAt: string;
  readonly eligibleAt: string;
  readonly cycleOpen: boolean;
}

/** Payout eligibility: the rolling branch (`model: "ROLLING"`) or the legacy calendar branch. */
export type PayoutEligibility = RollingPayoutEligibility | LegacyPayoutEligibility;

function payoutEligibility(value: unknown): PayoutEligibility {
  const item = record(value);
  if (item["model"] === "ROLLING") return Object.freeze(parseRollingPayoutEligibility(item));
  const progression = item["payoutProgression"];
  if (
    !Array.isArray(progression) ||
    !progression.every((v) => typeof v === "string" && /^\d+(\.\d+)?$/.test(v))
  )
    throw invalid();
  return Object.freeze({
    fundedAccountId: string(item, "fundedAccountId"),
    paymentWindowOpen: boolean(item, "paymentWindowOpen"),
    billingAllowed: boolean(item, "billingAllowed"),
    payoutProgression: progression as string[],
    fundedAccountStatus: string(item, "fundedAccountStatus"),
    kycApproved: boolean(item, "kycApproved"),
    hasActivePayout: boolean(item, "hasActivePayout"),
    openPositionCount: integer(item, "openPositionCount"),
    pendingOrderCount: integer(item, "pendingOrderCount"),
    paidPayoutCount: integer(item, "paidPayoutCount"),
    nextPayoutNumber: integer(item, "nextPayoutNumber"),
    nextTraderSplitPct: string(item, "nextTraderSplitPct"),
    eligibleGrossAmount: string(item, "eligibleGrossAmount"),
    minimumGrossAmount: string(item, "minimumGrossAmount"),
    minimumMet: boolean(item, "minimumMet"),
    cycleStartedAt: string(item, "cycleStartedAt"),
    eligibleAt: string(item, "eligibleAt"),
    cycleOpen: boolean(item, "cycleOpen"),
  });
}

export async function getPayoutEligibility(
  fundedAccountId: string,
  client: ApiClient = createPublicApiClient(),
): Promise<PayoutEligibility> {
  const response = await client.request<unknown>(
    `/api/v1/payouts/eligibility?fundedAccountId=${encodeURIComponent(fundedAccountId)}`,
  );
  return payoutEligibility(data(response));
}

export interface PayoutRecord {
  readonly id: string;
  readonly publicPayoutId: string;
  readonly fundedAccountId: string;
  readonly requestedGrossAmount: string;
  readonly traderNetAmount: string | null;
  readonly splitTraderPct: string | null;
  readonly asset: string;
  readonly network: string;
  readonly status: string;
  readonly requestedAt: string;
  readonly paidAt: string | null;
}

function payout(value: unknown): PayoutRecord {
  const item = record(value);
  return Object.freeze({
    id: string(item, "id"),
    publicPayoutId: string(item, "publicPayoutId"),
    fundedAccountId: string(item, "fundedAccountId"),
    requestedGrossAmount: string(item, "requestedGrossAmount"),
    traderNetAmount: nullableString(item, "traderNetAmount"),
    splitTraderPct: nullableString(item, "splitTraderPct"),
    asset: string(item, "asset"),
    network: string(item, "network"),
    status: string(item, "status"),
    requestedAt: string(item, "requestedAt"),
    paidAt: nullableString(item, "paidAt"),
  });
}

export async function listPayouts(
  client: ApiClient = createPublicApiClient(),
): Promise<readonly PayoutRecord[]> {
  const value = data(await client.request<unknown>("/api/v1/payouts"));
  if (!Array.isArray(value)) throw invalid();
  return Object.freeze(value.map(payout));
}

export async function requestPayout(
  input: Readonly<{
    fundedAccountId: string;
    requestedAmount: string;
    password: string;
    destination: Readonly<{
      asset: "BTC" | "USDT";
      network: string;
      wallet: string;
      confirmWallet: string;
    }>;
  }>,
  idempotencyKey: string,
  client: ApiClient = createPublicApiClient(),
): Promise<PayoutRecord> {
  const response = await client.request<unknown>("/api/v1/payouts", {
    method: "POST",
    headers: { "idempotency-key": idempotencyKey },
    json: input,
  });
  return payout(data(response));
}
