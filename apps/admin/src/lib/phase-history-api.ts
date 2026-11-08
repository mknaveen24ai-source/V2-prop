import {
  adminEvaluationJourneySchema,
  adminPhaseWorkspaceSchema,
  adminReviewDecisionRequestSchema,
  adminReviewDecisionResultSchema,
  adminReviewDetailSchema,
  adminReviewQueueSchema,
  adminTradeHistoryPageSchema,
  boundaryDayListSchema,
  boundaryDayReleaseRequestSchema,
  boundaryDayReleaseResultSchema,
  qualificationResolveRequestSchema,
  qualificationResolveResultSchema,
  type AdminEvaluationJourney,
  type AdminPhaseWorkspace,
  type AdminReviewDecisionRequest,
  type AdminReviewDecisionResult,
  type AdminReviewDetail,
  type AdminReviewQueue,
  type AdminTradeHistoryPage,
  type BoundaryDayList,
  type BoundaryDayReleaseRequest,
  type BoundaryDayReleaseResult,
  type QualificationResolveRequest,
  type QualificationResolveResult,
} from "@propfirm/contracts/admin-operations";
import { accountLifecycleResultSchema } from "@propfirm/contracts/account-lifecycle";
import type { AccountLifecycleResult } from "@propfirm/contracts/account-lifecycle";
import { adminClient, AdminApiError } from "./api-client";

const API = "/api/v1/admin";

/**
 * Admin clients of the Phase 8 read and guarded-action surface (design 4.2, 5, 7). Every response is
 * parsed with the frozen strict contract, so an invalid, numeric-money or unknown-key payload is
 * refused instead of rendered. Request bodies are parsed with the contract request schemas first:
 * a browser can never send a server-derivable number.
 */

function parseResponse<T>(
  schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false } },
  value: unknown,
  name: string,
): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new AdminApiError(200, "INVALID_RESPONSE", `The service returned invalid ${name} data.`);
  return result.data;
}

function parseRequest<T>(
  schema: {
    safeParse: (value: unknown) => { success: true; data: T } | { success: false };
  },
  value: unknown,
  name: string,
): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new AdminApiError(0, "REQUEST_INVALID", `The ${name} request is incomplete or invalid.`);
  return result.data;
}

const seg = (value: string) => encodeURIComponent(value);

/** Money and ratio evidence is an exact string; a JSON number would be rounded, so it is refused. */
const EVIDENCE_TEXT_KEYS = [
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
] as const;

function assertTextEvidence(snapshot: Readonly<Record<string, unknown>>, name: string): void {
  for (const key of EVIDENCE_TEXT_KEYS) {
    const value = snapshot[key];
    if (value !== undefined && value !== null && typeof value !== "string")
      throw new AdminApiError(
        200,
        "INVALID_RESPONSE",
        `The service returned invalid ${name} data.`,
      );
  }
}

// ------------------------------------------------------------------------------------ journey

export async function getEvaluationJourney(
  traderId: string,
  challengeId: string,
  signal?: AbortSignal,
): Promise<AdminEvaluationJourney> {
  return parseResponse(
    adminEvaluationJourneySchema,
    await adminClient.request(`${API}/traders/${seg(traderId)}/evaluations/${seg(challengeId)}`, {
      authenticated: true,
      signal,
    }),
    "evaluation journey",
  );
}

export async function getPhaseWorkspace(
  traderId: string,
  challengeId: string,
  phaseNumber: number,
  attemptId: string,
  signal?: AbortSignal,
): Promise<AdminPhaseWorkspace> {
  const workspace = parseResponse(
    adminPhaseWorkspaceSchema,
    await adminClient.request(
      `${API}/traders/${seg(traderId)}/evaluations/${seg(challengeId)}/phases/${seg(
        String(phaseNumber),
      )}/attempts/${seg(attemptId)}`,
      { authenticated: true, signal },
    ),
    "phase workspace",
  );
  if (workspace.review) assertTextEvidence(workspace.review.eligibilitySnapshot, "phase workspace");
  return workspace;
}

// ------------------------------------------------------------------------------ trade history

/** URL-preserved filters of the Trades views; every key is optional and bounded by the contract. */
export const TRADE_FILTER_KEYS = [
  "plan",
  "phaseNumber",
  "attemptId",
  "accountId",
  "symbol",
  "side",
  "orderStatus",
  "positionStatus",
  "executionType",
  "closeReason",
  "from",
  "to",
] as const;
export type TradeFilterKey = (typeof TRADE_FILTER_KEYS)[number];
export type TradeFilters = Partial<Record<TradeFilterKey, string>>;

export type TradeScope =
  | { readonly kind: "TRADER"; readonly id: string }
  | { readonly kind: "ACCOUNT"; readonly id: string };

export function tradeHistoryPath(scope: TradeScope): string {
  return scope.kind === "TRADER"
    ? `${API}/traders/${seg(scope.id)}/trade-history`
    : `${API}/accounts/${seg(scope.id)}/trade-history`;
}

export function tradeHistoryQuery(
  filters: TradeFilters,
  cursor: string | null,
  limit: number,
): URLSearchParams {
  const query = new URLSearchParams();
  for (const key of TRADE_FILTER_KEYS) {
    const value = filters[key]?.trim();
    if (value) query.set(key, value);
  }
  query.set("limit", String(limit));
  if (cursor) query.set("cursor", cursor);
  return query;
}

export async function listTradeHistory(
  scope: TradeScope,
  filters: TradeFilters,
  cursor: string | null,
  limit: number,
  signal?: AbortSignal,
): Promise<AdminTradeHistoryPage> {
  const page = parseResponse(
    adminTradeHistoryPageSchema,
    await adminClient.request(
      `${tradeHistoryPath(scope)}?${tradeHistoryQuery(filters, cursor, limit)}`,
      { authenticated: true, signal },
    ),
    "trade history",
  );
  if (page.scope.kind !== scope.kind)
    throw new AdminApiError(200, "INVALID_RESPONSE", "The service returned another trade scope.");
  return page;
}

// ----------------------------------------------------------------------------------- reviews

export interface ReviewQueueFilters {
  status?: string;
  plan?: string;
  phaseNumber?: string;
  traderId?: string;
  challengeId?: string;
  search?: string;
  limit: number;
  offset: number;
}

export async function listReviewQueue(
  filters: ReviewQueueFilters,
  signal?: AbortSignal,
): Promise<AdminReviewQueue> {
  const query = new URLSearchParams({
    limit: String(filters.limit),
    offset: String(filters.offset),
  });
  for (const key of [
    "status",
    "plan",
    "phaseNumber",
    "traderId",
    "challengeId",
    "search",
  ] as const) {
    const value = filters[key]?.trim();
    if (value) query.set(key, value);
  }
  return parseResponse(
    adminReviewQueueSchema,
    await adminClient.request(`${API}/challenge-reviews?${query}`, { authenticated: true, signal }),
    "review queue",
  );
}

export async function getReviewDetail(
  attemptId: string,
  signal?: AbortSignal,
): Promise<AdminReviewDetail> {
  const detail = parseResponse(
    adminReviewDetailSchema,
    await adminClient.request(`${API}/challenge-reviews/${seg(attemptId)}`, {
      authenticated: true,
      signal,
    }),
    "review detail",
  );
  assertTextEvidence(detail.eligibilitySnapshot, "review detail");
  return detail;
}

export async function submitReviewDecision(
  attemptId: string,
  body: AdminReviewDecisionRequest,
): Promise<AdminReviewDecisionResult> {
  const json = parseRequest(adminReviewDecisionRequestSchema, body, "review decision");
  return parseResponse(
    adminReviewDecisionResultSchema,
    await adminClient.request(`${API}/challenge-reviews/${seg(attemptId)}/decision`, {
      method: "POST",
      authenticated: true,
      json,
    }),
    "review decision",
  );
}

export async function resolveQualification(
  attemptId: string,
  body: QualificationResolveRequest,
  reauthProof: string,
): Promise<QualificationResolveResult> {
  const json = parseRequest(qualificationResolveRequestSchema, body, "qualification resolution");
  return parseResponse(
    qualificationResolveResultSchema,
    await adminClient.request(`${API}/challenge-reviews/${seg(attemptId)}/reconciliation/resolve`, {
      method: "POST",
      authenticated: true,
      json,
      headers: { "x-admin-reauth-proof": reauthProof, "idempotency-key": json.idempotencyKey },
    }),
    "qualification resolution",
  );
}

// --------------------------------------------------------------------- account lifecycle/release

export async function getAdminAccountLifecycle(
  accountId: string,
  signal?: AbortSignal,
): Promise<AccountLifecycleResult> {
  return parseResponse(
    accountLifecycleResultSchema,
    await adminClient.request(`${API}/accounts/${seg(accountId)}/lifecycle`, {
      authenticated: true,
      signal,
    }),
    "account lifecycle",
  );
}

/** Durable boundary-day evidence of an account (capture and fence ids come from this read). */
export async function getBoundaryDays(
  accountId: string,
  signal?: AbortSignal,
): Promise<BoundaryDayList> {
  return parseResponse(
    boundaryDayListSchema,
    await adminClient.request(`${API}/accounts/${seg(accountId)}/boundary-days`, {
      authenticated: true,
      signal,
    }),
    "boundary days",
  );
}

export async function releaseBoundaryDay(
  accountId: string,
  day: string,
  body: BoundaryDayReleaseRequest,
  reauthProof: string,
): Promise<BoundaryDayReleaseResult> {
  const json = parseRequest(boundaryDayReleaseRequestSchema, body, "boundary-day release");
  return parseResponse(
    boundaryDayReleaseResultSchema,
    await adminClient.request(
      `${API}/accounts/${seg(accountId)}/boundary-days/${seg(day)}/release`,
      {
        method: "POST",
        authenticated: true,
        json,
        headers: { "x-admin-reauth-proof": reauthProof },
      },
    ),
    "boundary-day release",
  );
}

// -------------------------------------------------------------------------- shared presentation

/** Distinguishes the stale / forbidden / conflict / unavailable failure states of a fetch or action. */
export type FailureKind =
  "FORBIDDEN" | "STALE" | "CONFLICT" | "NOT_FOUND" | "INVALID" | "UNAVAILABLE" | "OTHER";

export function failureKind(error: unknown): FailureKind {
  if (!(error instanceof AdminApiError)) return "OTHER";
  if (error.status === 403) return "FORBIDDEN";
  if (error.status === 404) return "NOT_FOUND";
  if (error.status === 409) {
    return error.code !== undefined && /STALE|VERSION|FENCE/.test(error.code)
      ? "STALE"
      : "CONFLICT";
  }
  if (error.code === "INVALID_RESPONSE" || error.code === "REQUEST_INVALID") return "INVALID";
  if (error.status === 0 || error.status >= 500) return "UNAVAILABLE";
  return "OTHER";
}

export const FAILURE_LABEL: Record<FailureKind, string> = {
  FORBIDDEN: "Not permitted",
  STALE: "Stale version",
  CONFLICT: "Conflict",
  NOT_FOUND: "Not found",
  INVALID: "Invalid data",
  UNAVAILABLE: "Unavailable",
  OTHER: "Not completed",
};

/** A failure whose outcome is unknown: the same key and body may be retried unchanged. */
export function isRetryableFailure(error: unknown): boolean {
  return failureKind(error) === "UNAVAILABLE";
}
