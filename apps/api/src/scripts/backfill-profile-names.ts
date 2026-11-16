import { pathToFileURL } from "node:url";
import { loadApiConfig } from "@propfirm/config/server";
import { createDatabaseClient, type QueryResultRow } from "@propfirm/database";
import {
  ERASED_PROFILE_NAME,
  ProfileNameCodec,
} from "../modules/users/application/profile-name.js";

/**
 * DB-02: one-time backfill of `trader_profiles.first_name_encrypted` / `last_name_encrypted` and the
 * two search hashes from the plaintext names (KYC keyring + identity-linkage HMAC key, so it runs
 * where the API configuration is: `node dist/scripts/backfill-profile-names.js` in the API image).
 *
 * - Idempotent and resumable: batches of 500 rows by user_id; each row is written with
 *   `WHERE user_id = $1 AND first_name_encrypted IS NULL` and the plaintext it was read with, so a
 *   concurrent profile update (which writes both ciphertexts) or a plaintext-only edit is never
 *   overwritten; a later run picks up whatever was skipped.
 * - Erased rows (`[erased]`) are skipped and keep NULL ciphertext.
 * - `--rehash` rebuilds only the two search hashes from the ciphertext (after the identity-linkage
 *   key is rotated).
 * - Prints one JSON line of counts; never a name, a hash or a ciphertext.
 */

export interface BackfillExecutor {
  query<Row extends QueryResultRow>(
    text: string,
    values: readonly unknown[],
  ): Promise<{ rows: Row[]; rowCount: number | null }>;
}

export interface BackfillCounts {
  readonly mode: "encrypt" | "rehash";
  readonly scanned: number;
  readonly encrypted: number;
  readonly skippedConcurrent: number;
  readonly skippedErased: number;
  readonly rehashed: number;
  readonly decryptFailures: number;
}

const DEFAULT_BATCH_SIZE = 500;
const NIL_UUID = "00000000-0000-0000-0000-000000000000";

interface PlainRow extends QueryResultRow {
  readonly user_id: string;
  readonly first_name: string;
  readonly last_name: string;
}

interface EncryptedRow extends QueryResultRow {
  readonly user_id: string;
  readonly first_name_encrypted: string;
  readonly last_name_encrypted: string;
}

export async function backfillProfileNames(
  database: BackfillExecutor,
  codec: ProfileNameCodec,
  options: { readonly mode?: "encrypt" | "rehash"; readonly batchSize?: number } = {},
): Promise<BackfillCounts> {
  const mode = options.mode ?? "encrypt";
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  let scanned = 0;
  let encrypted = 0;
  let skippedConcurrent = 0;
  let rehashed = 0;
  let decryptFailures = 0;
  let after = NIL_UUID;

  for (;;) {
    if (mode === "encrypt") {
      const page = await database.query<PlainRow>(
        `SELECT user_id::text, first_name, last_name FROM trader_profiles
          WHERE first_name_encrypted IS NULL AND first_name <> $1 AND last_name <> $1
            AND user_id > $2::uuid
          ORDER BY user_id LIMIT $3`,
        [ERASED_PROFILE_NAME, after, batchSize],
      );
      for (const row of page.rows) {
        scanned += 1;
        const names = codec.encode(row.first_name, row.last_name);
        const updated = await database.query(
          `UPDATE trader_profiles
              SET first_name_encrypted = $2, last_name_encrypted = $3,
                  first_name_search_hmac = $4, last_name_search_hmac = $5
            WHERE user_id = $1 AND first_name_encrypted IS NULL
              AND first_name = $6 AND last_name = $7`,
          [
            row.user_id,
            names.firstNameEncrypted,
            names.lastNameEncrypted,
            names.firstNameSearchHmac,
            names.lastNameSearchHmac,
            row.first_name,
            row.last_name,
          ],
        );
        if (updated.rowCount === 1) encrypted += 1;
        else skippedConcurrent += 1;
      }
      if (page.rows.length < batchSize) break;
      after = page.rows[page.rows.length - 1]!.user_id;
    } else {
      const page = await database.query<EncryptedRow>(
        `SELECT user_id::text, first_name_encrypted, last_name_encrypted FROM trader_profiles
          WHERE first_name_encrypted IS NOT NULL AND user_id > $1::uuid
          ORDER BY user_id LIMIT $2`,
        [after, batchSize],
      );
      for (const row of page.rows) {
        scanned += 1;
        let firstHash: string;
        let lastHash: string;
        try {
          firstHash = codec.searchHash(codec.decrypt(row.first_name_encrypted));
          lastHash = codec.searchHash(codec.decrypt(row.last_name_encrypted));
        } catch {
          decryptFailures += 1;
          continue;
        }
        const updated = await database.query(
          `UPDATE trader_profiles SET first_name_search_hmac = $2, last_name_search_hmac = $3
            WHERE user_id = $1 AND first_name_encrypted = $4 AND last_name_encrypted = $5`,
          [row.user_id, firstHash, lastHash, row.first_name_encrypted, row.last_name_encrypted],
        );
        if (updated.rowCount === 1) rehashed += 1;
        else skippedConcurrent += 1;
      }
      if (page.rows.length < batchSize) break;
      after = page.rows[page.rows.length - 1]!.user_id;
    }
  }

  const erased = await database.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM trader_profiles
      WHERE first_name_encrypted IS NULL AND (first_name = $1 OR last_name = $1)`,
    [ERASED_PROFILE_NAME],
  );
  return Object.freeze({
    mode,
    scanned,
    encrypted,
    skippedConcurrent,
    skippedErased: mode === "encrypt" ? (erased.rows[0]?.n ?? 0) : 0,
    rehashed,
    decryptFailures,
  });
}

export async function runProfileNameBackfill(
  argv: readonly string[],
  dependencies: {
    readonly database: BackfillExecutor;
    readonly codec: ProfileNameCodec;
    readonly write: (line: string) => void;
  },
): Promise<BackfillCounts> {
  const unknown = argv.filter((argument) => argument !== "--rehash");
  if (unknown.length > 0) {
    throw new Error("PROFILE_NAME_BACKFILL_USAGE: backfill-profile-names [--rehash]");
  }
  const counts = await backfillProfileNames(dependencies.database, dependencies.codec, {
    mode: argv.includes("--rehash") ? "rehash" : "encrypt",
  });
  dependencies.write(JSON.stringify({ event: "PROFILE_NAME_BACKFILL", ...counts }));
  return counts;
}

async function main(): Promise<void> {
  const config = loadApiConfig();
  const database = createDatabaseClient({
    databaseUrl: config.database.url,
    pool: { max: 2, application_name: "prop-venturas-profile-name-backfill" },
  });
  try {
    const counts = await runProfileNameBackfill(process.argv.slice(2), {
      database,
      codec: new ProfileNameCodec(config.dataProtection),
      write: (line) => process.stdout.write(`${line}\n`),
    });
    if (counts.decryptFailures > 0) process.exitCode = 2;
  } finally {
    await database.close();
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
