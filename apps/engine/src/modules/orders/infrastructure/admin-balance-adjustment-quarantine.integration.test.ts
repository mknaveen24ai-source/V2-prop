import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  plantTradingAccounts,
  plantUsers,
  setAuthorityStateForTest,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { EngineMarketData } from "../../market-data/application/index.js";
import type { EngineRuntime } from "../../runtime/application/index.js";
import { AdminBalanceAdjustmentService } from "../application/admin-balance-adjustment-service.js";

/**
 * PV-ROLLING-MODEL-002 Phase 9 review finding M2: the Admin balance adjustment locks an account
 * and restores ACTIVE at its end, so it must never run for an account whose
 * `account_lifecycle_adoptions` row is QUARANTINED (no lifecycle, no reviewed disposition exists).
 */
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const AT = new Date("2026-11-10T12:00:00.000Z");

describe("admin balance adjustment on a quarantined legacy account", () => {
  let database: IsolatedTestDatabase;
  let service: AdminBalanceAdjustmentService;
  const quarantinedId = randomUUID();
  const controlId = randomUUID();

  const command = (accountId: string) => ({
    accountId,
    adminId: randomUUID(),
    adminSessionId: randomUUID(),
    breakGlassId: randomUUID(),
    governanceRequestId: randomUUID(),
    targetBalance: "10100.00000000",
    expectedBalance: "10000.00000000",
    reason: "Quarantine refusal proof",
    requestId: "quarantine-proof",
    idempotencyKey: randomUUID(),
  });

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    const owner = randomUUID();
    await plantUsers(database.client, [{ id: owner }], AT);
    await plantTradingAccounts(
      database.client,
      [
        { id: quarantinedId, userId: owner, purpose: "FUNDED" },
        { id: controlId, userId: owner, purpose: "FUNDED" },
      ],
      AT,
    );
    await setAuthorityStateForTest(database, "FROZEN");
    const evidence = JSON.stringify({
      previousState: { status: "ACTIVE" },
      valueSources: { A: "trading_accounts.activated_at" },
    });
    await database.client.query(
      `INSERT INTO account_lifecycle_adoptions
         (trading_account_id,policy_version,previous_account_status,disposition,reason,evidence,evidence_sha256)
       VALUES ($1,'test-policy','ACTIVE','QUARANTINED',$2,$3::jsonb,
               encode(sha256(convert_to($3::jsonb::text,'UTF8')),'hex'))`,
      [quarantinedId, "Shared legacy evaluation to Funded row cannot be adopted", evidence],
    );
    await setAuthorityStateForTest(database, "LIVE");
    const hot = { balance: "10000.00000000", status: "ACTIVE", positions: [] };
    const runtime = {
      executeAccountCommand: async (
        _id: string,
        action: (account: typeof hot) => Promise<unknown>,
      ) => action(hot),
    } as unknown as EngineRuntime;
    service = new AdminBalanceAdjustmentService(database.client, runtime, {} as EngineMarketData);
  }, 60_000);

  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  it("refuses ACCOUNT_LIFECYCLE_QUARANTINED before any lock, ledger or audit write", async () => {
    await expect(service.setBalance(command(quarantinedId))).rejects.toMatchObject({
      code: "ACCOUNT_LIFECYCLE_QUARANTINED",
    });
    const state = await database.client.query(
      `SELECT status,lock_reason,version::text,
              (SELECT count(*)::int FROM balance_adjustments WHERE trading_account_id=$1) AS adjustments,
              (SELECT count(*)::int FROM admin_audit_events WHERE target_id=$1::text) AS audits
         FROM trading_accounts WHERE id=$1`,
      [quarantinedId],
    );
    expect(state.rows[0]).toEqual({
      status: "ACTIVE",
      lock_reason: null,
      version: "0",
      adjustments: 0,
      audits: 0,
    });
  });

  it("does not affect an account without a quarantine row (it passes this gate)", async () => {
    // The control has no Funded instance, so it is refused by a later, unrelated gate.
    await expect(service.setBalance(command(controlId))).rejects.toMatchObject({
      code: "ACCOUNT_AUTHORITY_CONFLICT",
    });
  });
});
