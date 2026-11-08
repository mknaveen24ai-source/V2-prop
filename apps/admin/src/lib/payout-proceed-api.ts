import {
  payoutProceedPreviewSchema,
  payoutProceedRequestSchema,
  payoutProceedResultSchema,
  type PayoutProceedBlockerCode,
  type PayoutProceedPreview,
  type PayoutProceedRequest,
  type PayoutProceedResult,
} from "@propfirm/contracts/rolling-billing";
import { adminRollingActionLive } from "./billing-capabilities-api";
import { adminClient, AdminApiError } from "./api-client";

const API = "/api/v1/admin/payouts";

function parse<T>(
  schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false } },
  value: unknown,
  name: string,
): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new AdminApiError(200, "INVALID_RESPONSE", `The service returned invalid ${name} data.`);
  return result.data;
}

/** Shown when the server capability read does not say Proceed is live. Nothing was sent. */
export const PROCEED_NOT_LIVE_TEXT =
  "Proceed is available after rolling billing goes live. Nothing was authorized.";

export async function getProceedPreview(
  payoutId: string,
  signal?: AbortSignal,
): Promise<PayoutProceedPreview> {
  return parse(
    payoutProceedPreviewSchema,
    await adminClient.request(`${API}/${encodeURIComponent(payoutId)}/proceed-preview`, {
      authenticated: true,
      signal,
    }),
    "Proceed preview",
  );
}

/** The only Proceed authority: an explicit, audited, reauthenticated, version-fenced command. */
export async function proceedPayout(
  payoutId: string,
  body: PayoutProceedRequest,
  reauthProof: string,
  idempotencyKey: string,
): Promise<PayoutProceedResult> {
  const json = payoutProceedRequestSchema.safeParse(body);
  if (!json.success)
    throw new AdminApiError(0, "REQUEST_INVALID", "The Proceed request is incomplete or invalid.");
  // Phase 9: Proceed is sent only while the server capability read says it is live (fail closed).
  if (!(await adminRollingActionLive("payoutProceed")))
    throw new AdminApiError(503, "PAYOUT_PROCEED_NOT_LIVE", PROCEED_NOT_LIVE_TEXT);
  return parse(
    payoutProceedResultSchema,
    await adminClient.request(`${API}/${encodeURIComponent(payoutId)}/proceed`, {
      method: "POST",
      authenticated: true,
      json: json.data,
      headers: { "x-admin-reauth-proof": reauthProof, "idempotency-key": idempotencyKey },
    }),
    "Proceed result",
  );
}

export const PROCEED_BLOCKER_TEXT: Record<PayoutProceedBlockerCode, string> = {
  PAYOUT_PROCEED_NO_HOLD: "No Proceed hold exists for this payout.",
  PAYOUT_PROCEED_LINEAGE: "The payout does not match the account lifecycle lineage.",
  PAYOUT_PROCEED_PAYOUT_NOT_SETTLED:
    "The payout is not in a settled state (paid, rejected or cancelled).",
  PAYOUT_PROCEED_STALE_VERSION: "The payout or lifecycle version changed; refresh the evidence.",
  PAYOUT_PROCEED_RECONCILIATION_PENDING: "The on-chain transfer reconciliation is not complete.",
  PAYOUT_PROCEED_LIFECYCLE_NOT_OPEN: "The account lifecycle is not open.",
  PAYOUT_PROCEED_SUBSCRIPTION_NOT_ACTIVE: "The account subscription is not active.",
  PAYOUT_PROCEED_LIQUIDATION_PENDING: "A liquidation is still pending.",
  PAYOUT_PROCEED_EXPOSURE: "Open positions or working orders remain.",
  PAYOUT_PROCEED_OTHER_HOLD: "Another lifecycle hold is still active.",
  PAYOUT_PROCEED_ACCOUNT_STATE: "The trading or Funded account state does not allow release.",
};
