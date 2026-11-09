import {
  accountLifecycleBatchSchema,
  type AccountLifecycleBatch,
} from "@propfirm/contracts/account-lifecycle";
import { createPublicApiClient } from "./api-client";
export async function readAccountLifecycles(
  accountIds: readonly string[],
  signal: AbortSignal,
): Promise<AccountLifecycleBatch> {
  const query = new URLSearchParams();
  for (const id of accountIds) query.append("accountId", id);
  const response = await createPublicApiClient().request<{ data: unknown }>(
    `/api/v1/trading/account-lifecycles?${query.toString()}`,
    { signal },
  );
  const batch = accountLifecycleBatchSchema.parse(response.data);
  if (
    batch.accounts.length !== accountIds.length ||
    new Set(batch.accounts.map((a) => a.publicAccountId)).size !== accountIds.length ||
    batch.accounts.some((a) => !accountIds.includes(a.publicAccountId))
  )
    throw new Error("ACCOUNT_LIFECYCLE_RESPONSE_INVALID");
  return batch;
}
