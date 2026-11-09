import { createHash } from "node:crypto";
import type { LifecycleAuthorityPhase } from "../schema/trading/lifecycle-authority-state.js";
import {
  UnsafeTestDatabaseError,
  verifyCurrentDatabase,
  type IsolatedTestDatabase,
} from "./isolated-test-database.js";

const FIXTURE_WATERMARK = Object.freeze({ fixture: "authority-generation-fixture", rows: {} });
const FIXTURE_MANIFEST_SHA256 = createHash("sha256")
  .update("authority-generation-fixture")
  .digest("hex");

async function currentPhase(database: IsolatedTestDatabase): Promise<LifecycleAuthorityPhase> {
  const row = (
    await database.client.query<{ phase: LifecycleAuthorityPhase }>(
      "SELECT phase FROM public.lifecycle_authority_state WHERE singleton",
      [],
    )
  ).rows[0];
  if (!row) throw new UnsafeTestDatabaseError("The authority generation row is missing");
  return row.phase;
}

/** Moves the singleton generation row of a factory-created disposable database to `target` through the real
 * guarded transitions (PREPARING to FROZEN to LIVE, or FROZEN back to PREPARING). LIVE is final, so a database
 * already LIVE cannot be moved back; build a new isolated database instead. Never disables a trigger. */
export async function setAuthorityStateForTest(
  database: IsolatedTestDatabase,
  target: LifecycleAuthorityPhase,
): Promise<void> {
  if (!/_vitest_[0-9a-f]{16}$/.test(database.databaseName))
    throw new UnsafeTestDatabaseError(
      "The authority fixture needs a factory-created test database",
    );
  await verifyCurrentDatabase(database.client, database.databaseName);
  const phase = await currentPhase(database);
  if (phase === target) return;
  if (phase === "LIVE")
    throw new UnsafeTestDatabaseError("A LIVE authority generation is final; use a new database");
  const freeze = () =>
    database.client.query(
      `UPDATE public.lifecycle_authority_state
          SET phase = 'FROZEN', frozen_at = clock_timestamp(), version = version + 1
        WHERE singleton AND phase = 'PREPARING'`,
      [],
    );
  const abort = () =>
    database.client.query(
      `UPDATE public.lifecycle_authority_state
          SET phase = 'PREPARING', manifest_sha256 = NULL, watermark = NULL, frozen_at = NULL,
              version = version + 1
        WHERE singleton AND phase = 'FROZEN'`,
      [],
    );
  const live = () =>
    database.client.query(
      `UPDATE public.lifecycle_authority_state
          SET phase = 'LIVE', generation = 1, manifest_sha256 = $1, watermark = $2::jsonb,
              switched_at = clock_timestamp(), version = version + 1
        WHERE singleton AND phase = 'FROZEN'`,
      [FIXTURE_MANIFEST_SHA256, JSON.stringify(FIXTURE_WATERMARK)],
    );
  if (target === "FROZEN") {
    await freeze();
  } else if (target === "PREPARING") {
    await abort();
  } else {
    if (phase === "PREPARING") await freeze();
    await live();
  }
}
