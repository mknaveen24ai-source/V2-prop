import type { DatabaseTransaction } from "../transactions/index.js";

/** Call after replay lookup, before child locks or new effects. SQL triggers are
 * the mandatory backstop for every balance, position, order and execution writer.
 * The account lock stays held until COMMIT/ROLLBACK, including while the fence waits.
 */
export async function assertAccountDayWrite(
  transaction: DatabaseTransaction,
  tradingAccountId: string,
  effectAt?: Date,
): Promise<void> {
  await transaction.query("SELECT public.assert_account_day_write($1,$2)", [
    tradingAccountId,
    effectAt ?? null,
  ]);
}

export async function beginAccountTerminalReduction(
  transaction: DatabaseTransaction,
  tradingAccountId: string,
  effectAt?: Date,
): Promise<void> {
  await transaction.query("SELECT public.begin_account_terminal_reduction($1,$2)", [
    tradingAccountId,
    effectAt ?? null,
  ]);
}

/** Competition lifecycle owns multiple accounts. Discover then acquire every
 * existing account in UUID order before parent competition/entry/breach locks. */
export async function lockCompetitionTradingAccounts(
  transaction: Pick<DatabaseTransaction, "query">,
  competitionId: string,
): Promise<readonly string[]> {
  const accounts = await transaction.query<{ trading_account_id: string }>(
    "SELECT trading_account_id FROM competition_entries WHERE competition_id=$1 ORDER BY trading_account_id",
    [competitionId],
  );
  for (const row of accounts.rows)
    await transaction.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [
      row.trading_account_id,
    ]);
  return accounts.rows.map((row) => row.trading_account_id);
}

/** Call after acquiring the parent competition lock and before dependent rows.
 * Newly committed membership must abort/retry, never acquire a late account lock
 * while the parent is held and invert an account-first breach transaction. */
export async function assertCompetitionAccountMembership(
  transaction: Pick<DatabaseTransaction, "query">,
  competitionId: string,
  lockedAccountIds: readonly string[],
): Promise<void> {
  const current = await transaction.query<{ trading_account_id: string }>(
    "SELECT trading_account_id FROM competition_entries WHERE competition_id=$1 ORDER BY trading_account_id",
    [competitionId],
  );
  if (
    current.rows.length !== lockedAccountIds.length ||
    current.rows.some((row, index) => row.trading_account_id !== lockedAccountIds[index])
  )
    throw new Error("COMPETITION_ACCOUNT_MEMBERSHIP_CHANGED");
}
