import {
  adminAffiliateCodeListSchema,
  adminAffiliateDirectorySchema,
  adminAffiliateLedgerSchema,
  adminAffiliateProfileSchema,
  adminActivationRequestSchema,
  adminCodeCommissionSettingsSchema,
  adminCommissionOverrideRequestSchema,
  adminDisableRequestSchema,
  adminDraftReferenceRequestSchema,
  adminWithdrawalListSchema,
  affiliateCategoryPolicyDraftRequestSchema,
  affiliateCategoryPolicyOverviewSchema,
  affiliateCategoryPolicyPatchRequestSchema,
  affiliateCategoryPolicyPreviewSchema,
  affiliateCategoryPolicyVersionSchema,
  affiliateDiscountDraftPatchRequestSchema,
  affiliateDiscountDraftRequestSchema,
  affiliateDiscountPreviewSchema,
  affiliateDiscountVersionListSchema,
  affiliateDiscountVersionSchema,
  affiliateOverrideVersionSchema,
  affiliateWithdrawalAttemptListSchema,
  type AdminActivationRequest,
  type AdminAffiliateCode,
  type AdminAffiliateDirectoryEntry,
  type AdminAffiliateLedger,
  type AdminAffiliateProfile,
  type AdminCodeCommissionSettings,
  type AdminCommissionOverrideRequest,
  type AffiliateCategoryPolicyDraftRequest,
  type AffiliateCategoryPolicyPatchRequest,
  type AffiliateCategoryPolicyPreview,
  type AffiliateCategoryPolicyVersion,
  type AffiliateDiscountDraftPatchRequest,
  type AffiliateDiscountDraftRequest,
  type AffiliateDiscountPreview,
  type AffiliateDiscountVersion,
  type AffiliateOverrideVersion,
  type AffiliateWithdrawalAttemptView,
} from "@propfirm/contracts/admin-operations";
import {
  type AffiliateWithdrawalStatus,
  type AffiliateWithdrawalView,
} from "@propfirm/contracts/rolling-billing";
import { adminClient, AdminApiError } from "./api-client";

const API = "/api/v1/admin";

type Schema<T> = {
  safeParse: (value: unknown) => { success: true; data: T } | { success: false };
};

function parse<T>(schema: Schema<T>, value: unknown, name: string): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new AdminApiError(200, "INVALID_RESPONSE", `The service returned invalid ${name} data.`);
  return result.data;
}

function requestBody<T>(schema: Schema<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new AdminApiError(0, "REQUEST_INVALID", "The request is incomplete or invalid.");
  return result.data;
}

async function get<T>(
  path: string,
  schema: Schema<T>,
  name: string,
  signal?: AbortSignal,
): Promise<T> {
  return parse(
    schema,
    await adminClient.request(`${API}${path}`, { authenticated: true, signal }),
    name,
  );
}

async function send<T>(
  method: "POST" | "PUT" | "PATCH",
  path: string,
  json: unknown,
  schema: Schema<T>,
  name: string,
  headers: Record<string, string>,
): Promise<T> {
  return parse(
    schema,
    await adminClient.request(`${API}${path}`, { method, authenticated: true, json, headers }),
    name,
  );
}

const enc = encodeURIComponent;

// --------------------------------------------------------------------------------------- reauth

export type AffiliateReauthScope =
  | "AFFILIATE_COMMISSION_CHANGE"
  | "AFFILIATE_DISCOUNT_CHANGE"
  | "AFFILIATE_CATEGORY_POLICY_ACTIVATE";

/** A scoped, single-use proof; the password and code are never stored. */
export async function reauthenticateAffiliate(
  scope: AffiliateReauthScope,
  password: string,
  totpCode: string,
): Promise<string> {
  const row: unknown = await adminClient.request(`${API}/auth/reauth`, {
    method: "POST",
    authenticated: true,
    json: { scope, password, totpCode },
  });
  const value = typeof row === "object" && row !== null ? (row as Record<string, unknown>) : {};
  if (value["reauthenticated"] !== true || value["scope"] !== scope)
    throw new AdminApiError(200, "INVALID_RESPONSE", "The reauthentication was not confirmed.");
  const proof = value["proof"];
  if (typeof proof !== "string" || proof.length === 0)
    throw new AdminApiError(200, "INVALID_RESPONSE", "The reauthentication proof is missing.");
  return proof;
}

// -------------------------------------------------------------------------------------- directory

export const affiliateDirectory = (
  limit: number,
  signal?: AbortSignal,
): Promise<AdminAffiliateDirectoryEntry[]> =>
  get(`/affiliates?limit=${limit}`, adminAffiliateDirectorySchema, "affiliate directory", signal);

export const affiliateCodes = (
  limit: number,
  signal?: AbortSignal,
): Promise<AdminAffiliateCode[]> =>
  get(`/affiliates/codes?limit=${limit}`, adminAffiliateCodeListSchema, "affiliate code", signal);

export const affiliateProfile = (
  affiliateId: string,
  signal?: AbortSignal,
): Promise<AdminAffiliateProfile> =>
  get(`/affiliates/${enc(affiliateId)}`, adminAffiliateProfileSchema, "affiliate profile", signal);

/** `GET /admin/affiliates/:id/ledger`; `cursor` is the previous page's opaque `nextCursor`. */
export const affiliateLedger = (
  affiliateId: string,
  signal?: AbortSignal,
  cursor?: string,
): Promise<AdminAffiliateLedger> =>
  get(
    `/affiliates/${enc(affiliateId)}/ledger${cursor === undefined ? "" : `?cursor=${enc(cursor)}`}`,
    adminAffiliateLedgerSchema,
    "affiliate ledger",
    signal,
  );

// ------------------------------------------------------------------------------------ commission

export const commissionSettings = (
  codeId: string,
  signal?: AbortSignal,
): Promise<AdminCodeCommissionSettings> =>
  get(
    `/affiliates/codes/${enc(codeId)}/commission-settings`,
    adminCodeCommissionSettingsSchema,
    "commission settings",
    signal,
  );

export function setCommissionOverride(
  codeId: string,
  body: AdminCommissionOverrideRequest,
  proof: string,
  idempotencyKey: string,
): Promise<AffiliateOverrideVersion> {
  return send(
    "PUT",
    `/affiliates/codes/${enc(codeId)}/commission-settings`,
    requestBody(adminCommissionOverrideRequestSchema, body),
    affiliateOverrideVersionSchema,
    "commission override",
    { "x-admin-reauth-proof": proof, "idempotency-key": idempotencyKey },
  );
}

// ----------------------------------------------------------------------------- D10 discounts

const discountBase = (codeId: string | null) =>
  codeId === null ? "/affiliate-discounts" : `/affiliates/codes/${enc(codeId)}/discount-settings`;

export const discountVersions = (
  codeId: string | null,
  signal?: AbortSignal,
): Promise<AffiliateDiscountVersion[]> =>
  get(discountBase(codeId), affiliateDiscountVersionListSchema, "discount version", signal);

export function createDiscountDraft(
  codeId: string | null,
  body: AffiliateDiscountDraftRequest,
  idempotencyKey: string,
): Promise<AffiliateDiscountVersion> {
  return send(
    "POST",
    `${discountBase(codeId)}/drafts`,
    requestBody(affiliateDiscountDraftRequestSchema, body),
    affiliateDiscountVersionSchema,
    "discount draft",
    { "idempotency-key": idempotencyKey },
  );
}

export function updateDiscountDraft(
  codeId: string | null,
  id: string,
  body: AffiliateDiscountDraftPatchRequest,
  idempotencyKey: string,
): Promise<AffiliateDiscountVersion> {
  return send(
    "PATCH",
    `${discountBase(codeId)}/drafts/${enc(id)}`,
    requestBody(affiliateDiscountDraftPatchRequestSchema, body),
    affiliateDiscountVersionSchema,
    "discount draft",
    { "idempotency-key": idempotencyKey },
  );
}

export async function previewDiscount(
  codeId: string | null,
  id: string,
): Promise<AffiliateDiscountPreview> {
  return parse(
    affiliateDiscountPreviewSchema,
    await adminClient.request(`${API}${discountBase(codeId)}/preview`, {
      method: "POST",
      authenticated: true,
      json: requestBody(adminDraftReferenceRequestSchema, { id }),
    }),
    "discount preview",
  );
}

export function activateDiscount(
  codeId: string | null,
  id: string,
  body: AdminActivationRequest,
  proof: string,
  idempotencyKey: string,
): Promise<AffiliateDiscountVersion> {
  return send(
    "POST",
    `${discountBase(codeId)}/${enc(id)}/activate`,
    requestBody(adminActivationRequestSchema, body),
    affiliateDiscountVersionSchema,
    "discount activation",
    { "x-admin-reauth-proof": proof, "idempotency-key": idempotencyKey },
  );
}

export function disableDiscount(
  codeId: string | null,
  id: string,
  reason: string,
  proof: string,
  idempotencyKey: string,
): Promise<AffiliateDiscountVersion> {
  return send(
    "POST",
    `${discountBase(codeId)}/${enc(id)}/disable`,
    requestBody(adminDisableRequestSchema, { reason }),
    affiliateDiscountVersionSchema,
    "discount disable",
    { "x-admin-reauth-proof": proof, "idempotency-key": idempotencyKey },
  );
}

// ------------------------------------------------------------------------------- D18 category policy

export const categoryPolicyOverview = (signal?: AbortSignal) =>
  get(
    "/affiliates/category-policy",
    affiliateCategoryPolicyOverviewSchema,
    "category policy",
    signal,
  );

export function createPolicyDraft(
  body: AffiliateCategoryPolicyDraftRequest,
  idempotencyKey: string,
): Promise<AffiliateCategoryPolicyVersion> {
  return send(
    "POST",
    "/affiliates/category-policy/drafts",
    requestBody(affiliateCategoryPolicyDraftRequestSchema, body),
    affiliateCategoryPolicyVersionSchema,
    "category policy draft",
    { "idempotency-key": idempotencyKey },
  );
}

export function updatePolicyDraft(
  id: string,
  body: AffiliateCategoryPolicyPatchRequest,
  idempotencyKey: string,
): Promise<AffiliateCategoryPolicyVersion> {
  return send(
    "PATCH",
    `/affiliates/category-policy/drafts/${enc(id)}`,
    requestBody(affiliateCategoryPolicyPatchRequestSchema, body),
    affiliateCategoryPolicyVersionSchema,
    "category policy draft",
    { "idempotency-key": idempotencyKey },
  );
}

export async function previewPolicy(id: string): Promise<AffiliateCategoryPolicyPreview> {
  return parse(
    affiliateCategoryPolicyPreviewSchema,
    await adminClient.request(`${API}/affiliates/category-policy/preview`, {
      method: "POST",
      authenticated: true,
      json: requestBody(adminDraftReferenceRequestSchema, { id }),
    }),
    "category policy preview",
  );
}

export function activatePolicy(
  id: string,
  body: AdminActivationRequest,
  proof: string,
  idempotencyKey: string,
): Promise<AffiliateCategoryPolicyVersion> {
  return send(
    "POST",
    `/affiliates/category-policy/${enc(id)}/activate`,
    requestBody(adminActivationRequestSchema, body),
    affiliateCategoryPolicyVersionSchema,
    "category policy activation",
    { "x-admin-reauth-proof": proof, "idempotency-key": idempotencyKey },
  );
}

// ------------------------------------------------------------------------------------ withdrawals
// Read only. Decisions and attempt recording are staged until Phase 9; there is no sender here and
// nothing in this module ever resubmits a transfer.

export const withdrawalQueue = (
  status: AffiliateWithdrawalStatus | undefined,
  signal?: AbortSignal,
): Promise<AffiliateWithdrawalView[]> =>
  get(
    `/affiliates/withdrawals${status === undefined ? "" : `?status=${enc(status)}`}`,
    adminWithdrawalListSchema,
    "withdrawal queue",
    signal,
  );

export const withdrawalAttempts = (
  id: string,
  signal?: AbortSignal,
): Promise<AffiliateWithdrawalAttemptView[]> =>
  get(
    `/affiliates/withdrawals/${enc(id)}/attempts`,
    affiliateWithdrawalAttemptListSchema,
    "withdrawal attempt",
    signal,
  );
