import type { BalanceMutationSourceType } from "../schema/trading/balance-mutations.js";
import type { DatabaseTransaction } from "../transactions/index.js";

/** Supply the business identity immediately before the existing account UPDATE.
 * The row trigger consumes it once and computes all monetary evidence from OLD/NEW.
 * It must use the SAME transaction/connection as the UPDATE, never a pool query.
 */
export async function setBalanceMutationSource(
  transaction: DatabaseTransaction,
  input: {
    readonly tradingAccountId: string;
    readonly sourceType: Exclude<BalanceMutationSourceType, "INITIAL_ACCOUNT">;
    readonly sourceEventId: string;
  },
): Promise<void> {
  await transaction.query("SELECT set_config('prop_venturas.balance_mutation_source', $1, true)", [
    JSON.stringify(input),
  ]);
}
