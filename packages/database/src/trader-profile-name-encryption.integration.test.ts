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
  plantUsers,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import { withTransaction } from "./transactions/index.js";

/**
 * DB-02 (D-84): migration 0069 adds the encrypted profile names and their keyed search hashes to
 * trader_profiles. Additive only: the plaintext columns stay, `erase_data_subject` is untouched,
 * and a BEFORE UPDATE trigger clears the four new columns inside an approved erasure, and when a
 * plaintext-only name change (an older image after a code-only rollback) would leave them stale.
 */

vi.setConfig({ testTimeout: 120_000 });

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const AT = new Date("2026-11-16T10:00:00.000Z");
const MIGRATION_TAG = "0069_trader_profile_name_encryption";
const REASON = "Approved after the identity of the requester was confirmed by support.";
const NEW_COLUMNS = [
  "first_name_encrypted",
  "first_name_search_hmac",
  "last_name_encrypted",
  "last_name_search_hmac",
] as const;
const CIPHER_A = "v1:k1:AAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBA==.Q0lQSEVSQQ==";
const CIPHER_B = "v1:k1:CCCCCCCCCCCCCCCC.DDDDDDDDDDDDDDDDDDDDDA==.Q0lQSEVSQg==";
const HASH_A = "a".repeat(64);
const HASH_B = "0123456789abcdef".repeat(4);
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

async function plantProfile(
  db: IsolatedTestDatabase,
  names: { first: string; last: string },
  encrypted?: { first: string; last: string; firstHash: string; lastHash: string },
): Promise<string> {
  const userId = randomUUID();
  await plantUsers(db.client, [{ id: userId, email: `${userId}@names.test` }], AT);
  if (encrypted === undefined) {
    await queryOf(db)(
      `INSERT INTO trader_profiles(user_id,first_name,last_name,country_code,marketing_consent,
         terms_accepted_at,privacy_accepted_at,risk_disclosure_accepted_at,created_at,updated_at)
       VALUES($1,$2,$3,'IN',true,$4,$4,$4,$4,$4)`,
      [userId, names.first, names.last, AT],
    );
  } else {
    await queryOf(db)(
      `INSERT INTO trader_profiles(user_id,first_name,last_name,country_code,marketing_consent,
         terms_accepted_at,privacy_accepted_at,risk_disclosure_accepted_at,created_at,updated_at,
         first_name_encrypted,last_name_encrypted,first_name_search_hmac,last_name_search_hmac)
       VALUES($1,$2,$3,'IN',true,$4,$4,$4,$4,$4,$5,$6,$7,$8)`,
      [
        userId,
        names.first,
        names.last,
        AT,
        encrypted.first,
        encrypted.last,
        encrypted.firstHash,
        encrypted.lastHash,
      ],
    );
  }
  return userId;
}

describe("DB-02 migration 0069 on a fresh database", () => {
  let db: IsolatedTestDatabase;
  let q: ReturnType<typeof queryOf>;
  let approver: string;
  let executor: string;

  beforeAll(async () => {
    db = await createDatabase(migrationsFolder);
    q = queryOf(db);
    approver = randomUUID();
    executor = randomUUID();
    for (const [id, label] of [
      [approver, "approver"],
      [executor, "executor"],
    ] as const) {
      await q(
        `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
         VALUES($1,$2,$2,$3,'SUPER_ADMIN','ACTIVE',$4,$4)`,
        [id, `${label}-${id}@names.test`, `Admin ${label}`, AT],
      );
    }
  }, 60_000);

  afterAll(async () => {
    await db?.close();
    await db?.destroy();
  });

  async function approvedErasure(userId: string): Promise<string> {
    const id = randomUUID();
    await q(
      `INSERT INTO data_erasure_requests(id,user_id,requested_by,request_note,status,requested_at,updated_at)
       VALUES($1,$2,'TRADER','Please delete my data','REQUESTED',$3,$3)`,
      [id, userId, AT],
    );
    await q(
      `UPDATE data_erasure_requests SET status='APPROVED',reviewed_by_admin_id=$2,review_reason=$3,
              reviewed_at=$4,version=version+1 WHERE id=$1`,
      [id, approver, REASON, new Date(AT.getTime() + 60_000)],
    );
    return id;
  }

  async function newColumns(userId: string): Promise<Row | undefined> {
    return (
      await q(
        `SELECT first_name,last_name,${NEW_COLUMNS.join(",")} FROM trader_profiles WHERE user_id=$1`,
        [userId],
      )
    ).rows[0];
  }

  it("is journaled at index 69, applied, and adds four nullable text columns", async () => {
    const journal = JSON.parse(
      await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
    ) as { entries: { idx: number; tag: string; when: number }[] };
    expect(journal.entries[69]).toMatchObject({ idx: 69, tag: MIGRATION_TAG });
    expect(journal.entries[69]!.when - journal.entries[68]!.when).toBe(86_400_000);
    const applied = await q("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations");
    expect(applied.rows[0]?.["n"]).toBe(journal.entries.length);
    const appliedAt69 = await q(
      "SELECT created_at::text AS created_at FROM drizzle.__drizzle_migrations ORDER BY id OFFSET 69 LIMIT 1",
    );
    expect(appliedAt69.rows[0]?.["created_at"]).toBe(String(journal.entries[69]!.when));

    const columns = await q(
      `SELECT column_name,data_type,is_nullable FROM information_schema.columns
        WHERE table_schema='public' AND table_name='trader_profiles' AND column_name=ANY($1)
        ORDER BY column_name`,
      [NEW_COLUMNS],
    );
    expect(columns.rows).toEqual(
      NEW_COLUMNS.map((column_name) => ({ column_name, data_type: "text", is_nullable: "YES" })),
    );
    // The plaintext columns stay in this package (rollback to an older image keeps working).
    const plaintext = await q(
      `SELECT column_name,is_nullable FROM information_schema.columns
        WHERE table_schema='public' AND table_name='trader_profiles'
          AND column_name IN ('first_name','last_name') ORDER BY column_name`,
    );
    expect(plaintext.rows).toEqual([
      { column_name: "first_name", is_nullable: "NO" },
      { column_name: "last_name", is_nullable: "NO" },
    ]);
  });

  it("accepts a well-formed encrypted pair with both hashes, and a plaintext-only row", async () => {
    const encrypted = await plantProfile(
      db,
      { first: "Ada", last: "Lovelace" },
      { first: CIPHER_A, last: CIPHER_B, firstHash: HASH_A, lastHash: HASH_B },
    );
    expect(await newColumns(encrypted)).toMatchObject({
      first_name_encrypted: CIPHER_A,
      last_name_encrypted: CIPHER_B,
      first_name_search_hmac: HASH_A,
      last_name_search_hmac: HASH_B,
    });
    const plain = await plantProfile(db, { first: "Grace", last: "Hopper" });
    expect(await newColumns(plain)).toMatchObject({
      first_name_encrypted: null,
      last_name_encrypted: null,
    });
  });

  it("refuses a bad ciphertext shape, a bad hash shape and an unpaired ciphertext", async () => {
    const userId = await plantProfile(db, { first: "Shape", last: "Checks" });
    const set = (assignments: string, params: unknown[]) =>
      q(`UPDATE trader_profiles SET ${assignments} WHERE user_id=$1`, [userId, ...params]);

    for (const bad of ["Ada", "v2:k1:AAAA", "v1::AAAA", "v1:k1", "v1:bad kid:AAAA", ""]) {
      await expect(
        set("first_name_encrypted=$2,last_name_encrypted=$3", [bad, CIPHER_B]),
      ).rejects.toMatchObject({ constraint: "trader_profiles_first_name_encrypted_shape_check" });
      await expect(
        set("first_name_encrypted=$2,last_name_encrypted=$3", [CIPHER_A, bad]),
      ).rejects.toMatchObject({ constraint: "trader_profiles_last_name_encrypted_shape_check" });
    }
    for (const bad of ["A".repeat(64), "a".repeat(63), "a".repeat(65), "g".repeat(64), ""]) {
      await expect(set("first_name_search_hmac=$2", [bad])).rejects.toMatchObject({
        constraint: "trader_profiles_first_name_search_hmac_shape_check",
      });
      await expect(set("last_name_search_hmac=$2", [bad])).rejects.toMatchObject({
        constraint: "trader_profiles_last_name_search_hmac_shape_check",
      });
    }
    await expect(set("first_name_encrypted=$2", [CIPHER_A])).rejects.toMatchObject({
      constraint: "trader_profiles_name_encrypted_pair_check",
    });
    await expect(set("last_name_encrypted=$2", [CIPHER_B])).rejects.toMatchObject({
      constraint: "trader_profiles_name_encrypted_pair_check",
    });
    // Nothing was written by the refused statements.
    expect(await newColumns(userId)).toMatchObject({
      first_name_encrypted: null,
      last_name_encrypted: null,
      first_name_search_hmac: null,
      last_name_search_hmac: null,
    });
  });

  it("has a partial index on each search hash", async () => {
    const indexes = await q(
      `SELECT indexname,indexdef FROM pg_indexes
        WHERE schemaname='public' AND tablename='trader_profiles' AND indexdef LIKE '%search_hmac%'
        ORDER BY indexname`,
    );
    expect(indexes.rows.map((row) => row["indexname"])).toEqual([
      "trader_profiles_first_name_search_hmac_idx",
      "trader_profiles_last_name_search_hmac_idx",
    ]);
    for (const row of indexes.rows) {
      expect(String(row["indexdef"])).toMatch(
        /WHERE \((first|last)_name_search_hmac IS NOT NULL\)/,
      );
    }
  });

  it("an approved erasure through erase_data_subject leaves the four new columns NULL", async () => {
    const userId = await plantProfile(
      db,
      { first: "Erase", last: "Me" },
      { first: CIPHER_A, last: CIPHER_B, firstHash: HASH_A, lastHash: HASH_B },
    );
    const bystander = await plantProfile(
      db,
      { first: "Keep", last: "Me" },
      { first: CIPHER_A, last: CIPHER_B, firstHash: HASH_A, lastHash: HASH_B },
    );
    const requestId = await approvedErasure(userId);
    const counts = await q("SELECT public.erase_data_subject($1,$2,$3) AS counts", [
      userId,
      requestId,
      executor,
    ]);
    expect(counts.rows[0]?.["counts"]).toMatchObject({ trader_profiles: 1 });
    expect(await newColumns(userId)).toEqual({
      first_name: "[erased]",
      last_name: "[erased]",
      first_name_encrypted: null,
      first_name_search_hmac: null,
      last_name_encrypted: null,
      last_name_search_hmac: null,
    });
    expect(await newColumns(bystander)).toMatchObject({
      first_name_encrypted: CIPHER_A,
      last_name_search_hmac: HASH_B,
    });
  });

  it("writing [erased] outside an approved erasure keeps the ciphertext (the trigger does nothing)", async () => {
    const userId = await plantProfile(
      db,
      { first: "Not", last: "Erased" },
      { first: CIPHER_A, last: CIPHER_B, firstHash: HASH_A, lastHash: HASH_B },
    );
    const kept = {
      first_name_encrypted: CIPHER_A,
      last_name_encrypted: CIPHER_B,
      first_name_search_hmac: HASH_A,
      last_name_search_hmac: HASH_B,
    };
    await q(
      "UPDATE trader_profiles SET first_name='[erased]',last_name='[erased]' WHERE user_id=$1",
      [userId],
    );
    expect(await newColumns(userId)).toMatchObject({ first_name: "[erased]", ...kept });
    // [erased] in one name only is not a plaintext rename either: the real name stays encrypted.
    const half = await plantProfile(
      db,
      { first: "Half", last: "Erased" },
      { first: CIPHER_A, last: CIPHER_B, firstHash: HASH_A, lastHash: HASH_B },
    );
    await q("UPDATE trader_profiles SET last_name='[erased]' WHERE user_id=$1", [half]);
    expect(await newColumns(half)).toMatchObject({ last_name: "[erased]", ...kept });

    // A setting that names a request which is not approved, or another user's approved request,
    // is not an approved erasure of this row either.
    const other = await plantProfile(db, { first: "Other", last: "Person" });
    const otherRequest = await approvedErasure(other);
    const pending = randomUUID();
    await q(
      `INSERT INTO data_erasure_requests(id,user_id,requested_by,request_note,status,requested_at,updated_at)
       VALUES($1,$2,'TRADER','Please delete my data','REQUESTED',$3,$3)`,
      [pending, userId, AT],
    );
    for (const setting of [otherRequest, pending]) {
      await withTransaction(db.client.pool, async (transaction) => {
        // The setting current_erasure_subject reads: 0056 wrote pipzora.*, 0057 renamed it.
        await transaction.query("SELECT set_config('prop_venturas.subject_erasure_id', $1, true)", [
          setting,
        ]);
        await transaction.query(
          "UPDATE trader_profiles SET first_name='[erased]',last_name='[erased]' WHERE user_id=$1",
          [userId],
        );
      });
      expect(await newColumns(userId)).toMatchObject(kept);
    }
  });

  it("a plaintext-only name change (an older image) clears the ciphertext and both hashes", async () => {
    // After a code-only rollback the older image renames in plaintext only. The stale ciphertext
    // must not keep winning on read; NULL makes readers use the plaintext and the backfill
    // encrypt the row again.
    const cleared = {
      first_name_encrypted: null,
      first_name_search_hmac: null,
      last_name_encrypted: null,
      last_name_search_hmac: null,
    };
    for (const [assignment, names] of [
      ["first_name='After',country_code='GB'", { first_name: "After", last_name: "Change" }],
      ["last_name='Changed'", { first_name: "Before", last_name: "Changed" }],
      ["first_name='Both',last_name='Renamed'", { first_name: "Both", last_name: "Renamed" }],
      // Writing the stored ciphertext back as it was, with a new name, is still stale.
      [
        "first_name='Again',first_name_encrypted=first_name_encrypted,last_name_encrypted=last_name_encrypted",
        { first_name: "Again", last_name: "Change" },
      ],
    ] as const) {
      const userId = await plantProfile(
        db,
        { first: "Before", last: "Change" },
        { first: CIPHER_A, last: CIPHER_B, firstHash: HASH_A, lastHash: HASH_B },
      );
      await q(`UPDATE trader_profiles SET ${assignment} WHERE user_id=$1`, [userId]);
      expect(await newColumns(userId)).toEqual({ ...names, ...cleared });
    }
  });

  it("keeps the new columns for a write with fresh ciphertext, without a name change, the backfill and --rehash", async () => {
    const encrypted = { first: CIPHER_A, last: CIPHER_B, firstHash: HASH_A, lastHash: HASH_B };
    const update = (userId: string, assignment: string, params: unknown[] = []) =>
      q(`UPDATE trader_profiles SET ${assignment} WHERE user_id=$1`, [userId, ...params]);

    // The current image renames: both names, both ciphertexts and both hashes are written fresh.
    const renamed = await plantProfile(db, { first: "Before", last: "Change" }, encrypted);
    await update(
      renamed,
      `first_name='New',last_name='Name',first_name_encrypted=$2,last_name_encrypted=$3,
       first_name_search_hmac=$4,last_name_search_hmac=$5`,
      [CIPHER_B, CIPHER_A, HASH_B, HASH_A],
    );
    expect(await newColumns(renamed)).toEqual({
      first_name: "New",
      last_name: "Name",
      first_name_encrypted: CIPHER_B,
      first_name_search_hmac: HASH_B,
      last_name_encrypted: CIPHER_A,
      last_name_search_hmac: HASH_A,
    });

    // The current image renames one name: only that side gets fresh ciphertext and hash.
    const oneSide = await plantProfile(db, { first: "Before", last: "Change" }, encrypted);
    await update(oneSide, "first_name='Solo',first_name_encrypted=$2,first_name_search_hmac=$3", [
      CIPHER_B,
      HASH_B,
    ]);
    expect(await newColumns(oneSide)).toMatchObject({
      first_name: "Solo",
      first_name_encrypted: CIPHER_B,
      first_name_search_hmac: HASH_B,
      last_name_encrypted: CIPHER_B,
      last_name_search_hmac: HASH_B,
    });

    // No name change (or the same name written again) keeps everything.
    const kept = await plantProfile(db, { first: "Before", last: "Change" }, encrypted);
    await update(kept, "country_code='GB',marketing_consent=false");
    await update(kept, "first_name='Before',last_name=last_name");
    expect(await newColumns(kept)).toMatchObject({
      first_name: "Before",
      first_name_encrypted: CIPHER_A,
      last_name_encrypted: CIPHER_B,
      first_name_search_hmac: HASH_A,
      last_name_search_hmac: HASH_B,
    });

    // The backfill's own UPDATE (plaintext unchanged, NULL ciphertext filled in).
    const plain = await plantProfile(db, { first: "Plain", last: "Row" });
    await update(
      plain,
      `first_name_encrypted=$2,last_name_encrypted=$3,first_name_search_hmac=$4,
       last_name_search_hmac=$5`,
      [CIPHER_A, CIPHER_B, HASH_A, HASH_B],
    );
    expect(await newColumns(plain)).toMatchObject({
      first_name: "Plain",
      first_name_encrypted: CIPHER_A,
      last_name_search_hmac: HASH_B,
    });

    // --rehash rewrites the two hashes only.
    await update(plain, "first_name_search_hmac=$2,last_name_search_hmac=$3", [HASH_B, HASH_A]);
    expect(await newColumns(plain)).toMatchObject({
      first_name_encrypted: CIPHER_A,
      last_name_encrypted: CIPHER_B,
      first_name_search_hmac: HASH_B,
      last_name_search_hmac: HASH_A,
    });
  });
});

describe("DB-02 migration 0069 on a populated database stopped at 0068", () => {
  let db: IsolatedTestDatabase;
  let chain68: string;
  let q: ReturnType<typeof queryOf>;
  const ROW_SQL = `SELECT user_id::text, to_jsonb(profile) - $1::text[] AS doc
                     FROM trader_profiles profile ORDER BY user_id`;

  beforeAll(async () => {
    chain68 = await createChainFolder(68, "db02-pre69-");
    db = await createDatabase(chain68);
    q = queryOf(db);
  }, 60_000);

  afterAll(async () => {
    await db?.close();
    await db?.destroy();
    if (chain68 !== undefined) await rm(chain68, { recursive: true, force: true });
  });

  it("keeps every row and value, adds NULL columns, and leaves erase_data_subject unchanged", async () => {
    const before68 = await q("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations");
    expect(before68.rows[0]?.["n"]).toBe(69);
    const hasColumn = await q(
      `SELECT count(*)::int AS n FROM information_schema.columns
        WHERE table_name='trader_profiles' AND column_name='first_name_encrypted'`,
    );
    expect(hasColumn.rows[0]?.["n"]).toBe(0);

    for (const [first, last] of [
      ["Ada", "Lovelace"],
      ["Grace", "Hopper"],
      ["Zoë", "Ünal-Smith"],
      ["[erased]", "[erased]"],
    ] as const) {
      await plantProfile(db, { first, last });
    }
    const before = await q(ROW_SQL, [[]]);
    const eraseBody = await q(
      "SELECT md5(prosrc) AS digest FROM pg_proc WHERE oid='public.erase_data_subject(uuid,uuid,uuid)'::regprocedure",
    );

    await applyMigrations({ database: db.client.db, migrationsFolder });

    const after = await q(ROW_SQL, [NEW_COLUMNS]);
    expect(after.rows).toEqual(before.rows);
    expect(after.rows).toHaveLength(4);
    const added = await q(
      `SELECT count(*)::int AS n FROM trader_profiles
        WHERE first_name_encrypted IS NULL AND last_name_encrypted IS NULL
          AND first_name_search_hmac IS NULL AND last_name_search_hmac IS NULL`,
    );
    expect(added.rows[0]?.["n"]).toBe(4);
    const applied = await q("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations");
    expect(applied.rows[0]?.["n"]).toBe(71);
    const eraseAfter = await q(
      "SELECT md5(prosrc) AS digest FROM pg_proc WHERE oid='public.erase_data_subject(uuid,uuid,uuid)'::regprocedure",
    );
    expect(eraseAfter.rows).toEqual(eraseBody.rows);
    const trigger = await q(
      `SELECT tgname FROM pg_trigger WHERE tgrelid='public.trader_profiles'::regclass AND NOT tgisinternal`,
    );
    expect(trigger.rows.map((row) => row["tgname"])).toEqual(["trader_profiles_erasure_blank"]);

    // Re-applying is a no-op (the journal records 0069 once).
    await applyMigrations({ database: db.client.db, migrationsFolder });
    expect((await q(ROW_SQL, [NEW_COLUMNS])).rows).toEqual(before.rows);
  });
});
