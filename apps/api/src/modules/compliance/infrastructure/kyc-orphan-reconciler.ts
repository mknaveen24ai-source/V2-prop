import { createHash } from "node:crypto";
import type { Dir } from "node:fs";
import { lstat, opendir } from "node:fs/promises";
import path from "node:path";
import { Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from "@nestjs/common";
import {
  createDatabaseClient,
  withTransaction,
  type DatabaseClient,
  type QueryResultRow,
} from "@propfirm/database";
import { z } from "zod";

const uuid = z.string().uuid();
const QUARANTINE_MILLISECONDS = 7 * 24 * 60 * 60_000;
const MAX_ENTRIES = 100;
const MAX_OBSERVATIONS = 1_000;
const INTERVAL_MILLISECONDS = 60 * 60_000;

export function createKycReconciliationDatabase(databaseUrl: string): DatabaseClient {
  return createDatabaseClient({
    databaseUrl,
    pool: {
      max: 1,
      connectionTimeoutMillis: 1_000,
      query_timeout: 2_000,
      statement_timeout: 1_000,
      idle_in_transaction_session_timeout: 2_000,
    },
  });
}

interface Observation {
  readonly identity: string;
  readonly firstSeen: number;
}
export interface KycReconciliationReport {
  readonly mode: "dry-run";
  readonly destructiveCleanupEnabled: false;
  readonly scanned: number;
  readonly referenced: number;
  readonly active: number;
  readonly recent: number;
  readonly quarantined: number;
  readonly candidates: readonly string[];
  readonly unsafe: number;
  readonly authorityUnavailable: number;
  readonly bounded: boolean;
}

/** No delete/rename path exists: pre-lock staging cannot yet prove abandonment. */
export class KycOrphanReconciler implements OnApplicationBootstrap, OnApplicationShutdown {
  readonly #logger = new Logger(KycOrphanReconciler.name);
  readonly #observations = new Map<string, Observation>();
  #timer: ReturnType<typeof setInterval> | undefined;
  #running = false;
  #stopping = false;
  #databaseClosed = false;
  #scan: Promise<KycReconciliationReport> | undefined;
  #directory: Dir | undefined;
  #rootIdentity: string | undefined;
  #pendingCase: { name: string; directory: Dir; identity: string } | undefined;
  constructor(
    private readonly database: DatabaseClient,
    private readonly quarantineMilliseconds = QUARANTINE_MILLISECONDS,
    private readonly ownsDatabase = false,
  ) {
    if (!Number.isSafeInteger(quarantineMilliseconds) || quarantineMilliseconds < 1)
      throw new Error("KYC_QUARANTINE_INVALID");
    if (ownsDatabase)
      database.pool.on("error", () => {
        this.#logger.error("KYC reconciliation database unavailable; all files retained");
      });
  }

  onApplicationBootstrap(): void {
    // Enabled scheduled dry-run, including a startup scan. No opt-in can enable deletion.
    void this.scheduledScan();
    this.#timer = setInterval(() => {
      void this.scheduledScan();
    }, INTERVAL_MILLISECONDS);
    this.#timer.unref();
  }
  async onApplicationShutdown(): Promise<void> {
    this.#stopping = true;
    if (this.#timer !== undefined) clearInterval(this.#timer);
    await this.#scan?.catch(() => undefined);
    await Promise.allSettled([this.#directory?.close(), this.#pendingCase?.directory.close()]);
    this.#directory = undefined;
    this.#pendingCase = undefined;
    if (this.ownsDatabase && !this.#databaseClosed) {
      this.#databaseClosed = true;
      await this.database.close();
    }
  }
  private async scheduledScan(): Promise<void> {
    if (this.#running) return;
    this.#running = true;
    try {
      const report = await this.reconcile();
      this.#logger.log({ message: "KYC orphan reconciliation dry-run", ...report });
    } catch {
      this.#logger.error("KYC orphan reconciliation unavailable; all files retained");
    } finally {
      this.#running = false;
    }
  }

  reconcile(): Promise<KycReconciliationReport> {
    if (this.#stopping) return Promise.reject(new Error("KYC_RECONCILIATION_STOPPED"));
    if (this.#scan !== undefined) return this.#scan;
    const scan = this.scan();
    this.#scan = scan;
    void scan
      .finally(() => {
        this.#scan = undefined;
      })
      .catch(() => undefined);
    return scan;
  }

  private async scan(): Promise<KycReconciliationReport> {
    const configured = process.env["KYC_PRIVATE_STORAGE_ROOT"];
    const root =
      configured ??
      (process.env["NODE_ENV"] === "production" ? undefined : "/tmp/pipzora-private-kyc");
    if (
      root === undefined ||
      !path.isAbsolute(root) ||
      path.normalize(root) !== root ||
      root === path.parse(root).root
    )
      throw new Error("KYC_STORAGE_REFERENCE_INVALID");
    // Validate every ancestor; a root below a symlink is unsafe too.
    let ancestor = path.parse(root).root;
    for (const component of root.slice(ancestor.length).split(path.sep)) {
      ancestor = path.join(ancestor, component);
      const entry = await lstat(ancestor);
      if (entry.isSymbolicLink() || !entry.isDirectory())
        throw new Error("KYC_STORAGE_REFERENCE_INVALID");
    }
    const report = {
      mode: "dry-run" as const,
      destructiveCleanupEnabled: false as const,
      scanned: 0,
      referenced: 0,
      active: 0,
      recent: 0,
      quarantined: 0,
      candidates: [] as string[],
      unsafe: 0,
      authorityUnavailable: 0,
      bounded: false,
    };
    const rootEntry = await lstat(root);
    const rootIdentity = `${root}:${rootEntry.dev}:${rootEntry.ino}`;
    if (this.#rootIdentity !== rootIdentity) {
      await Promise.allSettled([this.#directory?.close(), this.#pendingCase?.directory.close()]);
      this.#directory = undefined;
      this.#pendingCase = undefined;
      this.#rootIdentity = rootIdentity;
    }
    this.#directory ??= await opendir(root);
    let visited = 0;
    // Keep at most two directory handles; each pass reads at most 100 entries.
    while (visited++ < MAX_ENTRIES) {
      if (this.#stopping) {
        report.bounded = true;
        break;
      }
      const directory = this.#pendingCase === undefined ? await this.#directory.read() : undefined;
      if (directory === null) {
        await this.#directory.close();
        this.#directory = undefined;
        break;
      }
      const caseName = this.#pendingCase?.name ?? directory?.name;
      if (caseName === undefined) break;
      if (
        this.#pendingCase === undefined &&
        (directory?.isDirectory() !== true ||
          directory.isSymbolicLink() ||
          !uuid.safeParse(caseName).success)
      ) {
        report.unsafe++;
        continue;
      }
      try {
        await withTransaction(
          this.database.pool,
          async (transaction) => {
            const authority = await transaction.query<
              { status: string; now: Date } & QueryResultRow
            >(
              "SELECT status,clock_timestamp() AS now FROM kyc_cases WHERE id=$1 FOR UPDATE NOWAIT",
              [caseName],
            );
            const row = authority.rows[0];
            if (row === undefined) {
              report.authorityUnavailable++;
              await this.#pendingCase?.directory.close();
              this.#pendingCase = undefined;
              return;
            }
            const casePath = path.join(root, caseName);
            const caseEntry = await lstat(casePath);
            if (!caseEntry.isDirectory() || caseEntry.isSymbolicLink()) {
              report.unsafe++;
              await this.#pendingCase?.directory.close();
              this.#pendingCase = undefined;
              return;
            }
            const identity = `${caseEntry.dev}:${caseEntry.ino}`;
            if (this.#pendingCase !== undefined && this.#pendingCase.identity !== identity) {
              await this.#pendingCase.directory.close();
              this.#pendingCase = undefined;
              report.unsafe++;
              return;
            }
            this.#pendingCase ??= { name: caseName, directory: await opendir(casePath), identity };
            const entries = this.#pendingCase.directory;
            const files: Array<{ ref: string; identity: string; modifiedAt: number }> = [];
            while (report.scanned < MAX_ENTRIES) {
              const file = await entries.read();
              if (file === null) {
                await entries.close();
                this.#pendingCase = undefined;
                break;
              }
              report.scanned++;
              if (
                !file.isFile() ||
                file.isSymbolicLink() ||
                !file.name.endsWith(".bin") ||
                !uuid.safeParse(file.name.slice(0, -4)).success
              ) {
                report.unsafe++;
                continue;
              }
              const ref = `${caseName}/${file.name}`;
              const metadata = await lstat(path.join(root, ref));
              if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.nlink !== 1) {
                report.unsafe++;
                continue;
              }
              files.push({
                ref,
                identity: `${metadata.dev}:${metadata.ino}:${metadata.size}:${metadata.mtimeMs}`,
                modifiedAt: Math.max(metadata.mtimeMs, metadata.ctimeMs, metadata.birthtimeMs),
              });
            }
            const references = await transaction.query<
              { storage_object_ref: string } & QueryResultRow
            >(
              "SELECT storage_object_ref FROM kyc_documents WHERE storage_object_ref=ANY($1::text[])",
              [files.map((file) => file.ref)],
            );
            const referenced = new Set(references.rows.map((file) => file.storage_object_ref));
            for (const file of files) {
              const key = createHash("sha256").update(file.ref).digest("hex");
              if (referenced.has(file.ref)) {
                report.referenced++;
                this.#observations.delete(key);
                continue;
              }
              // R07-A stages before obtaining the case lock. Submittable cases always retain files.
              if (row.status === "REQUIRED" || row.status === "RESUBMISSION_REQUIRED") {
                report.active++;
                this.#observations.delete(key);
                continue;
              }
              if (row.now.getTime() - file.modifiedAt < this.quarantineMilliseconds) {
                report.recent++;
                this.#observations.delete(key);
                continue;
              }
              const observation = this.#observations.get(key);
              if (observation === undefined || observation.identity !== file.identity) {
                if (this.#observations.size >= MAX_OBSERVATIONS)
                  this.#observations.delete(this.#observations.keys().next().value ?? "");
                this.#observations.set(key, {
                  identity: file.identity,
                  firstSeen: row.now.getTime(),
                });
                report.quarantined++;
              } else if (row.now.getTime() - observation.firstSeen < this.quarantineMilliseconds) {
                report.quarantined++;
              } else {
                report.candidates.push(key);
              }
            }
          },
          { lockTimeoutMilliseconds: 100, statementTimeoutMilliseconds: 1_000 },
        );
      } catch {
        report.authorityUnavailable++;
        if (this.#pendingCase !== undefined) {
          await this.#pendingCase.directory.close().catch(() => undefined);
          this.#pendingCase = undefined;
        }
        // Stop this pass on unavailable authority; do not queue 100 timed-out connections.
        report.bounded = true;
        break;
      }
      if (report.scanned >= MAX_ENTRIES) {
        report.bounded = true;
        break;
      }
    }
    if (visited > MAX_ENTRIES) report.bounded = true;
    return Object.freeze({ ...report, candidates: Object.freeze(report.candidates) });
  }
}
