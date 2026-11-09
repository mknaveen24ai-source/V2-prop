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
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AccountOperationsService } from "./account-operations.service.js";

/**
 * PV-ROLLING-MODEL-002 Phase 9 review finding M2: Admin UNLOCK must not undo a quarantine.
 * Adoption evidence is immutable and the schema has no reviewed disposition that lifts a
 * quarantine (`account_lifecycle_adoptions.disposition` is ADOPTED or QUARANTINED), so the refusal
 * is unconditional. The accounts are quarantined while the generation is FROZEN and the suite runs
 * after LIVE, the state the review scenario describes.
 */
const migrationsFolder = fileURLToPath(
  new URL("../../../../../packages/database/src/migrations", import.meta.url),
);
const actorId = "83000000-0000-4000-8000-000000000001";
const sessionId = "83000000-0000-4000-8000-000000000002";
const now = new Date("2026-11-10T12:00:00.000Z");
const context = {
  actorId,
  actorRole: "SUPER_ADMIN" as const,
  sessionId,
  requestId: "quarantined-account",
  correlationId: null,
};
const command = () => ({ reason: "Account review requested", idempotencyKey: randomUUID() });

describe("Admin account status changes on quarantined legacy accounts", () => {
  let database: IsolatedTestDatabase;
  let service: AccountOperationsService;
  const quarantinedId = randomUUID();
  const controlId = randomUUID();

  async function quarantine(accountId: string): Promise<void> {
    const evidence = JSON.stringify({
      previousState: { status: "ACTIVE" },
      valueSources: { A: "trading_accounts.activated_at" },
    });
    await database.client.query(
      `INSERT INTO account_lifecycle_adoptions
         (trading_account_id,policy_version,previous_account_status,disposition,reason,evidence,evidence_sha256)
       VALUES ($1,'test-policy','ACTIVE','QUARANTINED',$2,$3::jsonb,
               encode(sha256(convert_to($3::jsonb::text,'UTF8')),'hex'))`,
      [accountId, "Shared legacy evaluation to Funded row cannot be adopted", evidence],
    );
  }

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    service = new AccountOperationsService({
      database: database.client,
    } as unknown as RuntimeClients);
    const owner = randomUUID();
    await plantUsers(database.client, [{ id: owner }], now);
    await plantTradingAccounts(
      database.client,
      [
        { id: quarantinedId, userId: owner, purpose: "FUNDED" },
        { id: controlId, userId: owner, purpose: "FUNDED" },
      ],
      now,
    );
    await setAuthorityStateForTest(database, "FROZEN");
    await quarantine(quarantinedId);
    await setAuthorityStateForTest(database, "LIVE");
  }, 60_000);

  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  const snapshot = async (accountId: string) =>
    (
      await database.client.query<{
        status: string;
        lock_reason: string | null;
        version: string;
        events: number;
      }>(
        `SELECT status,lock_reason,version::text,
                (SELECT count(*)::int FROM account_events e
                  WHERE e.trading_account_id=a.id AND e.event_type='AdminAccountUnlocked') AS events
           FROM trading_accounts a WHERE a.id=$1`,
        [accountId],
      )
    ).rows[0];

  it("may be locked, but UNLOCK is refused with a stable code and writes nothing", async () => {
    await expect(
      service.changeStatus(quarantinedId, "LOCK", command(), context, now),
    ).resolves.toMatchObject({ status: "LOCKED" });
    const before = await snapshot(quarantinedId);
    expect(before).toMatchObject({ status: "LOCKED", events: 0 });
    expect(before?.lock_reason).toMatch(/^ADMIN_LOCK:/);

    await expect(
      service.changeStatus(quarantinedId, "UNLOCK", command(), context, now),
    ).rejects.toMatchObject({ code: "ACCOUNT_LIFECYCLE_QUARANTINED" });
    expect(await snapshot(quarantinedId)).toEqual(before);
    const leaked = await database.client.query(
      `SELECT 1 FROM outbox_messages WHERE aggregate_id=$1 AND event_type='AdminAccountUnlocked'`,
      [quarantinedId],
    );
    expect(leaked.rowCount).toBe(0);
  });

  it("keeps refusing a retried UNLOCK with a fresh key (no reviewed disposition exists)", async () => {
    await expect(
      service.changeStatus(quarantinedId, "UNLOCK", command(), context, now),
    ).rejects.toMatchObject({ code: "ACCOUNT_LIFECYCLE_QUARANTINED" });
    expect(await snapshot(quarantinedId)).toMatchObject({ status: "LOCKED" });
  });

  it("leaves LOCK and UNLOCK of an account without a quarantine row unchanged", async () => {
    await expect(
      service.changeStatus(controlId, "LOCK", command(), context, now),
    ).resolves.toMatchObject({ status: "LOCKED" });
    await expect(
      service.changeStatus(controlId, "UNLOCK", command(), context, now),
    ).resolves.toMatchObject({ status: "ACTIVE", lockReason: null });
    expect(await snapshot(controlId)).toMatchObject({ status: "ACTIVE", events: 1 });
  });
});
