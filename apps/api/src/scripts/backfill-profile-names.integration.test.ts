import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { loadApiConfig } from "@propfirm/config/server";
import type { QueryResultRow } from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { RuntimeClients } from "../platform/infrastructure/runtime-clients.js";
import { ProfileNameCodec } from "../modules/users/application/profile-name.js";
import { UserApiService } from "../modules/users/application/user-api.service.js";
import {
  backfillProfileNames,
  runProfileNameBackfill,
  type BackfillExecutor,
} from "./backfill-profile-names.js";

/**
 * DB-02: the one-time backfill of encrypted profile names and their search hashes. Idempotent,
 * resumable, skips erased rows, never overwrites a concurrent profile update, prints counts only.
 */

const migrationsFolder = fileURLToPath(
  new URL("../../../../packages/database/src/migrations", import.meta.url),
);
const NOW = new Date("2026-11-16T09:00:00.000Z");
const PEOPLE = [
  ["Ada", "Lovelace"],
  ["Grace", "Hopper"],
  ["Zoë", "Ünal"],
  ["Katherine", "Johnson"],
  ["Mary", "Jackson"],
] as const;

interface Stored extends QueryResultRow {
  user_id: string;
  first_name: string;
  last_name: string;
  first_name_encrypted: string | null;
  last_name_encrypted: string | null;
  first_name_search_hmac: string | null;
  last_name_search_hmac: string | null;
  updated_at: Date;
}

describe("DB-02 profile name backfill", () => {
  let database: IsolatedTestDatabase;
  let names: ProfileNameCodec;
  let sequence = 700_000;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    names = new ProfileNameCodec(loadApiConfig().dataProtection);
  }, 30_000);

  afterEach(async () => resetDatabaseTables(database));

  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  async function plant(first: string, last: string): Promise<string> {
    const userId = randomUUID();
    sequence += 1;
    await database.client.query(
      `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,$2,$3,$3,'ACTIVE',$4,$4)`,
      [userId, sequence, `${userId}@backfill.example`, NOW],
    );
    await database.client.query(
      `INSERT INTO trader_profiles(user_id,first_name,last_name,country_code,marketing_consent,
         terms_accepted_at,privacy_accepted_at,risk_disclosure_accepted_at,created_at,updated_at)
       VALUES ($1,$2,$3,'IN',false,$4,$4,$4,$4,$4)`,
      [userId, first, last, NOW],
    );
    return userId;
  }

  async function rows(): Promise<Stored[]> {
    return (
      await database.client.query<Stored>(
        `SELECT user_id::text,first_name,last_name,first_name_encrypted,last_name_encrypted,
                first_name_search_hmac,last_name_search_hmac,updated_at
           FROM trader_profiles ORDER BY user_id`,
        [],
      )
    ).rows;
  }

  it("encrypts and hashes every populated row in batches, and a second run changes nothing", async () => {
    for (const [first, last] of PEOPLE) await plant(first, last);
    const erased = await plant("[erased]", "[erased]");

    const first = await backfillProfileNames(database.client, names, { batchSize: 2 });
    expect(first).toEqual({
      mode: "encrypt",
      scanned: 5,
      encrypted: 5,
      skippedConcurrent: 0,
      skippedErased: 1,
      rehashed: 0,
      decryptFailures: 0,
    });
    const after = await rows();
    for (const row of after) {
      if (row.user_id === erased) {
        expect(row).toMatchObject({ first_name: "[erased]", first_name_encrypted: null });
        expect(row.first_name_search_hmac).toBeNull();
        continue;
      }
      expect(names.decrypt(row.first_name_encrypted!)).toBe(row.first_name);
      expect(names.decrypt(row.last_name_encrypted!)).toBe(row.last_name);
      expect(row.first_name_search_hmac).toBe(names.searchHash(row.first_name));
      expect(row.last_name_search_hmac).toBe(names.searchHash(row.last_name));
      // The backfill is not a profile change.
      expect(row.updated_at.toISOString()).toBe(NOW.toISOString());
    }

    const second = await backfillProfileNames(database.client, names, { batchSize: 2 });
    expect(second).toMatchObject({ scanned: 0, encrypted: 0, skippedErased: 1 });
    expect(await rows()).toEqual(after);
  });

  it("never overwrites a profile update that lands between its read and its write", async () => {
    const racer = await plant("Before", "Race");
    await plant("Quiet", "Row");
    const users = new UserApiService({ database: database.client } as RuntimeClients);
    let raced = false;
    // The executor runs the trader's own update just before the backfill's first UPDATE.
    const executor: BackfillExecutor = {
      async query(text, values) {
        if (!raced && /^\s*UPDATE trader_profiles/.test(text) && values?.[0] === racer) {
          raced = true;
          await users.updateProfile(racer, { firstName: "After" });
        }
        return database.client.query(text, values);
      },
    };
    const result = await backfillProfileNames(executor, names, { batchSize: 500 });
    expect(raced).toBe(true);
    expect(result).toMatchObject({ scanned: 2, encrypted: 1, skippedConcurrent: 1 });
    const stored = (await rows()).find((row) => row.user_id === racer)!;
    expect(stored.first_name).toBe("After");
    expect(names.decrypt(stored.first_name_encrypted!)).toBe("After");
    expect(names.decrypt(stored.last_name_encrypted!)).toBe("Race");
    expect(stored.first_name_search_hmac).toBe(names.searchHash("After"));
  });

  it("skips a row whose plaintext changed after it was read (an older image writing plaintext only)", async () => {
    const userId = await plant("Old", "Image");
    const executor: BackfillExecutor = {
      async query(text, values) {
        if (/^\s*UPDATE trader_profiles/.test(text) && values?.[0] === userId) {
          await database.client.query(
            "UPDATE trader_profiles SET first_name='Edited' WHERE user_id=$1",
            [userId],
          );
        }
        return database.client.query(text, values);
      },
    };
    expect(await backfillProfileNames(executor, names)).toMatchObject({
      encrypted: 0,
      skippedConcurrent: 1,
    });
    expect((await rows())[0]).toMatchObject({ first_name: "Edited", first_name_encrypted: null });
    // The next run picks it up with the current plaintext.
    expect(await backfillProfileNames(database.client, names)).toMatchObject({ encrypted: 1 });
    expect(names.decrypt((await rows())[0]!.first_name_encrypted!)).toBe("Edited");
  });

  it("after a code-only rollback, an older image's rename is read at once and found by name after the next backfill", async () => {
    const userId = await plant("Ann", "Lee");
    await backfillProfileNames(database.client, names);
    const users = new UserApiService({ database: database.client } as RuntimeClients);
    const found = async (query: string) =>
      (await users.listAdminUsers({ query, limit: 10 })).map((user) => user.id);
    expect(await found("ann")).toEqual([userId]);

    // The older image renames in plaintext only and never touches the ciphertext.
    await database.client.query("UPDATE trader_profiles SET first_name='Anna' WHERE user_id=$1", [
      userId,
    ]);
    expect((await rows())[0]).toMatchObject({
      first_name: "Anna",
      first_name_encrypted: null,
      last_name_encrypted: null,
      first_name_search_hmac: null,
      last_name_search_hmac: null,
    });
    // Every reader shows the new name at once; name search misses the row until the backfill.
    expect((await users.adminUser(userId)).profile).toMatchObject({
      firstName: "Anna",
      lastName: "Lee",
    });
    expect(await found("ann")).toEqual([]);
    expect(await found("anna")).toEqual([]);

    // Roll forward and run the backfill again.
    expect(await backfillProfileNames(database.client, names)).toMatchObject({
      scanned: 1,
      encrypted: 1,
      skippedConcurrent: 0,
    });
    const stored = (await rows())[0]!;
    expect(names.decrypt(stored.first_name_encrypted!)).toBe("Anna");
    expect(names.decrypt(stored.last_name_encrypted!)).toBe("Lee");
    expect(await found("anna")).toEqual([userId]);
    expect(await found("lee")).toEqual([userId]);
    expect(await found("ann")).toEqual([]);
  });

  it("--rehash rebuilds only the two search hashes from the ciphertext", async () => {
    for (const [first, last] of PEOPLE.slice(0, 3)) await plant(first, last);
    await backfillProfileNames(database.client, names);
    const before = await rows();
    // A rotated linkage key: same encryption key, new HMAC key.
    const rotated = new ProfileNameCodec({
      kyc: loadApiConfig().dataProtection.kyc,
      identityLinkage: { hmacKeyBase64: Buffer.alloc(32, 7).toString("base64") },
    });
    const result = await backfillProfileNames(database.client, rotated, {
      mode: "rehash",
      batchSize: 2,
    });
    expect(result).toEqual({
      mode: "rehash",
      scanned: 3,
      encrypted: 0,
      skippedConcurrent: 0,
      skippedErased: 0,
      rehashed: 3,
      decryptFailures: 0,
    });
    const after = await rows();
    after.forEach((row, index) => {
      const old = before[index]!;
      expect(row.first_name_encrypted).toBe(old.first_name_encrypted);
      expect(row.last_name_encrypted).toBe(old.last_name_encrypted);
      expect(row.first_name_search_hmac).toBe(rotated.searchHash(row.first_name));
      expect(row.last_name_search_hmac).toBe(rotated.searchHash(row.last_name));
      expect(row.first_name_search_hmac).not.toBe(old.first_name_search_hmac);
    });
  });

  it("the command prints one line of counts and never a name or ciphertext", async () => {
    for (const [first, last] of PEOPLE) await plant(first, last);
    const lines: string[] = [];
    await runProfileNameBackfill([], {
      database: database.client,
      codec: names,
      write: (line) => lines.push(line),
    });
    await runProfileNameBackfill(["--rehash"], {
      database: database.client,
      codec: names,
      write: (line) => lines.push(line),
    });
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      event: "PROFILE_NAME_BACKFILL",
      mode: "encrypt",
      encrypted: 5,
    });
    expect(JSON.parse(lines[1]!)).toMatchObject({ mode: "rehash", rehashed: 5 });
    const output = lines.join("\n");
    for (const [first, last] of PEOPLE) {
      expect(output).not.toContain(first);
      expect(output).not.toContain(last);
    }
    expect(output).not.toContain("v1:");
    expect(output).not.toMatch(/[0-9a-f]{64}/);
    await expect(
      runProfileNameBackfill(["--unknown"], {
        database: database.client,
        codec: names,
        write: (line) => lines.push(line),
      }),
    ).rejects.toThrow(/PROFILE_NAME_BACKFILL_USAGE/);
  });
});
