import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "./migrations/migrate.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  plantFundedAccount,
  plantUsers,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import { withTransaction, type DatabaseTransaction } from "./transactions/index.js";

/**
 * P-10 (D-44): migration 0070 makes an audited reconciliation resolution single-use. The transfer
 * guard accepts a resolution id only when the row was inserted in the current transaction
 * (inserted_xact_id, stamped by a BEFORE INSERT trigger) and describes the state being changed.
 * Rows from before 0070 keep NULL and can never be replayed.
 */

vi.setConfig({ testTimeout: 120_000 });

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const AT = new Date("2026-11-17T10:00:00.000Z");
const MIGRATION_TAG = "0070_payout_resolution_single_use";
const REASON = "Operator re-sent the transfer and verified it on the explorer.";
const SETTING = "prop_venturas.payout_reconciliation_resolution_id";
const REFERENCE_A = "a".repeat(64);
const REFERENCE_B = "b".repeat(64);
const REFERENCE_C = "c".repeat(64);
const REFERENCE_D = "d".repeat(64);
const REFERENCE_E = "e".repeat(64);
const REFERENCE_F = "f".repeat(64);
type Row = Record<string, unknown>;

async function createChainFolder(lastIdx: number, prefix: string): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), prefix));
  await mkdir(join(folder, "meta"));
  const journal = JSON.parse(
    await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
  ) as { entries: { idx: number; tag: string }[] };
  const entries = journal.entries.filter(({ idx }) => idx <= lastIdx);
  await Promise.all(
    entries.map(({ tag }) =>
      copyFile(join(migrationsFolder, `${tag}.sql`), join(folder, `${tag}.sql`)),
    ),
  );
  await writeFile(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
  return folder;
}

async function createDatabase(folder: string): Promise<IsolatedTestDatabase> {
  return createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder: folder,
  });
}

function queryOf(db: IsolatedTestDatabase) {
  return (text: string, params: readonly unknown[] = []) => db.client.query<Row>(text, params);
}

interface Seeded {
  readonly adminId: string;
  readonly payoutId: string;
  readonly transferId: string;
}

/** A cancelled payout with one transfer whose reconciliation is final (RECONCILIATION_MISMATCH). */
async function seedFinalTransfer(db: IsolatedTestDatabase, reference: string): Promise<Seeded> {
  const q = queryOf(db);
  const userId = randomUUID();
  const adminId = randomUUID();
  const payoutId = randomUUID();
  const transferId = randomUUID();
  await plantUsers(db.client, [{ id: userId, email: `${userId}@resolution.test` }], AT);
  const fundedId = await plantFundedAccount(db.client, { userId, size: "10000.00000000" }, AT);
  await q(
    `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
     VALUES($1,$2,$2,'Resolver','SUPER_ADMIN','ACTIVE',$3,$3)`,
    [adminId, `${adminId}@resolution.test`, AT],
  );
  await q(
    `INSERT INTO payout_requests(id,public_payout_id,idempotency_key,user_id,payout_type,funded_account_id,
       requested_gross_amount,eligible_gross_amount_snapshot,eligibility_snapshot,amount_currency,asset,network,
       wallet_address_encrypted,wallet_normalized_hash,status,requested_at)
     VALUES($1::uuid,$1::text,$1::text,$2,'FUNDED_UNIVERSAL',$3,600,600,'{}','USD','BTC','mainnet',
            'fixture','fixture','CANCELLED',$4)`,
    [payoutId, userId, fundedId, AT],
  );
  await q(
    `INSERT INTO payout_provider_transfers(id,payout_id,provider,provider_idempotency_key,provider_reference,
       status,outcome_state,request_fingerprint,asset_quantity,asset,network,created_at,updated_at,
       reconciliation_status,reconciliation_evidence,reconciliation_attempts,reconciled_at)
     VALUES($1,$2,'MANUAL_FIRM_WALLET',$3,$4,'OPEN_PROVIDER_STATUS','PENDING',$5,'0.01000000','BTC','mainnet',
            $6,$6,'RECONCILIATION_MISMATCH','{"reason":"AMOUNT_MISMATCH"}'::jsonb,1,$6)`,
    [transferId, payoutId, `key-${transferId}`, reference, `fingerprint-${transferId}`, AT],
  );
  return { adminId, payoutId, transferId };
}

/** Inserts a resolution with the values the service writes for the transfer's current state. */
async function insertResolution(
  transaction: DatabaseTransaction,
  seeded: Seeded,
  newReference: string | null,
): Promise<string> {
  const id = randomUUID();
  await transaction.query(
    `INSERT INTO payout_reconciliation_resolutions
       (id,transfer_id,payout_id,admin_id,action,previous_status,previous_evidence,
        previous_provider_reference,new_provider_reference,reason,created_at)
     SELECT $1,transfer.id,transfer.payout_id,$2,$3,transfer.reconciliation_status,
            transfer.reconciliation_evidence,transfer.provider_reference,$4,$5,$6
       FROM payout_provider_transfers transfer WHERE transfer.id=$7`,
    [
      id,
      seeded.adminId,
      newReference === null ? "REQUEUE" : "CORRECT_REFERENCE",
      newReference,
      REASON,
      AT,
      seeded.transferId,
    ],
  );
  return id;
}

async function nameResolution(transaction: DatabaseTransaction, id: string): Promise<void> {
  await transaction.query("SELECT set_config($1,$2,true)", [SETTING, id]);
}

/** The reopen the service performs: back to PENDING, optionally with another reference. */
async function reopen(
  transaction: DatabaseTransaction,
  transferId: string,
  reference: string,
): Promise<void> {
  await transaction.query(
    `UPDATE payout_provider_transfers SET reconciliation_status='PENDING',
            reconciliation_evidence='{}'::jsonb,reconciliation_attempts=0,
            reconciliation_next_attempt_at=$2,reconciled_at=NULL,provider_reference=$3,
            version=version+1
      WHERE id=$1`,
    [transferId, AT, reference],
  );
}

describe("P-10 migration 0070 on a fresh database", () => {
  let db: IsolatedTestDatabase;
  let q: ReturnType<typeof queryOf>;

  beforeAll(async () => {
    db = await createDatabase(migrationsFolder);
    q = queryOf(db);
  }, 60_000);

  afterAll(async () => {
    await db?.close();
    await db?.destroy();
  });

  it("is the journaled final migration and adds a nullable xid8 column with no default", async () => {
    const journal = JSON.parse(
      await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
    ) as { entries: { idx: number; tag: string; when: number }[] };
    expect(journal.entries.at(-1)).toMatchObject({ idx: 70, tag: MIGRATION_TAG });
    expect(journal.entries.at(-1)!.when - journal.entries.at(-2)!.when).toBe(86_400_000);
    const applied = await q("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations");
    expect(applied.rows[0]?.["n"]).toBe(journal.entries.length);

    const column = await q(
      `SELECT data_type,udt_name,is_nullable,column_default FROM information_schema.columns
        WHERE table_schema='public' AND table_name='payout_reconciliation_resolutions'
          AND column_name='inserted_xact_id'`,
    );
    expect(column.rows).toEqual([
      { data_type: "xid8", udt_name: "xid8", is_nullable: "YES", column_default: null },
    ]);
  });

  it("stamps every resolution with a BEFORE INSERT trigger and keeps the append-only guard", async () => {
    const triggers = await q(
      `SELECT tgname,pg_get_triggerdef(oid) AS definition FROM pg_trigger
        WHERE tgrelid='public.payout_reconciliation_resolutions'::regclass AND NOT tgisinternal
        ORDER BY tgname`,
    );
    expect(triggers.rows.map((row) => row["tgname"])).toEqual([
      "payout_reconciliation_resolutions_immutable",
      "payout_reconciliation_resolutions_stamp_xact",
    ]);
    expect(triggers.rows[1]?.["definition"]).toContain(
      "BEFORE INSERT ON public.payout_reconciliation_resolutions FOR EACH ROW EXECUTE FUNCTION stamp_payout_reconciliation_resolution_xact()",
    );
    const guard = await q(
      `SELECT pg_get_functiondef('public.guard_payout_provider_transfer()'::regprocedure) AS source`,
    );
    const source = String(guard.rows[0]?.["source"]);
    expect(source).toContain("pg_current_xact_id()");
    expect(source).toContain(`current_setting('${SETTING}', true)`);
    expect(source).not.toMatch(/pipzora/i);
    const transferTriggers = await q(
      `SELECT tgname FROM pg_trigger
        WHERE tgrelid='public.payout_provider_transfers'::regclass AND NOT tgisinternal`,
    );
    expect(transferTriggers.rows.map((row) => row["tgname"])).toEqual([
      "payout_provider_transfers_guard",
    ]);
  });

  it("accepts a resolution inserted inside a savepoint of the reopening transaction", async () => {
    const seeded = await seedFinalTransfer(db, REFERENCE_A);
    await withTransaction(db.client.pool, async (transaction) => {
      await transaction.query("SAVEPOINT resolution", []);
      const id = await insertResolution(transaction, seeded, REFERENCE_B);
      await transaction.query("RELEASE SAVEPOINT resolution", []);
      await nameResolution(transaction, id);
      await reopen(transaction, seeded.transferId, REFERENCE_B);
    });
    const row = await q(
      "SELECT reconciliation_status,provider_reference FROM payout_provider_transfers WHERE id=$1",
      [seeded.transferId],
    );
    expect(row.rows[0]).toEqual({
      reconciliation_status: "PENDING",
      provider_reference: REFERENCE_B,
    });
  });

  it("refuses a fresh resolution of another transfer, and a CORRECT_REFERENCE used for a different reference", async () => {
    const target = await seedFinalTransfer(db, REFERENCE_D);
    const other = await seedFinalTransfer(db, REFERENCE_C);
    await expect(
      withTransaction(db.client.pool, async (transaction) => {
        await nameResolution(transaction, await insertResolution(transaction, other, null));
        await reopen(transaction, target.transferId, REFERENCE_D);
      }),
    ).rejects.toThrow("PAYOUT_RECONCILIATION_FINAL");
    await expect(
      withTransaction(db.client.pool, async (transaction) => {
        const id = await insertResolution(transaction, target, REFERENCE_E);
        await nameResolution(transaction, id);
        await reopen(transaction, target.transferId, REFERENCE_F);
      }),
    ).rejects.toThrow("PAYOUT_TRANSFER_IMMUTABLE");
  });
});

describe("P-10 migration 0070 on a populated database stopped at 0069", () => {
  let db: IsolatedTestDatabase;
  let chain69: string;
  let q: ReturnType<typeof queryOf>;
  const TRANSFERS_SQL = `SELECT id::text, to_jsonb(transfer) AS doc
                           FROM payout_provider_transfers transfer ORDER BY id`;
  const RESOLUTIONS_SQL = `SELECT id::text, to_jsonb(resolution) - 'inserted_xact_id' AS doc
                             FROM payout_reconciliation_resolutions resolution ORDER BY id`;
  const GUARD_ACL_SQL = `SELECT proowner::regrole::text AS owner, proacl::text AS acl, prosecdef
                           FROM pg_proc WHERE oid='public.guard_payout_provider_transfer()'::regprocedure`;

  beforeAll(async () => {
    chain69 = await createChainFolder(69, "p10-pre70-");
    db = await createDatabase(chain69);
    q = queryOf(db);
  }, 60_000);

  afterAll(async () => {
    await db?.close();
    await db?.destroy();
    if (chain69 !== undefined) await rm(chain69, { recursive: true, force: true });
  });

  it("keeps every row, leaves old resolutions NULL and unusable, and accepts a new one", async () => {
    const before69 = await q("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations");
    expect(before69.rows[0]?.["n"]).toBe(70);

    // At 0069: a resolution reopens the transfer in its own transaction, then the chain decides
    // again and the result is final once more.
    const seeded = await seedFinalTransfer(db, REFERENCE_A);
    const untouched = await seedFinalTransfer(db, REFERENCE_C);
    let oldResolution = "";
    await withTransaction(db.client.pool, async (transaction) => {
      oldResolution = await insertResolution(transaction, seeded, null);
      await nameResolution(transaction, oldResolution);
      await reopen(transaction, seeded.transferId, REFERENCE_A);
    });
    await q(
      `UPDATE payout_provider_transfers SET reconciliation_status='RECONCILIATION_MISMATCH',
              reconciliation_evidence='{"reason":"AMOUNT_MISMATCH"}'::jsonb,reconciliation_attempts=1,
              reconciliation_next_attempt_at=NULL,reconciled_at=$2,version=version+1
        WHERE id=$1`,
      [seeded.transferId, AT],
    );
    // The defect 0070 removes: at 0069 the old id still reopens the final result and swaps the
    // reference (rolled back here so the populated rows stay as they were).
    const replayAt69 = await db.client.pool.connect();
    try {
      await replayAt69.query("BEGIN");
      await replayAt69.query("SELECT set_config($1,$2,true)", [SETTING, oldResolution]);
      const accepted = await replayAt69.query(
        `UPDATE payout_provider_transfers SET reconciliation_status='PENDING',reconciled_at=NULL,
                reconciliation_next_attempt_at=$2,provider_reference=$3 WHERE id=$1`,
        [seeded.transferId, AT, REFERENCE_B],
      );
      expect(accepted.rowCount).toBe(1);
    } finally {
      await replayAt69.query("ROLLBACK");
      replayAt69.release();
    }

    const transfersBefore = await q(TRANSFERS_SQL);
    const resolutionsBefore = await q(RESOLUTIONS_SQL);
    const guardAclBefore = await q(GUARD_ACL_SQL);
    expect(transfersBefore.rows).toHaveLength(2);
    expect(resolutionsBefore.rows).toHaveLength(1);

    await applyMigrations({ database: db.client.db, migrationsFolder });

    const applied = await q("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations");
    expect(applied.rows[0]?.["n"]).toBe(71);
    expect((await q(TRANSFERS_SQL)).rows).toEqual(transfersBefore.rows);
    expect((await q(RESOLUTIONS_SQL)).rows).toEqual(resolutionsBefore.rows);
    expect((await q(GUARD_ACL_SQL)).rows).toEqual(guardAclBefore.rows);
    const stamps = await q(
      "SELECT count(*)::int AS n FROM payout_reconciliation_resolutions WHERE inserted_xact_id IS NULL",
    );
    expect(stamps.rows[0]?.["n"]).toBe(1);

    // The old id can no longer reopen the final result, with or without a new reference.
    for (const reference of [REFERENCE_A, REFERENCE_B]) {
      await expect(
        withTransaction(db.client.pool, async (transaction) => {
          await nameResolution(transaction, oldResolution);
          await reopen(transaction, seeded.transferId, reference);
        }),
      ).rejects.toThrow(
        reference === REFERENCE_A ? "PAYOUT_RECONCILIATION_FINAL" : "PAYOUT_TRANSFER_IMMUTABLE",
      );
    }
    expect((await q(TRANSFERS_SQL)).rows).toEqual(transfersBefore.rows);

    // The existing flow still works: a new resolution in the reopening transaction.
    const fresh = await withTransaction(db.client.pool, async (transaction) => {
      const id = await insertResolution(transaction, seeded, REFERENCE_B);
      await nameResolution(transaction, id);
      await reopen(transaction, seeded.transferId, REFERENCE_B);
      return id;
    });
    const reopened = await q(
      "SELECT reconciliation_status,provider_reference FROM payout_provider_transfers WHERE id=$1",
      [seeded.transferId],
    );
    expect(reopened.rows[0]).toEqual({
      reconciliation_status: "PENDING",
      provider_reference: REFERENCE_B,
    });
    const freshStamp = await q(
      "SELECT inserted_xact_id IS NOT NULL AS stamped FROM payout_reconciliation_resolutions WHERE id=$1",
      [fresh],
    );
    expect(freshStamp.rows[0]?.["stamped"]).toBe(true);
    const other = await q(
      "SELECT reconciliation_status,provider_reference FROM payout_provider_transfers WHERE id=$1",
      [untouched.transferId],
    );
    expect(other.rows[0]).toEqual({
      reconciliation_status: "RECONCILIATION_MISMATCH",
      provider_reference: REFERENCE_C,
    });

    // Re-applying is a no-op (the journal records 0070 once).
    await applyMigrations({ database: db.client.db, migrationsFolder });
    expect(
      (await q("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations")).rows[0]?.["n"],
    ).toBe(71);
  });
});
