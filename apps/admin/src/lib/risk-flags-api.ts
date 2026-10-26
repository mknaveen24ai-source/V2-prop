import { adminClient, AdminApiError } from "./api-client";

type Data = Record<string, unknown>;
const API = "/api/v1/admin";

/** Mirrors `RISK_FLAG_TYPES` in `@propfirm/database`; the service owns the list. */
export const RISK_FLAG_TYPES = [
  "IDENTITY_LINK",
  "LINKED_CAPITAL_LIMIT",
  "OWN_ACCOUNT_HEDGING",
  "CROSS_ACCOUNT_HEDGING",
  "CROSS_ACCOUNT_COPY",
  "PAYOUT_RECONCILIATION_MISMATCH",
] as const;
export type RiskFlagType = (typeof RISK_FLAG_TYPES)[number];
export type RiskFlagStatus = "OPEN" | "CLEARED" | "CONFIRMED";
export type RiskFlagDecision = "CLEAR" | "CONFIRM";

export const RISK_FLAG_TYPE_LABELS: Readonly<Record<RiskFlagType, string>> = Object.freeze({
  IDENTITY_LINK: "Linked identities",
  LINKED_CAPITAL_LIMIT: "Linked funded capital over the limit",
  OWN_ACCOUNT_HEDGING: "Hedging across the trader's own accounts",
  CROSS_ACCOUNT_HEDGING: "Hedging against another trader",
  CROSS_ACCOUNT_COPY: "Copying another trader",
  PAYOUT_RECONCILIATION_MISMATCH: "Paid payout does not match the chain",
});

function invalid(): AdminApiError {
  return new AdminApiError(200, "INVALID_RESPONSE", "The service returned invalid risk flag data.");
}
function object(value: unknown): Data {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid();
  return value as Data;
}
function text(value: unknown): string {
  if (typeof value !== "string") throw invalid();
  return value;
}
function nullableText(value: unknown): string | null {
  return value === null ? null : text(value);
}
function textList(value: unknown): string[] {
  if (!Array.isArray(value)) throw invalid();
  return value.map(text);
}
function score(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 100)
    throw invalid();
  return value;
}
function flagType(value: unknown): RiskFlagType {
  const parsed = text(value);
  if (!(RISK_FLAG_TYPES as readonly string[]).includes(parsed)) throw invalid();
  return parsed as RiskFlagType;
}
function flagStatus(value: unknown): RiskFlagStatus {
  const parsed = text(value);
  if (parsed !== "OPEN" && parsed !== "CLEARED" && parsed !== "CONFIRMED") throw invalid();
  return parsed;
}
function bool(value: unknown): boolean {
  if (typeof value !== "boolean") throw invalid();
  return value;
}

export interface RiskFlag {
  id: string;
  flagType: RiskFlagType;
  detector: string;
  subjectUserId: string;
  relatedUserIds: string[];
  tradingAccountIds: string[];
  payoutId: string | null;
  score: number;
  holdsPayouts: boolean;
  status: RiskFlagStatus;
  /** An OPEN or CONFIRMED flag that holds payouts blocks them until an admin clears it. */
  currentlyHoldingPayouts: boolean;
  /** Ids, signal types and truncated hashes only; never raw personal data. */
  evidence: Data;
  evidenceSha256: string;
  detectedAt: string;
  reviewedByAdminId: string | null;
  reviewReason: string | null;
  reviewedAt: string | null;
  version: string;
}

function parseFlag(item: unknown): RiskFlag {
  const row = object(item);
  return {
    id: text(row["id"]),
    flagType: flagType(row["flagType"]),
    detector: text(row["detector"]),
    subjectUserId: text(row["subjectUserId"]),
    relatedUserIds: textList(row["relatedUserIds"]),
    tradingAccountIds: textList(row["tradingAccountIds"]),
    payoutId: nullableText(row["payoutId"]),
    score: score(row["score"]),
    holdsPayouts: bool(row["holdsPayouts"]),
    status: flagStatus(row["status"]),
    currentlyHoldingPayouts: bool(row["currentlyHoldingPayouts"]),
    evidence: object(row["evidence"]),
    evidenceSha256: text(row["evidenceSha256"]),
    detectedAt: text(row["detectedAt"]),
    reviewedByAdminId: nullableText(row["reviewedByAdminId"]),
    reviewReason: nullableText(row["reviewReason"]),
    reviewedAt: nullableText(row["reviewedAt"]),
    version: text(row["version"]),
  };
}

export interface RiskFlagFilters {
  status: RiskFlagStatus;
  flagType?: RiskFlagType | undefined;
  holdsPayouts?: boolean | undefined;
}
export interface RiskFlagPage {
  items: RiskFlag[];
  nextCursor: string | null;
}

export async function riskFlagList(
  filters: RiskFlagFilters,
  cursor?: string | null,
  signal?: AbortSignal,
): Promise<RiskFlagPage> {
  const query = new URLSearchParams({ status: filters.status, limit: "25" });
  if (filters.flagType !== undefined) query.set("flagType", filters.flagType);
  if (filters.holdsPayouts === true) query.set("holdsPayouts", "true");
  if (cursor !== undefined && cursor !== null) query.set("cursor", cursor);
  const data = object(
    await adminClient.request(`${API}/risk-flags?${query.toString()}`, {
      authenticated: true,
      signal,
    }),
  );
  if (!Array.isArray(data["items"])) throw invalid();
  return { items: data["items"].map(parseFlag), nextCursor: nullableText(data["nextCursor"]) };
}

export async function riskFlagDetail(id: string, signal?: AbortSignal): Promise<RiskFlag> {
  return parseFlag(
    await adminClient.request(`${API}/risk-flags/${encodeURIComponent(id)}`, {
      authenticated: true,
      signal,
    }),
  );
}

export interface RiskFlagReviewResult {
  flagId: string;
  status: RiskFlagStatus;
  holdReleased: boolean;
  version: string;
}

/** CLEAR releases the payout hold; CONFIRM records the violation and keeps it. Final either way. */
export async function reviewRiskFlag(
  id: string,
  input: { decision: RiskFlagDecision; reason: string; expectedVersion: string },
): Promise<RiskFlagReviewResult> {
  const data = object(
    await adminClient.request(`${API}/risk-flags/${encodeURIComponent(id)}/review`, {
      authenticated: true,
      method: "POST",
      json: input,
    }),
  );
  return {
    flagId: text(data["flagId"]),
    status: flagStatus(data["status"]),
    holdReleased: bool(data["holdReleased"]),
    version: text(data["version"]),
  };
}

export interface PayoutRiskFlags {
  userId: string;
  /** True when an open or confirmed flag currently blocks this payout. */
  holdsPayout: boolean;
  flags: RiskFlag[];
}

/** The flags that currently hold the payout's trader: shown on the payout approval screen. */
export async function payoutRiskFlags(
  payoutId: string,
  signal?: AbortSignal,
): Promise<PayoutRiskFlags> {
  const data = object(
    await adminClient.request(`${API}/payouts/${encodeURIComponent(payoutId)}/risk-flags`, {
      authenticated: true,
      signal,
    }),
  );
  if (!Array.isArray(data["flags"])) throw invalid();
  return {
    userId: text(data["userId"]),
    holdsPayout: bool(data["holdsPayout"]),
    flags: data["flags"].map(parseFlag),
  };
}
