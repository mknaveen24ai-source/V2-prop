import type { DatabaseTransaction, TransactionFence } from "@propfirm/database";

/** ENG-FENCE. Every Engine transaction takes this key shared; a successor's continuity `open()`
 * takes it exclusively before anything else, so it waits for every write already inside a
 * transaction and every later write sees the successor's epoch change. */
export const ENGINE_TENURE_FENCE_LOCK = "prop-venturas-engine-tenure-fence";

export class EngineTenureFencedError extends Error {
  readonly code = "ENGINE_TENURE_FENCED" as const;

  constructor(readonly epochId: string) {
    super("This Engine tenure is no longer the open continuity epoch; the write is refused");
    this.name = "EngineTenureFencedError";
  }
}

export function isEngineTenureFenced(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { readonly code?: unknown }).code === "ENGINE_TENURE_FENCED"
  );
}

/** Refuses the transaction unless `epochId` is still the OPEN continuity epoch. */
export async function assertEngineTenure(
  transaction: DatabaseTransaction,
  epochId: string,
): Promise<void> {
  await transaction.query("SELECT pg_advisory_xact_lock_shared(hashtext($1))", [
    ENGINE_TENURE_FENCE_LOCK,
  ]);
  // A separate statement: under READ COMMITTED it reads a snapshot taken after the lock was
  // granted, so it sees a successor's `open()` that committed while this transaction waited.
  const open = await transaction.query(
    "SELECT 1 FROM engine_risk_continuity_epochs WHERE id=$1 AND status='OPEN'",
    [epochId],
  );
  if (open.rowCount !== 1) throw new EngineTenureFencedError(epochId);
}

/** The fence `main.ts` registers on the Engine pool. Inert while no tenure is open (before the
 * first `open()` succeeds, and during a re-open, which resets the epoch to null first). */
export function engineTenureFence(currentEpochId: () => string | null): TransactionFence {
  return async (transaction) => {
    const epochId = currentEpochId();
    if (epochId === null) return;
    await assertEngineTenure(transaction, epochId);
  };
}
