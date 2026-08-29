import type { QueryResultRow } from "pg";
import type { DatabaseTransaction } from "../transactions/index.js";

interface DisplayCounterRow extends QueryResultRow {
  readonly next_value: unknown;
}

export class DisplayIdCounterNotFoundError extends Error {
  override readonly name = "DisplayIdCounterNotFoundError";

  constructor(readonly namespace: string) {
    super(`Display ID counter namespace does not exist: ${namespace}`);
  }
}

export class InvalidDisplayIdCounterValueError extends Error {
  override readonly name = "InvalidDisplayIdCounterValueError";

  constructor(readonly namespace: string) {
    super(`Display ID counter has an invalid next value: ${namespace}`);
  }
}

function parseCounterValue(namespace: string, value: unknown): bigint {
  if (typeof value !== "string" && typeof value !== "bigint") {
    throw new InvalidDisplayIdCounterValueError(namespace);
  }

  try {
    return BigInt(value);
  } catch {
    throw new InvalidDisplayIdCounterValueError(namespace);
  }
}

export async function allocateDisplayNumber(
  transaction: DatabaseTransaction,
  namespace: string,
): Promise<bigint> {
  const lockedCounter = await transaction.query<DisplayCounterRow>(
    `SELECT next_value
       FROM display_id_counters
      WHERE namespace = $1
      FOR UPDATE`,
    [namespace],
  );
  const row = lockedCounter.rows[0];

  if (row === undefined) {
    throw new DisplayIdCounterNotFoundError(namespace);
  }

  const allocatedValue = parseCounterValue(namespace, row.next_value);

  await transaction.query(
    `UPDATE display_id_counters
        SET next_value = next_value + 1,
            updated_at = CURRENT_TIMESTAMP
      WHERE namespace = $1`,
    [namespace],
  );

  return allocatedValue;
}
