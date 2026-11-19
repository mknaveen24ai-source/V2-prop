import {
  adminPayoutSettlementFactsSchema,
  type AdminPayoutSettlementFacts,
} from "@propfirm/contracts/admin-operations";
import { adminClient, AdminApiError, normalizeBaseUrl } from "./api-client";

const API = "/api/v1/admin";
type RecordValue = Record<string, unknown>;
const object = (value: unknown): RecordValue => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid();
  return value as RecordValue;
};
const invalid = () =>
  new AdminApiError(200, "INVALID_RESPONSE", "The service returned invalid operations data.");
const text = (value: unknown): string => {
  if (typeof value !== "string") throw invalid();
  return value;
};
const optionalText = (value: unknown): string | null => (value === null ? null : text(value));
const number = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw invalid();
  return value;
};
const boolean = (value: unknown): boolean => {
  if (typeof value !== "boolean") throw invalid();
  return value;
};
const list = <T>(value: unknown, parse: (item: unknown) => T): T[] => {
  if (!Array.isArray(value)) throw invalid();
  return value.map(parse);
};

export interface InventoryWindow {
  id: string;
  name: string;
  modelId: string;
  accountSize: string;
  mode: string;
  overlapMode: string;
  priorityRank: number | null;
  allocatedQuantity: number | null;
  soldQuantity: number;
  reservedQuantity: number;
  remainingQuantity: number | null;
  status: string;
  visibility: string;
  startAt: string;
  endAt: string | null;
  version: string;
}
export interface InventoryAdministration {
  currentModel: { id: string; name: string };
  windows: InventoryWindow[];
  reservations: {
    id: string;
    userId: string;
    status: string;
    expiresAt: string;
    lineCount: number;
    quantity: number;
  }[];
}
export async function inventoryAdministration(
  signal?: AbortSignal,
): Promise<InventoryAdministration> {
  const data = object(
    await adminClient.request(`${API}/inventory`, { authenticated: true, signal }),
  );
  const currentModel = object(data["currentModel"]);
  return {
    currentModel: { id: text(currentModel["id"]), name: text(currentModel["name"]) },
    windows: list(data["windows"], (item) => {
      const row = object(item);
      return {
        id: text(row["id"]),
        name: text(row["name"]),
        modelId: text(row["modelId"]),
        accountSize: text(row["accountSize"]),
        mode: text(row["mode"]),
        overlapMode: text(row["overlapMode"]),
        priorityRank: row["priorityRank"] === null ? null : number(row["priorityRank"]),
        allocatedQuantity:
          row["allocatedQuantity"] === null ? null : number(row["allocatedQuantity"]),
        soldQuantity: number(row["soldQuantity"]),
        reservedQuantity: number(row["reservedQuantity"]),
        remainingQuantity:
          row["remainingQuantity"] === null ? null : number(row["remainingQuantity"]),
        status: text(row["status"]),
        visibility: text(row["visibility"]),
        startAt: text(row["startAt"]),
        endAt: optionalText(row["endAt"]),
        version: text(row["version"]),
      };
    }),
    reservations: list(data["reservations"], (item) => {
      const row = object(item);
      return {
        id: text(row["id"]),
        userId: text(row["userId"]),
        status: text(row["status"]),
        expiresAt: text(row["expiresAt"]),
        lineCount: number(row["lineCount"]),
        quantity: number(row["quantity"]),
      };
    }),
  };
}
export async function createInventoryWindow(input: Record<string, unknown>) {
  return adminClient.request(`${API}/inventory/windows`, {
    authenticated: true,
    method: "POST",
    json: input,
  });
}
export async function updateInventoryWindow(
  id: string,
  expectedVersion: string,
  reason: string,
  patch: Record<string, unknown>,
) {
  return adminClient.request(`${API}/inventory/windows/${encodeURIComponent(id)}`, {
    authenticated: true,
    method: "PATCH",
    json: { expectedVersion, reason, patch },
  });
}

export interface KycQueueItem {
  caseId: string;
  userId: string;
  email: string;
  status: string;
  submissionNumber: number | null;
  submittedAt: string | null;
  version: string;
}
export async function kycQueue(signal?: AbortSignal): Promise<KycQueueItem[]> {
  return list(await adminClient.request(`${API}/kyc`, { authenticated: true, signal }), (item) => {
    const row = object(item);
    return {
      caseId: text(row["caseId"]),
      userId: text(row["userId"]),
      email: text(row["email"]),
      status: text(row["status"]),
      submissionNumber: row["submissionNumber"] === null ? null : number(row["submissionNumber"]),
      submittedAt: optionalText(row["submittedAt"]),
      version: text(row["version"]),
    };
  });
}
export interface KycCase {
  caseId: string;
  userId: string;
  status: string;
  version: string;
  submissions: {
    id: string;
    submissionNumber: number;
    firstName: string;
    lastName: string;
    dateOfBirth: string;
    residentialAddress: string;
    countryCode: string;
    phone: string;
    /** F-03: what the reviewer must act on (D-41). Computed by the server from country and date of birth. */
    compliance: {
      countryRestricted: boolean;
      regionReviewRequired: boolean;
      /** OK | UNDER_MINIMUM_AGE | IN_THE_FUTURE | INVALID */
      ageCheck: string;
    };
    documents: {
      id: string;
      kind: string;
      contentType: string;
      sizeBytes: string;
      validationStatus: string | null;
    }[];
  }[];
  /** F-03 (D-17, D-42): recorded sanctions/PEP screening results, newest first. Codes only. */
  screeningAttestations: {
    id: string;
    submissionId: string;
    adminId: string;
    outcome: string;
    listsChecked: string[];
    reasonCodes: string[];
    attestedAt: string;
    /** F-04B: the case that recorded the result; absent until the API returns it. */
    caseId?: string;
    /** F-04B: whether this match still blocks the person; absent until the API returns it. */
    inForce?: boolean;
  }[];
  /** F-04B: the person's effective screening state, computed by the server. */
  screeningState?: {
    state: string;
    clearable: boolean;
    matchIdsInForce: string[];
  };
  reviews: {
    id: string;
    decision: string;
    internalReason: string;
    customerSafeReason: string | null;
    createdAt: string;
  }[];
}
export async function kycDetail(caseId: string, signal?: AbortSignal): Promise<KycCase> {
  const row = object(
    await adminClient.request(`${API}/kyc/${encodeURIComponent(caseId)}`, {
      authenticated: true,
      signal,
    }),
  );
  return {
    caseId: text(row["caseId"]),
    userId: text(row["userId"]),
    status: text(row["status"]),
    version: text(row["version"]),
    submissions: list(row["submissions"], (item) => {
      const submission = object(item);
      return {
        id: text(submission["id"]),
        submissionNumber: number(submission["submissionNumber"]),
        firstName: text(submission["firstName"]),
        lastName: text(submission["lastName"]),
        dateOfBirth: text(submission["dateOfBirth"]),
        residentialAddress: text(submission["residentialAddress"]),
        countryCode: text(submission["countryCode"]),
        phone: text(submission["phone"]),
        compliance: (() => {
          const compliance = object(submission["compliance"]);
          return {
            countryRestricted: boolean(compliance["countryRestricted"]),
            regionReviewRequired: boolean(compliance["regionReviewRequired"]),
            ageCheck: text(compliance["ageCheck"]),
          };
        })(),
        documents: list(submission["documents"], (document) => {
          const value = object(document);
          return {
            id: text(value["id"]),
            kind: text(value["kind"]),
            contentType: text(value["contentType"]),
            sizeBytes: text(value["sizeBytes"]),
            validationStatus: optionalText(value["validationStatus"]),
          };
        }),
      };
    }),
    screeningAttestations: list(row["screeningAttestations"], (item) => {
      const attestation = object(item);
      return {
        id: text(attestation["id"]),
        submissionId: text(attestation["submissionId"]),
        adminId: text(attestation["adminId"]),
        outcome: text(attestation["outcome"]),
        listsChecked: list(attestation["listsChecked"], text),
        reasonCodes: list(attestation["reasonCodes"], text),
        attestedAt: text(attestation["attestedAt"]),
        ...(attestation["caseId"] === undefined ? {} : { caseId: text(attestation["caseId"]) }),
        ...(attestation["inForce"] === undefined
          ? {}
          : { inForce: boolean(attestation["inForce"]) }),
      };
    }),
    ...(row["screeningState"] === undefined
      ? {}
      : {
          screeningState: (() => {
            const state = object(row["screeningState"]);
            return {
              state: text(state["state"]),
              clearable: boolean(state["clearable"]),
              matchIdsInForce: list(state["matchIdsInForce"], text),
            };
          })(),
        }),
    reviews: list(row["reviews"], (item) => {
      const review = object(item);
      return {
        id: text(review["id"]),
        decision: text(review["decision"]),
        internalReason: text(review["internalReason"]),
        customerSafeReason: optionalText(review["customerSafeReason"]),
        createdAt: text(review["createdAt"]),
      };
    }),
  };
}
export async function startKycReview(caseId: string, expectedVersion: string) {
  return adminClient.request(`${API}/kyc/${encodeURIComponent(caseId)}/start-review`, {
    authenticated: true,
    method: "POST",
    json: { expectedVersion },
  });
}
/** F-03 (D-17, D-42): the codes a reviewer attests; never names or free text. */
export const KYC_SCREENING_OUTCOMES = [
  "NO_MATCH",
  "SANCTIONS_MATCH",
  "PEP_MATCH",
  "POSSIBLE_MATCH",
] as const;
export const KYC_SCREENING_LISTS = [
  "SANCTIONS_OFAC",
  "SANCTIONS_UN",
  "SANCTIONS_EU",
  "SANCTIONS_UK",
  "SANCTIONS_OTHER",
  "PEP",
] as const;
export const KYC_SCREENING_REASON_CODES = [
  "NO_HIT",
  "FALSE_POSITIVE_CLEARED",
  "ESCALATED_FOR_REVIEW",
  "CONFIRMED_HIT",
] as const;
export interface KycScreening {
  outcome: (typeof KYC_SCREENING_OUTCOMES)[number];
  listsChecked: (typeof KYC_SCREENING_LISTS)[number][];
  reasonCodes: (typeof KYC_SCREENING_REASON_CODES)[number][];
  /** F-04B: every match in force the reviewer looked at; only with a false-positive clearance. */
  reviewedMatchIds?: string[];
}
export async function decideKyc(
  caseId: string,
  input: {
    expectedVersion: string;
    action: "APPROVE" | "REJECT" | "REQUEST_RESUBMISSION";
    internalReason: string;
    customerSafeReason: string | null;
    requiredCorrections: string[];
    /** Required to approve; optional otherwise (a match found while rejecting is recorded). */
    screening?: KycScreening;
  },
) {
  return adminClient.request(`${API}/kyc/${encodeURIComponent(caseId)}/decision`, {
    authenticated: true,
    method: "POST",
    json: input,
  });
}
/** Adds a screening result to an already approved case (cases approved before the attestation existed, or a later match). */
export async function recordKycScreening(caseId: string, screening: KycScreening) {
  return adminClient.request(`${API}/kyc/${encodeURIComponent(caseId)}/screening`, {
    authenticated: true,
    method: "POST",
    json: { screening },
  });
}
export async function downloadKycDocument(documentId: string): Promise<void> {
  const issued = object(
    await adminClient.request(`${API}/kyc/documents/${encodeURIComponent(documentId)}/access`, {
      authenticated: true,
      method: "POST",
    }),
  );
  const path = text(issued["url"]);
  if (!/^\/api\/v1\/admin\/kyc\/document-access\/[A-Za-z0-9_-]+$/.test(path)) throw invalid();
  const configured: unknown = import.meta.env["NEXT_PUBLIC_API_URL"];
  const origin = normalizeBaseUrl(typeof configured === "string" ? configured : "");
  const response = await fetch(`${origin}${path}`, { credentials: "include", cache: "no-store" });
  if (!response.ok)
    throw new AdminApiError(response.status, undefined, "Secure document access failed.");
  const blob = await response.blob();
  const href = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = href;
    link.download = `kyc-${documentId}`;
    link.click();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(href), 60_000);
  }
}

export interface FundedAccount {
  fundedAccountId: string;
  userId: string;
  publicAccountId: string;
  status: string;
  originalFundedSize: string;
  balance: string | null;
  equity: string | null;
  staticFloor: string | null;
  inactivityDeadlineAt: string | null;
  version: string;
}
export async function fundedAccounts(signal?: AbortSignal): Promise<FundedAccount[]> {
  return list(
    await adminClient.request(`${API}/funded`, { authenticated: true, signal }),
    (item) => {
      const row = object(item);
      return {
        fundedAccountId: text(row["fundedAccountId"]),
        userId: text(row["userId"]),
        publicAccountId: text(row["publicAccountId"]),
        status: text(row["status"]),
        originalFundedSize: text(row["originalFundedSize"]),
        balance: optionalText(row["balance"]),
        equity: optionalText(row["equity"]),
        staticFloor: optionalText(row["staticFloor"]),
        inactivityDeadlineAt: optionalText(row["inactivityDeadlineAt"]),
        version: text(row["version"]),
      };
    },
  );
}
export async function activateFunded(id: string, reason: string) {
  return adminClient.request(`${API}/funded/${encodeURIComponent(id)}/activate`, {
    authenticated: true,
    method: "POST",
    json: { reason },
  });
}

export interface AdminPayout {
  id: string;
  publicPayoutId: string;
  userId: string;
  fundedAccountId: string;
  status: string;
  requestedGrossAmount: string;
  requestedAt: string;
  version: string;
  splitTraderPct: string;
  /** USDT or BTC (D-05). */
  asset: string;
  /** Canonical network, e.g. TRON_TRC20, ETHEREUM_ERC20, BSC_BEP20, BITCOIN_MAINNET. */
  network: string;
  /** What the trader is owed after the split; a USDT payout must send exactly this (D-48). */
  traderNetAmount: string | null;
  /**
   * Server settlement facts of the payout's funded account (authoritative PAID count and mode);
   * null when the API did not provide them. Never derived from the loaded page.
   */
  settlement: AdminPayoutSettlementFacts | null;
}
function settlementFacts(row: RecordValue): AdminPayoutSettlementFacts | null {
  if (!("paidPayoutCount" in row)) return null;
  const parsed = adminPayoutSettlementFactsSchema.safeParse({
    paidPayoutCount: row["paidPayoutCount"],
    settlementMode: row["settlementMode"],
    requestSettlementMode: row["requestSettlementMode"],
  });
  if (!parsed.success) throw invalid();
  return parsed.data;
}
export async function payoutQueue(signal?: AbortSignal): Promise<AdminPayout[]> {
  return list(
    await adminClient.request(`${API}/payouts`, { authenticated: true, signal }),
    (item) => {
      const row = object(item);
      return {
        id: text(row["id"]),
        publicPayoutId: text(row["publicPayoutId"]),
        userId: text(row["userId"]),
        fundedAccountId: text(row["fundedAccountId"]),
        status: text(row["status"]),
        requestedGrossAmount: text(row["requestedGrossAmount"]),
        requestedAt: text(row["requestedAt"]),
        version: text(row["version"]),
        splitTraderPct: text(row["splitTraderPct"]),
        asset: text(row["asset"]),
        network: text(row["network"]),
        traderNetAmount: optionalText(row["traderNetAmount"]),
        settlement: settlementFacts(row),
      };
    },
  );
}
export async function reauthenticatePayout(
  scope: "PAYOUT_PROVIDER_SEND" | "PAYOUT_MARK_PAID",
  password: string,
  totpCode: string,
): Promise<string> {
  const value = object(
    await adminClient.request(`${API}/auth/reauth`, {
      authenticated: true,
      method: "POST",
      json: { scope, password, totpCode },
    }),
  );
  if (value["reauthenticated"] !== true || value["scope"] !== scope) throw invalid();
  return text(value["proof"]);
}
export async function transitionPayout(
  id: string,
  expectedVersion: string,
  action: "START_REVIEW" | "APPROVE" | "REJECT" | "CANCEL" | "MARK_PROCESSING",
  reason: string,
  proof?: string,
) {
  return adminClient.request(`${API}/payouts/${encodeURIComponent(id)}/transition`, {
    authenticated: true,
    method: "POST",
    json: { expectedVersion, action, reason },
    ...(proof === undefined ? {} : { headers: { "x-admin-reauth-proof": proof } }),
  });
}
export async function markPayoutPaid(
  id: string,
  input: {
    expectedVersion: string;
    provider: string;
    providerReference: string;
    providerIdempotencyKey: string;
    assetQuantity: string;
    /** D-48: required for BTC payouts (audit evidence), refused for USDT. */
    btcUsdRate?: string;
  },
  proof: string,
) {
  return adminClient.request(`${API}/payouts/${encodeURIComponent(id)}/paid`, {
    authenticated: true,
    method: "POST",
    json: input,
    headers: { "x-admin-reauth-proof": proof },
  });
}

export interface PayoutReconciliation {
  payoutId: string;
  transferId: string;
  /** PENDING | MATCHED | RECONCILIATION_MISMATCH | SOURCE_UNAVAILABLE (separate from the payout status). */
  reconciliationStatus: string;
  /** Stable reason codes and chain facts only; no addresses or secrets. */
  evidence: RecordValue;
  attempts: number;
  nextAttemptAt: string | null;
  reconciledAt: string | null;
  markedPaidByAdminId: string | null;
  providerReference: string | null;
  asset: string;
  network: string;
  assetQuantity: string;
  btcUsdRate: string | null;
  markedPaidAt: string;
}
/** P-02: the on-chain check of every payout an admin marked paid, newest first. */
export async function payoutReconciliationList(
  signal?: AbortSignal,
): Promise<PayoutReconciliation[]> {
  return list(
    await adminClient.request(`${API}/payouts/reconciliation`, { authenticated: true, signal }),
    (item) => {
      const row = object(item);
      return {
        payoutId: text(row["payoutId"]),
        transferId: text(row["transferId"]),
        reconciliationStatus: text(row["reconciliationStatus"]),
        evidence: object(row["evidence"]),
        attempts: number(row["attempts"]),
        nextAttemptAt: optionalText(row["nextAttemptAt"]),
        reconciledAt: optionalText(row["reconciledAt"]),
        markedPaidByAdminId: optionalText(row["markedPaidByAdminId"]),
        providerReference: optionalText(row["providerReference"]),
        asset: text(row["asset"]),
        network: text(row["network"]),
        assetQuantity: text(row["assetQuantity"]),
        btcUsdRate: optionalText(row["btcUsdRate"]),
        markedPaidAt: text(row["markedPaidAt"]),
      };
    },
  );
}
export async function manualInventoryFulfill(paymentId: string, reason: string) {
  return adminClient.request(
    `${API}/payments/${encodeURIComponent(paymentId)}/manual-inventory-fulfill`,
    { authenticated: true, method: "POST", json: { reason } },
  );
}

export interface BundleOrder {
  id: string;
  publicOrderId: string;
  userId: string;
  status: string;
  checkoutStatus: string;
  finalAmount: string;
  quantity: number;
  createdAt: string;
  completedAt: string | null;
  publicPaymentId: string | null;
  paymentStatus: string | null;
  reservationId: string | null;
  reservationExpiresAt: string | null;
  items: {
    index: number;
    challengeProductId: string;
    modelName: string | null;
    accountSize: string;
    unitFinalAmount: string;
    status: string;
    challengeId: string | null;
  }[];
}
export async function bundleOrders(signal?: AbortSignal): Promise<BundleOrder[]> {
  return list(
    await adminClient.request(`${API}/bundles`, { authenticated: true, signal }),
    (item) => {
      const row = object(item);
      return {
        id: text(row["id"]),
        publicOrderId: text(row["publicOrderId"]),
        userId: text(row["userId"]),
        status: text(row["status"]),
        checkoutStatus: text(row["checkoutStatus"]),
        finalAmount: text(row["finalAmount"]),
        quantity: number(row["quantity"]),
        createdAt: text(row["createdAt"]),
        completedAt: optionalText(row["completedAt"]),
        publicPaymentId: optionalText(row["publicPaymentId"]),
        paymentStatus: optionalText(row["paymentStatus"]),
        reservationId: optionalText(row["reservationId"]),
        reservationExpiresAt: optionalText(row["reservationExpiresAt"]),
        items: list(row["items"], (value) => {
          const line = object(value);
          return {
            index: number(line["index"]),
            challengeProductId: text(line["challengeProductId"]),
            modelName: optionalText(line["modelName"]),
            accountSize: text(line["accountSize"]),
            unitFinalAmount: text(line["unitFinalAmount"]),
            status: text(line["status"]),
            challengeId: optionalText(line["challengeId"]),
          };
        }),
      };
    },
  );
}

export type ChallengeReviewDecision = "APPROVE" | "HOLD" | "REJECT";
export interface ChallengeReviewRow {
  attemptId: string;
  challengeId: string;
  publicAccountId: string;
  challengeType: string;
  accountSize: string;
  userId: string;
  traderName: string | null;
  traderEmail: string;
  status: string;
  requestedAt: string;
  totalNetProfit: string | null;
  profitTargetPct: string | null;
  consistencyPct: string | null;
  settledBalance: string | null;
}
export interface ChallengeReviewPage {
  items: ChallengeReviewRow[];
  pagination: { limit: number; offset: number; hasMore: boolean };
}
export interface ChallengeReviewDetail extends ChallengeReviewRow {
  version: string;
  trader: { userId: string; name: string | null; email: string };
  eligibilitySnapshot: Record<string, unknown>;
  reviewHistory: {
    reviewId: string;
    decision: string;
    adminId: string;
    reason: string;
    notes: string | null;
    createdAt: string;
  }[];
}
function parseChallengeReviewRow(value: unknown): ChallengeReviewRow {
  const row = object(value);
  return {
    attemptId: text(row["attemptId"]),
    challengeId: text(row["challengeId"]),
    publicAccountId: text(row["publicAccountId"]),
    challengeType: text(row["challengeType"]),
    accountSize: text(row["accountSize"]),
    userId: text(row["userId"]),
    traderName: optionalText(row["traderName"]),
    traderEmail: text(row["traderEmail"]),
    status: text(row["status"]),
    requestedAt: text(row["requestedAt"]),
    totalNetProfit: optionalText(row["totalNetProfit"]),
    profitTargetPct: optionalText(row["profitTargetPct"]),
    consistencyPct: optionalText(row["consistencyPct"]),
    settledBalance: optionalText(row["settledBalance"]),
  };
}
export async function listChallengeReviews(
  filters: {
    status?: "PENDING_ADMIN_REVIEW" | "HELD";
    search?: string;
    limit: number;
    offset: number;
  },
  signal?: AbortSignal,
): Promise<ChallengeReviewPage> {
  const query = new URLSearchParams({
    limit: String(filters.limit),
    offset: String(filters.offset),
  });
  if (filters.status) query.set("status", filters.status);
  if (filters.search) query.set("search", filters.search);
  const data = object(
    await adminClient.request(`${API}/challenge-reviews?${query}`, { authenticated: true, signal }),
  );
  const pagination = object(data["pagination"]);
  return {
    items: list(data["items"], parseChallengeReviewRow),
    pagination: {
      limit: number(pagination["limit"]),
      offset: number(pagination["offset"]),
      hasMore: boolean(pagination["hasMore"]),
    },
  };
}
export async function getChallengeReviewDetail(
  attemptId: string,
  signal?: AbortSignal,
): Promise<ChallengeReviewDetail> {
  const data = object(
    await adminClient.request(`${API}/challenge-reviews/${encodeURIComponent(attemptId)}`, {
      authenticated: true,
      signal,
    }),
  );
  const trader = object(data["trader"]);
  const snapshot = object(data["eligibilitySnapshot"]);
  // Reject numeric financial evidence instead of rendering rounded values from an invalid response.
  for (const key of [
    "startingBalance",
    "settledBalance",
    "equity",
    "totalNetProfit",
    "profitTargetPct",
    "requiredProfit",
    "highestProfitableDay",
    "consistencyPct",
    "scalpingRealizedNetProfit",
    "scalpingPct",
    "dailyReference",
    "dailyFloor",
    "highestBalance",
    "trailingFloor",
  ]) {
    if (snapshot[key] !== undefined && snapshot[key] !== null) text(snapshot[key]);
  }
  return {
    ...parseChallengeReviewRow(data),
    version: text(data["version"]),
    trader: {
      userId: text(trader["userId"]),
      name: optionalText(trader["name"]),
      email: text(trader["email"]),
    },
    eligibilitySnapshot: snapshot,
    reviewHistory: list(data["reviewHistory"], (item) => {
      const row = object(item);
      return {
        reviewId: text(row["reviewId"]),
        decision: text(row["decision"]),
        adminId: text(row["adminId"]),
        reason: text(row["reason"]),
        notes: optionalText(row["notes"]),
        createdAt: text(row["createdAt"]),
      };
    }),
  };
}
export async function submitChallengeReviewDecision(
  attemptId: string,
  input: {
    decision: ChallengeReviewDecision;
    reason: string;
    notes?: string;
    idempotencyKey: string;
  },
) {
  return adminClient.request(`${API}/challenge-reviews/${encodeURIComponent(attemptId)}/decision`, {
    method: "POST",
    authenticated: true,
    json: input,
  });
}
