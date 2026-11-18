import { randomUUID } from "node:crypto";
import type { DataKeyring } from "@propfirm/config/server";
import type { DatabaseClient, QueryResultRow } from "@propfirm/database";
import {
  ADMIN_TOTP_TABLES,
  LEGACY_KEY_LABEL,
  type AdminTotpTable,
} from "../../../platform/security/admin-totp-key-self-test.js";
import { decryptTotpSecret, encryptTotpSecret, totpKeyId } from "../shared/auth-crypto.js";

/**
 * S-15 design 6: re-encrypt every stored admin TOTP seed under the current key id, so an old key
 * can be removed. An operator action, run with `node dist/scripts/rewrap-admin-totp.js [--check]`.
 *
 * - One run at a time (PostgreSQL advisory lock on a dedicated connection); a second run is "busy"
 *   and reads nothing.
 * - Scope: every non-null value in `admin_identities` and `admin_invitations`, all statuses,
 *   consumed and expired invitations included (otherwise the old key could never be retired).
 * - Pages of 100 by id, listing only values not yet under the current id: a rerun resumes.
 * - One short transaction per row: lock it, skip it if it changed, decrypt with the ring, encrypt
 *   with the current key, prove the round trip, compare-and-write, and record one security event.
 *   No version, token_version, updated_at, recovery code or session is touched: nobody is signed out.
 * - A value under an unknown key id, or one that does not decrypt, is left untouched and reported
 *   by table and row id (uuids, never secrets).
 * - `check` is read-only and passes only when every value is under the current id and decrypts.
 * - Output never contains a seed, a key or a ciphertext.
 */

export interface AdminTotpRewrapCounts {
  readonly scanned: number;
  readonly rewrapped: number;
  readonly alreadyCurrent: number;
  readonly notCurrent: number;
  readonly skippedConcurrent: number;
  readonly skippedBusy: number;
  readonly undecryptable: number;
  readonly verifyFailed: number;
}

export interface AdminTotpRewrapReport extends AdminTotpRewrapCounts {
  readonly mode: "apply" | "check";
  /** Values seen per table and key id (`legacy` = written before key ids existed). */
  readonly byKeyId: Readonly<Record<AdminTotpTable, Readonly<Record<string, number>>>>;
  readonly undecryptableRows: readonly Readonly<{
    table: AdminTotpTable;
    id: string;
    keyId: string;
  }>[];
}

/** Test seams only; production passes none. */
export interface AdminTotpRewrapHooks {
  readonly beforeRow?: (row: {
    readonly table: AdminTotpTable;
    readonly id: string;
  }) => Promise<void> | void;
}

export interface AdminTotpRewrapOptions {
  readonly database: Pick<DatabaseClient, "pool">;
  readonly keyring: DataKeyring;
  readonly mode: "apply" | "check";
  readonly batchSize?: number;
  readonly hooks?: AdminTotpRewrapHooks | undefined;
}

export type AdminTotpRewrapResult =
  | { readonly status: "busy"; readonly exitCode: 2 }
  | { readonly status: "done"; readonly exitCode: 0 | 1; readonly report: AdminTotpRewrapReport };

interface Queryable {
  query<Row extends QueryResultRow>(
    text: string,
    values: unknown[],
  ): Promise<{ rows: Row[]; rowCount: number | null }>;
}
type MutableCounts = { -readonly [Key in keyof AdminTotpRewrapCounts]: number };

const LOCK_NAME = "prop-venturas:admin-totp-rewrap";
const DEFAULT_BATCH_SIZE = 100;
const NIL_UUID = "00000000-0000-0000-0000-000000000000";
const LOCK_NOT_AVAILABLE = "55P03";
/** The admin a row belongs to: the identity itself, or the invited admin of an invitation. */
const PRINCIPAL: Readonly<Record<AdminTotpTable, string>> = {
  admin_identities: "id",
  admin_invitations: "admin_id",
};

const keyLabel = (value: string): string => totpKeyId(value) ?? LEGACY_KEY_LABEL;

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

/** A short label for a failure: a system or PostgreSQL error code, else the error class name. */
export function adminTotpRewrapFailureCode(error: unknown): string {
  const code = errorCode(error);
  if (code !== undefined && /^[A-Z0-9][A-Z0-9_]{1,31}$/u.test(code)) return code;
  const name = error instanceof Error ? error.name : "";
  return /^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(name) ? name : "UNKNOWN";
}

class RewrapRun {
  readonly counts: MutableCounts = {
    scanned: 0,
    rewrapped: 0,
    alreadyCurrent: 0,
    notCurrent: 0,
    skippedConcurrent: 0,
    skippedBusy: 0,
    undecryptable: 0,
    verifyFailed: 0,
  };
  readonly byKeyId: Record<AdminTotpTable, Record<string, number>> = {
    admin_identities: {},
    admin_invitations: {},
  };
  readonly undecryptableRows: { table: AdminTotpTable; id: string; keyId: string }[] = [];
  readonly #currentPrefix: string;
  readonly #batchSize: number;

  constructor(
    private readonly client: Queryable,
    private readonly options: AdminTotpRewrapOptions,
  ) {
    this.#currentPrefix = `v1:${options.keyring.current.id}:`;
    this.#batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  }

  async execute(): Promise<void> {
    for (const table of ADMIN_TOTP_TABLES) {
      let after = NIL_UUID;
      for (;;) {
        const page = await this.client.query<{ id: string; value: string }>(
          `SELECT id,totp_secret_encrypted AS value FROM ${table}
            WHERE totp_secret_encrypted IS NOT NULL AND id>$1
              ${this.options.mode === "apply" ? "AND NOT starts_with(totp_secret_encrypted,$3)" : ""}
            ORDER BY id LIMIT $2`,
          this.options.mode === "apply"
            ? [after, this.#batchSize, this.#currentPrefix]
            : [after, this.#batchSize],
        );
        for (const row of page.rows) {
          this.counts.scanned += 1;
          this.#count(table, row.value);
          if (this.options.mode === "check") this.#check(table, row.id, row.value);
          else await this.#rewrap(table, row.id, row.value);
        }
        if (page.rows.length < this.#batchSize) break;
        after = page.rows[page.rows.length - 1]!.id;
      }
    }
  }

  #count(table: AdminTotpTable, value: string): void {
    const label = keyLabel(value);
    this.byKeyId[table][label] = (this.byKeyId[table][label] ?? 0) + 1;
  }

  #undecryptable(table: AdminTotpTable, id: string, value: string): void {
    this.counts.undecryptable += 1;
    this.undecryptableRows.push({ table, id, keyId: keyLabel(value) });
  }

  #check(table: AdminTotpTable, id: string, value: string): void {
    if (value.startsWith(this.#currentPrefix)) this.counts.alreadyCurrent += 1;
    else this.counts.notCurrent += 1;
    try {
      decryptTotpSecret(value, this.options.keyring);
    } catch {
      this.#undecryptable(table, id, value);
    }
  }

  async #rewrap(table: AdminTotpTable, id: string, listed: string): Promise<void> {
    await this.options.hooks?.beforeRow?.({ table, id });
    await this.client.query("BEGIN", []);
    let committed = false;
    try {
      await this.client.query("SET LOCAL lock_timeout = '5s'", []);
      const locked = await this.client.query<{ value: string | null; principal_id: string }>(
        `SELECT totp_secret_encrypted AS value,${PRINCIPAL[table]} AS principal_id
           FROM ${table} WHERE id=$1 FOR UPDATE`,
        [id],
      );
      const current = locked.rows[0];
      if (current?.value?.startsWith(this.#currentPrefix) === true) {
        this.counts.alreadyCurrent += 1;
        return;
      }
      if (current === undefined || current.value !== listed) {
        this.counts.skippedConcurrent += 1;
        return;
      }
      let plaintext: string;
      try {
        plaintext = decryptTotpSecret(listed, this.options.keyring);
      } catch {
        this.#undecryptable(table, id, listed);
        return;
      }
      const next = encryptTotpSecret(plaintext, this.options.keyring);
      let verified = false;
      try {
        verified =
          totpKeyId(next) === this.options.keyring.current.id &&
          decryptTotpSecret(next, this.options.keyring) === plaintext;
      } catch {
        verified = false;
      }
      if (!verified) {
        this.counts.verifyFailed += 1;
        return;
      }
      const updated = await this.client.query(
        `UPDATE ${table} SET totp_secret_encrypted=$2 WHERE id=$1 AND totp_secret_encrypted=$3`,
        [id, next, listed],
      );
      if (updated.rowCount !== 1) {
        this.counts.skippedConcurrent += 1;
        return;
      }
      await this.client.query(
        `INSERT INTO security_events
           (id,principal_type,principal_id,event_type,success,metadata,created_at)
         VALUES ($1,'ADMIN',$2,'ADMIN_TOTP_KEY_REWRAPPED',true,$3::jsonb,$4)`,
        [
          randomUUID(),
          current.principal_id,
          JSON.stringify({
            source: table,
            fromKeyId: keyLabel(listed),
            toKeyId: this.options.keyring.current.id,
          }),
          new Date(),
        ],
      );
      await this.client.query("COMMIT", []);
      committed = true;
      this.counts.rewrapped += 1;
    } catch (error) {
      if (errorCode(error) !== LOCK_NOT_AVAILABLE) throw error;
      // Another transaction holds the row for more than the lock timeout: a rerun picks it up.
      this.counts.skippedBusy += 1;
    } finally {
      if (!committed) await this.client.query("ROLLBACK", []);
    }
  }
}

export async function rewrapAdminTotp(
  options: AdminTotpRewrapOptions,
): Promise<AdminTotpRewrapResult> {
  const client = await options.database.pool.connect();
  let locked = false;
  let unsafeConnection: Error | undefined;
  try {
    const lock = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(hashtextextended($1,0)) AS locked",
      [LOCK_NAME],
    );
    locked = lock.rows[0]?.locked === true;
    if (!locked) return { status: "busy", exitCode: 2 };
    const run = new RewrapRun(client, options);
    await run.execute();
    const counts = Object.freeze({ ...run.counts });
    const exitCode: 0 | 1 =
      options.mode === "check"
        ? counts.notCurrent + counts.undecryptable === 0
          ? 0
          : 1
        : counts.undecryptable + counts.verifyFailed === 0
          ? 0
          : 1;
    return {
      status: "done",
      exitCode,
      report: Object.freeze({
        mode: options.mode,
        ...counts,
        byKeyId: run.byKeyId,
        undecryptableRows: run.undecryptableRows,
      }),
    };
  } finally {
    if (locked) {
      try {
        await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", [LOCK_NAME]);
      } catch {
        // Never return a connection that may still hold the lock to the pool.
        unsafeConnection = new Error("ADMIN_TOTP_REWRAP_UNLOCK_FAILED");
      }
    }
    client.release(unsafeConnection);
  }
}

export function adminTotpRewrapReportLine(report: AdminTotpRewrapReport): string {
  return JSON.stringify({ event: "ADMIN_TOTP_REWRAP", ...report });
}

export const ADMIN_TOTP_REWRAP_USAGE = "ADMIN_TOTP_REWRAP_USAGE: rewrap-admin-totp [--check]";

/** Throws `ADMIN_TOTP_REWRAP_USAGE` for any argument other than `--check`. */
export function parseAdminTotpRewrapArguments(argv: readonly string[]): {
  readonly check: boolean;
} {
  if (argv.some((argument) => argument !== "--check")) throw new Error(ADMIN_TOTP_REWRAP_USAGE);
  return { check: argv.includes("--check") };
}

/**
 * Command line: `rewrap-admin-totp [--check]`. Returns the process exit code: 0 done (or check
 * passed), 1 check failed or a row failed, 2 another run holds the lock or the arguments are wrong.
 */
export async function runAdminTotpRewrapCommand(
  argv: readonly string[],
  dependencies: {
    readonly database: Pick<DatabaseClient, "pool">;
    readonly keyring: DataKeyring;
    readonly write: (line: string) => void;
    readonly warn?: (line: string) => void;
  },
): Promise<number> {
  let check: boolean;
  try {
    ({ check } = parseAdminTotpRewrapArguments(argv));
  } catch {
    dependencies.warn?.(ADMIN_TOTP_REWRAP_USAGE);
    return 2;
  }
  let result: AdminTotpRewrapResult;
  try {
    result = await rewrapAdminTotp({
      database: dependencies.database,
      keyring: dependencies.keyring,
      mode: check ? "check" : "apply",
    });
  } catch (error) {
    dependencies.warn?.(`ADMIN_TOTP_REWRAP_FAILED: ${adminTotpRewrapFailureCode(error)}`);
    return 1;
  }
  if (result.status === "busy") {
    dependencies.warn?.("ADMIN_TOTP_REWRAP_BUSY: another run holds the lock");
    return result.exitCode;
  }
  dependencies.write(adminTotpRewrapReportLine(result.report));
  return result.exitCode;
}
