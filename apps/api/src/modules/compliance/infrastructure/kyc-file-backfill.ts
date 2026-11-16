import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, open, opendir, rename, unlink } from "node:fs/promises";
import path from "node:path";
import type { DataKeyring } from "@propfirm/config/server";
import type { DatabaseClient, QueryResultRow } from "@propfirm/database";
import {
  KYC_DOCUMENT_FILE_COLUMNS,
  KycDocumentFileError,
  KycDocumentStore,
  documentSignatureMatches,
  kycDocumentFileRecord,
  type KycDocumentFileRecord,
  type KycDocumentFileRow,
} from "./kyc-document-store.js";

/**
 * KYC-FILES design 5: one-time, idempotent conversion of existing raw KYC files to sealed files.
 *
 * - One run at a time (PostgreSQL advisory lock on a dedicated connection); a second run is "busy".
 * - Only files referenced by a `kyc_documents` row are touched; unreferenced files are never
 *   created, deleted or encrypted.
 * - The original is replaced only by an atomic rename of a complete, fsynced temp file that was read
 *   back and verified; a file that changed meanwhile is skipped, and a row erased meanwhile has its
 *   new file removed. A crash leaves the original plus at most one temp file, which the next run
 *   removes. No saved state: a rerun converts whatever is still raw.
 * - `check` is read-only and proves completion; `rewrap` re-seals files under an older key id.
 * - The report is counts only: never an id, a path, a key id or file bytes.
 *
 * Run it with the backup service stopped (runbook in `docs/08-infrastructure/backup-restore.md`).
 */

export interface KycFileBackfillCounts {
  readonly scanned: number;
  readonly encrypted: number;
  readonly alreadyEncrypted: number;
  readonly rewrapped: number;
  readonly legacyRemaining: number;
  readonly legacyMismatch: number;
  readonly encryptedInvalid: number;
  readonly verifyFailed: number;
  readonly changedDuringRun: number;
  readonly erasedDuringRun: number;
  readonly missing: number;
  readonly unsafe: number;
  readonly writeFailed: number;
  readonly orphans: number;
  readonly orphansRaw: number;
  readonly leftoverTemp: number;
}

/** Test seams only; production passes none. */
export interface KycFileBackfillHooks {
  readonly afterTempWrite?: (paths: {
    readonly temp: string;
    readonly final: string;
  }) => Promise<void> | void;
  readonly beforeReplace?: (paths: {
    readonly temp: string;
    readonly final: string;
  }) => Promise<void> | void;
  readonly rename?: (from: string, to: string) => Promise<void>;
}

export interface KycFileBackfillOptions {
  readonly database: Pick<DatabaseClient, "pool">;
  readonly keyring: DataKeyring;
  readonly storageRoot: string;
  readonly mode: "apply" | "check";
  readonly rewrap?: boolean;
  readonly batchSize?: number;
  readonly hooks?: KycFileBackfillHooks | undefined;
}

export interface KycFileBackfillReport {
  readonly mode: "apply" | "check";
  readonly counts: KycFileBackfillCounts;
}

export type KycFileBackfillResult =
  | { readonly status: "busy"; readonly exitCode: 2 }
  | { readonly status: "done"; readonly exitCode: 0 | 1; readonly report: KycFileBackfillReport };

const LOCK_NAME = "prop-venturas:kyc-files-backfill";
const TEMP_SUFFIX = ".backfill-tmp";
const DEFAULT_BATCH_SIZE = 100;
const NIL_UUID = "00000000-0000-0000-0000-000000000000";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const STORAGE_REFERENCE = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.bin$/u;

interface Queryable {
  query<Row extends QueryResultRow>(
    text: string,
    values: unknown[],
  ): Promise<{ rows: Row[]; rowCount: number | null }>;
}

type MutableCounts = { -readonly [Key in keyof KycFileBackfillCounts]: number };

class BackfillStopped extends Error {}

function filesystemCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

/** A short, path-free label for a failure: the system error code, else the error class name. */
export function failureCode(error: unknown): string {
  const code = filesystemCode(error);
  if (code !== undefined && /^[A-Z][A-Z0-9_]{1,31}$/u.test(code)) return code;
  const name = error instanceof Error ? error.name : "";
  return /^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(name) ? name : "UNKNOWN";
}

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

async function unlinkQuietly(target: string): Promise<void> {
  try {
    await unlink(target);
  } catch (error) {
    if (filesystemCode(error) !== "ENOENT") throw error;
  }
}

async function syncDirectory(directory: string): Promise<void> {
  const handle = await open(
    directory,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function readNoFollow(target: string, limit: number): Promise<Buffer> {
  const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const buffer = Buffer.alloc(limit);
    const { bytesRead } = await handle.read(buffer, 0, limit, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

const sameFile = (before: Stats, after: Stats) =>
  before.dev === after.dev &&
  before.ino === after.ino &&
  before.size === after.size &&
  before.mtimeMs === after.mtimeMs;

const looksRaw = (head: Buffer) =>
  documentSignatureMatches(head, "image/jpeg", "GOVERNMENT_ID") ||
  documentSignatureMatches(head, "image/png", "GOVERNMENT_ID") ||
  documentSignatureMatches(head, "application/pdf", "GOVERNMENT_ID");

class BackfillRun {
  readonly counts: MutableCounts = {
    scanned: 0,
    encrypted: 0,
    alreadyEncrypted: 0,
    rewrapped: 0,
    legacyRemaining: 0,
    legacyMismatch: 0,
    encryptedInvalid: 0,
    verifyFailed: 0,
    changedDuringRun: 0,
    erasedDuringRun: 0,
    missing: 0,
    unsafe: 0,
    writeFailed: 0,
    orphans: 0,
    orphansRaw: 0,
    leftoverTemp: 0,
  };
  readonly #store: KycDocumentStore;
  readonly #apply: boolean;

  constructor(
    private readonly client: Queryable,
    private readonly options: KycFileBackfillOptions,
  ) {
    this.#store = new KycDocumentStore(options.keyring, options.storageRoot);
    this.#apply = options.mode === "apply";
  }

  async execute(): Promise<void> {
    const batchSize = this.options.batchSize ?? DEFAULT_BATCH_SIZE;
    let after = NIL_UUID;
    try {
      for (;;) {
        const page = await this.client.query<KycDocumentFileRow>(
          `SELECT ${KYC_DOCUMENT_FILE_COLUMNS}
             FROM kyc_documents document
             JOIN kyc_submissions submission ON submission.id=document.kyc_submission_id
            WHERE document.id > $1::uuid ORDER BY document.id LIMIT $2`,
          [after, batchSize],
        );
        for (const row of page.rows) {
          this.counts.scanned += 1;
          await this.#row(kycDocumentFileRecord(row));
        }
        if (page.rows.length < batchSize) break;
        after = page.rows[page.rows.length - 1]!.id;
      }
    } catch (error) {
      if (error instanceof BackfillStopped) return;
      throw error;
    }
    if (!this.#apply) await this.#walk();
  }

  async #row(record: KycDocumentFileRecord): Promise<void> {
    const reference = record.storageObjectRef;
    // Step 1: the reference shape and its case.
    if (
      !STORAGE_REFERENCE.test(reference) ||
      reference.slice(0, reference.indexOf("/")) !== record.caseId.toLowerCase()
    ) {
      this.counts.unsafe += 1;
      return;
    }
    const finalPath = path.join(this.options.storageRoot, reference);
    const tempPath = `${finalPath}${TEMP_SUFFIX}`;
    // The temp name is used only by this script, and the lock allows one run: a leftover is stale.
    if (this.#apply) await unlinkQuietly(tempPath);
    // Step 2: a regular file with one link, never a symlink. Remember its identity.
    let before: Stats;
    try {
      before = await lstat(finalPath);
    } catch (error) {
      if (filesystemCode(error) !== "ENOENT") throw error;
      this.counts.missing += 1;
      return;
    }
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1) {
      this.counts.unsafe += 1;
      return;
    }
    // Step 3: read it (no symlink, size cap).
    let stored: Buffer;
    try {
      stored = await this.#store.readStored(record);
    } catch (error) {
      if (!(error instanceof KycDocumentFileError)) throw error;
      if (error.reason === "MISSING") this.counts.missing += 1;
      else this.counts.unsafe += 1;
      return;
    }
    // Steps 4 and 5: decide by the header.
    let plaintext: Buffer;
    let rewrap = false;
    if (this.#store.isSealed(stored)) {
      try {
        plaintext = this.#store.open(record, stored).plaintext;
      } catch (error) {
        if (!(error instanceof KycDocumentFileError)) throw error;
        this.counts.encryptedInvalid += 1;
        return;
      }
      if (
        !this.#apply ||
        this.options.rewrap !== true ||
        this.#store.sealedKeyId(stored) === this.#store.keyId
      ) {
        this.counts.alreadyEncrypted += 1;
        return;
      }
      rewrap = true;
    } else {
      try {
        plaintext = this.#store.open(record, stored).plaintext;
      } catch (error) {
        if (!(error instanceof KycDocumentFileError)) throw error;
        this.counts.legacyMismatch += 1;
        return;
      }
      if (!this.#apply) {
        this.counts.legacyRemaining += 1;
        return;
      }
    }
    // Step 6: a complete, fsynced temp file next to the original.
    const sealed = this.#store.seal(record, plaintext);
    try {
      const handle = await open(
        tempPath,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
      try {
        await handle.writeFile(sealed);
        await handle.sync();
      } finally {
        await handle.close();
      }
    } catch {
      // Disk full or another write error: the original stays; stop the run.
      await unlinkQuietly(tempPath).catch(() => undefined);
      this.counts.writeFailed += 1;
      throw new BackfillStopped();
    }
    const paths = { temp: tempPath, final: finalPath };
    await this.options.hooks?.afterTempWrite?.(paths);
    // Step 7: read the temp file back and prove it opens to the same plaintext.
    let verified: boolean;
    try {
      const written = await readNoFollow(tempPath, sealed.length + 1);
      const opened = this.#store.open(record, written);
      verified = opened.format === "ENCRYPTED" && sha256(opened.plaintext) === sha256(plaintext);
    } catch {
      verified = false;
    }
    if (!verified) {
      await unlinkQuietly(tempPath);
      this.counts.verifyFailed += 1;
      return;
    }
    await this.options.hooks?.beforeReplace?.(paths);
    // Step 8: the original must be the file that was read.
    let current: Stats | undefined;
    try {
      current = await lstat(finalPath);
    } catch (error) {
      if (filesystemCode(error) !== "ENOENT") {
        await unlinkQuietly(tempPath);
        throw error;
      }
    }
    if (current === undefined || !sameFile(before, current)) {
      await unlinkQuietly(tempPath);
      this.counts.changedDuringRun += 1;
      return;
    }
    // Step 9: atomic replace, then make the directory entry durable.
    await (this.options.hooks?.rename ?? rename)(tempPath, finalPath);
    await syncDirectory(path.dirname(finalPath));
    // Step 10: the erasure purge may have deleted the row meanwhile.
    const exists = await this.client.query("SELECT 1 FROM kyc_documents WHERE id=$1", [
      record.documentId,
    ]);
    if (exists.rowCount === 0) {
      await unlinkQuietly(finalPath);
      this.counts.erasedDuringRun += 1;
      return;
    }
    if (rewrap) this.counts.rewrapped += 1;
    else this.counts.encrypted += 1;
  }

  /** `check` only: leftover temp files and unreferenced files (reported, never changed). */
  async #walk(): Promise<void> {
    let root;
    try {
      root = await opendir(this.options.storageRoot);
    } catch (error) {
      if (filesystemCode(error) === "ENOENT") return;
      throw error;
    }
    for await (const caseEntry of root) {
      if (!caseEntry.isDirectory() || !UUID.test(caseEntry.name)) continue;
      const casePath = path.join(this.options.storageRoot, caseEntry.name);
      const candidates: string[] = [];
      for await (const file of await opendir(casePath)) {
        if (!file.isFile()) continue;
        if (file.name.endsWith(TEMP_SUFFIX)) this.counts.leftoverTemp += 1;
        else if (file.name.endsWith(".bin") && UUID.test(file.name.slice(0, -4)))
          candidates.push(`${caseEntry.name}/${file.name}`);
      }
      for (let start = 0; start < candidates.length; start += DEFAULT_BATCH_SIZE) {
        const batch = candidates.slice(start, start + DEFAULT_BATCH_SIZE);
        const referenced = await this.client.query<{ storage_object_ref: string } & QueryResultRow>(
          "SELECT storage_object_ref FROM kyc_documents WHERE storage_object_ref=ANY($1::text[])",
          [batch],
        );
        const known = new Set(referenced.rows.map((row) => row.storage_object_ref));
        for (const reference of batch) {
          if (known.has(reference)) continue;
          this.counts.orphans += 1;
          try {
            if (looksRaw(await readNoFollow(path.join(this.options.storageRoot, reference), 8)))
              this.counts.orphansRaw += 1;
          } catch {
            // Vanished or unreadable: still counted as an orphan.
          }
        }
      }
    }
  }
}

export async function backfillKycFiles(
  options: KycFileBackfillOptions,
): Promise<KycFileBackfillResult> {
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
    const run = new BackfillRun(client, options);
    await run.execute();
    const counts = Object.freeze({ ...run.counts });
    const exitCode: 0 | 1 =
      options.mode === "check"
        ? counts.legacyRemaining +
            counts.legacyMismatch +
            counts.encryptedInvalid +
            counts.missing +
            counts.unsafe +
            counts.leftoverTemp ===
          0
          ? 0
          : 1
        : counts.writeFailed === 0
          ? 0
          : 1;
    return { status: "done", exitCode, report: Object.freeze({ mode: options.mode, counts }) };
  } finally {
    if (locked) {
      try {
        await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", [LOCK_NAME]);
      } catch {
        // Never return a connection that may still hold the lock to the pool.
        unsafeConnection = new Error("KYC_FILES_BACKFILL_UNLOCK_FAILED");
      }
    }
    client.release(unsafeConnection);
  }
}

export function kycFileBackfillReportLine(report: KycFileBackfillReport): string {
  return JSON.stringify({ event: "kyc_files_backfill", mode: report.mode, ...report.counts });
}

export const KYC_FILES_BACKFILL_USAGE =
  "KYC_FILES_BACKFILL_USAGE: kyc-files-backfill [--check | --rewrap]";

/** Throws `KYC_FILES_BACKFILL_USAGE` for an unknown argument or `--check` with `--rewrap`. */
export function parseKycFilesBackfillArguments(argv: readonly string[]): {
  readonly check: boolean;
  readonly rewrap: boolean;
} {
  const check = argv.includes("--check");
  const rewrap = argv.includes("--rewrap");
  if (
    argv.some((argument) => argument !== "--check" && argument !== "--rewrap") ||
    (check && rewrap)
  )
    throw new Error(KYC_FILES_BACKFILL_USAGE);
  return { check, rewrap };
}

/** Command line: `kyc-files-backfill [--check | --rewrap]`. Returns the process exit code. */
export async function runKycFilesBackfillCommand(
  argv: readonly string[],
  dependencies: {
    readonly database: Pick<DatabaseClient, "pool">;
    readonly keyring: DataKeyring;
    readonly storageRoot: string;
    readonly write: (line: string) => void;
    readonly warn?: (line: string) => void;
  },
): Promise<number> {
  const { check, rewrap } = parseKycFilesBackfillArguments(argv);
  let result: Awaited<ReturnType<typeof backfillKycFiles>>;
  try {
    result = await backfillKycFiles({
      database: dependencies.database,
      keyring: dependencies.keyring,
      storageRoot: dependencies.storageRoot,
      mode: check ? "check" : "apply",
      rewrap,
    });
  } catch (error) {
    // A filesystem error message names the absolute path (case and document ids): print a code only.
    dependencies.warn?.(`KYC_FILES_BACKFILL_FAILED: ${failureCode(error)}`);
    return 1;
  }
  if (result.status === "busy") {
    dependencies.warn?.("KYC_FILES_BACKFILL_BUSY: another run holds the lock");
    return result.exitCode;
  }
  dependencies.write(kycFileBackfillReportLine(result.report));
  return result.exitCode;
}
