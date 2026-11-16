import { randomBytes, randomUUID } from "node:crypto";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Logger } from "@nestjs/common";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import type { DataKeyring } from "@propfirm/config/server";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DrizzleKycService } from "./drizzle-kyc-service.js";
import {
  backfillKycFiles,
  runKycFilesBackfillCommand,
  type KycFileBackfillHooks,
} from "./kyc-file-backfill.js";
import { KycDocumentStore, KycFileStartupCheck } from "./kyc-document-store.js";

/**
 * KYC-FILES design 5 and 6.2: the idempotent backfill that seals existing raw files (temp file,
 * fsync, verify, rename), its read-only `--check`, and the start-up check on the newest files.
 */

const USER_ID = "52000000-0000-4000-8000-000000000001";
const ADMIN_ID = "52000000-0000-4000-8000-000000000002";
const SESSION_ID = "52000000-0000-4000-8000-000000000004";
const NOW = new Date("2026-11-16T08:00:00.000Z");
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/iu;
const K1 = randomBytes(32).toString("base64");
const K2 = randomBytes(32).toString("base64");
const RING_K1: DataKeyring = { current: { id: "k1", keyBase64: K1 }, previous: [] };
const RING_K2_K1: DataKeyring = {
  current: { id: "k2", keyBase64: K2 },
  previous: [{ id: "k1", keyBase64: K1 }],
};
const RING_K2: DataKeyring = { current: { id: "k2", keyBase64: K2 }, previous: [] };
const COUNT_KEYS = [
  "scanned",
  "encrypted",
  "alreadyEncrypted",
  "rewrapped",
  "legacyRemaining",
  "legacyMismatch",
  "encryptedInvalid",
  "verifyFailed",
  "changedDuringRun",
  "erasedDuringRun",
  "missing",
  "unsafe",
  "writeFailed",
  "orphans",
  "orphansRaw",
  "leftoverTemp",
];

const UPLOADS = {
  GOVERNMENT_ID: Buffer.from("%PDF-1.7\nbackfill\n", "ascii"),
  SELFIE: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]),
  PROOF_OF_ADDRESS: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7]),
} as const;
const CONTENT_TYPES = {
  GOVERNMENT_ID: "application/pdf",
  SELFIE: "image/jpeg",
  PROOF_OF_ADDRESS: "image/png",
} as const;
type Kind = keyof typeof UPLOADS;

interface Row extends Record<string, unknown> {
  readonly id: string;
  readonly document_type: Kind;
  readonly storage_object_ref: string;
  readonly size_bytes: string;
  readonly checksum: string;
}

describe("KYC-FILES backfill and start-up check", () => {
  let database: IsolatedTestDatabase;
  let root: string;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: fileURLToPath(
        new URL("../../../../../../packages/database/src/migrations", import.meta.url),
      ),
    });
    await database.client.query(
      `INSERT INTO users (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,520001,'kyc-backfill@example.test','kyc-backfill@example.test','ACTIVE',$2,$2)`,
      [USER_ID, NOW],
    );
    await database.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES ($1,'kyc-backfill-admin@example.test','kyc-backfill-admin@example.test','KYC Admin',
               'SUPER_ADMIN','ACTIVE',$2,$2)`,
      [ADMIN_ID, NOW],
    );
  }, 30_000);

  beforeEach(async () => {
    await database.client.query("DELETE FROM kyc_document_access_tokens", []);
    await database.client.query("DELETE FROM kyc_documents", []);
    root = await mkdtemp(path.join(tmpdir(), "prop-venturas-kyc-backfill-"));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(root, { recursive: true, force: true });
  });

  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  const service = (keyring: DataKeyring = RING_K1) =>
    new DrizzleKycService(database.client, { keyring, storageRoot: root });

  async function upload(keyring: DataKeyring = RING_K1, submittedAt = NOW): Promise<Row[]> {
    const caseId = randomUUID();
    await database.client.query(
      `INSERT INTO kyc_cases (id,user_id,trigger_type,status,created_at,version)
       VALUES ($1,$2,'COMPETITION','REQUIRED',$3,0)`,
      [caseId, USER_ID, NOW],
    );
    await service(keyring).submit(
      USER_ID,
      caseId,
      {
        firstName: "Ada",
        lastName: "Lovelace",
        dateOfBirth: "1990-01-02",
        residentialAddress: "1 Private Street, Zurich",
        countryCode: "CH",
        phone: "+15551234567",
        documents: (Object.keys(UPLOADS) as Kind[]).map((kind) => ({
          kind,
          contentType: CONTENT_TYPES[kind],
          base64: UPLOADS[kind].toString("base64"),
        })),
      },
      submittedAt,
    );
    return (
      await database.client.query<Row>(
        `SELECT d.id,d.document_type,d.storage_object_ref,d.size_bytes,d.checksum
           FROM kyc_documents d JOIN kyc_submissions s ON s.id=d.kyc_submission_id
          WHERE s.kyc_case_id=$1 ORDER BY d.document_type`,
        [caseId],
      )
    ).rows;
  }

  const filePath = (row: Row) => path.join(root, row.storage_object_ref);
  const tempPath = (row: Row) => `${filePath(row)}.backfill-tmp`;
  const isSealed = async (row: Row) =>
    (await readFile(filePath(row))).subarray(0, 5).toString("latin1") === "PVKF\x01";

  const rowAt = (rows: readonly Row[], final: string) =>
    rows.find((row) => filePath(row) === final) ??
    (() => {
      throw new Error("hook path does not belong to the case");
    })();

  async function makeLegacy(rows: readonly Row[]) {
    for (const row of rows) await writeFile(filePath(row), UPLOADS[row.document_type]);
  }

  async function legacyCase() {
    const rows = await upload();
    await makeLegacy(rows);
    return rows;
  }

  async function download(row: Row, keyring: DataKeyring = RING_K1) {
    const reader = service(keyring);
    const access = await reader.issueDocumentAccess({
      documentId: row.id,
      adminId: ADMIN_ID,
      adminSessionId: SESSION_ID,
      issuedAt: NOW,
    });
    return reader.readAuthorizedDocument({
      token: access.url.split("/").at(-1)!,
      adminId: ADMIN_ID,
      adminSessionId: SESSION_ID,
      readAt: NOW,
    });
  }

  async function expectDownloadsIdentical(rows: readonly Row[], keyring: DataKeyring = RING_K1) {
    for (const row of rows)
      expect(
        Buffer.from((await download(row, keyring)).bytes).equals(UPLOADS[row.document_type]),
      ).toBe(true);
  }

  function run(
    mode: "apply" | "check",
    options: { keyring?: DataKeyring; rewrap?: boolean; hooks?: KycFileBackfillHooks } = {},
  ) {
    return backfillKycFiles({
      database: database.client,
      keyring: options.keyring ?? RING_K1,
      storageRoot: root,
      mode,
      rewrap: options.rewrap ?? false,
      hooks: options.hooks,
    });
  }

  async function done(mode: "apply" | "check", options: Parameters<typeof run>[1] = {}) {
    const result = await run(mode, options);
    if (result.status !== "done") throw new Error("backfill unexpectedly busy");
    return result;
  }

  async function tempFiles() {
    const found: string[] = [];
    for (const caseName of await readdir(root))
      for (const name of await readdir(path.join(root, caseName)))
        if (name.endsWith(".backfill-tmp")) found.push(name);
    return found;
  }

  it("seals legacy files, keeps downloads identical, and the check then passes", async () => {
    const rows = await legacyCase();
    for (const row of rows) expect(await isSealed(row)).toBe(false);
    const before = await done("check");
    expect(before.exitCode).toBe(1);
    expect(before.report.counts.legacyRemaining).toBe(3);
    const applied = await done("apply");
    expect(applied.exitCode).toBe(0);
    expect(applied.report.counts).toMatchObject({ scanned: 3, encrypted: 3, alreadyEncrypted: 0 });
    for (const row of rows) {
      expect(await isSealed(row)).toBe(true);
      expect((await stat(filePath(row))).mode & 0o777).toBe(0o600);
    }
    await expectDownloadsIdentical(rows);
    const check = await done("check");
    expect(check.exitCode).toBe(0);
    expect(check.report.counts).toMatchObject({ legacyRemaining: 0, alreadyEncrypted: 3 });
  });

  it("is idempotent: a second run changes no file", async () => {
    const rows = await legacyCase();
    await done("apply");
    const identities = await Promise.all(rows.map(async (row) => stat(filePath(row))));
    const again = await done("apply");
    expect(again.report.counts).toMatchObject({ encrypted: 0, alreadyEncrypted: 3 });
    for (const [index, row] of rows.entries()) {
      const after = await stat(filePath(row));
      expect(after.ino).toBe(identities[index]!.ino);
      expect(after.mtimeMs).toBe(identities[index]!.mtimeMs);
    }
  });

  it("survives a crash before the rename: the original stays, the rerun completes", async () => {
    const rows = await legacyCase();
    let renames = 0;
    let crashed = "";
    const crash = new Error("Injected crash at rename");
    await expect(
      run("apply", {
        hooks: {
          rename: async (from, to) => {
            if (++renames === 1) {
              crashed = to;
              throw crash;
            }
            await rename(from, to);
          },
        },
      }),
    ).rejects.toBe(crash);
    const first = rowAt(rows, crashed);
    expect((await readFile(filePath(first))).equals(UPLOADS[first.document_type])).toBe(true);
    await expect(stat(tempPath(first))).resolves.toBeDefined();
    await expectDownloadsIdentical(rows);
    const check = await done("check");
    expect(check.exitCode).toBe(1);
    expect(check.report.counts.leftoverTemp).toBe(1);
    const rerun = await done("apply");
    expect(rerun.report.counts.encrypted).toBe(3);
    expect(await tempFiles()).toEqual([]);
    for (const row of rows) expect(await isSealed(row)).toBe(true);
    expect((await done("check")).exitCode).toBe(0);
  });

  it("keeps the original when the written temp file does not verify", async () => {
    const rows = await legacyCase();
    let calls = 0;
    let corrupted = "";
    const result = await done("apply", {
      hooks: {
        afterTempWrite: async ({ temp, final }) => {
          if (++calls !== 1) return;
          corrupted = final;
          const bytes = await readFile(temp);
          bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 0x01;
          await writeFile(temp, bytes);
        },
      },
    });
    expect(result.report.counts).toMatchObject({ verifyFailed: 1, encrypted: 2 });
    expect(await tempFiles()).toEqual([]);
    const first = rowAt(rows, corrupted);
    expect((await readFile(filePath(first))).equals(UPLOADS[first.document_type])).toBe(true);
    await expectDownloadsIdentical(rows);
  });

  it("skips a file that changed between the read and the rename and loses nothing", async () => {
    const rows = await legacyCase();
    let first: Row | undefined;
    let calls = 0;
    const result = await done("apply", {
      hooks: {
        beforeReplace: async ({ final }) => {
          if (++calls !== 1) return;
          first = rowAt(rows, final);
          // A new inode with the same bytes, as a restore or a concurrent writer would leave.
          await unlink(final);
          await writeFile(final, UPLOADS[first.document_type], { mode: 0o600 });
        },
      },
    });
    if (first === undefined) throw new Error("hook did not run");
    expect(result.report.counts).toMatchObject({ changedDuringRun: 1, encrypted: 2 });
    expect(await tempFiles()).toEqual([]);
    expect((await readFile(filePath(first))).equals(UPLOADS[first.document_type])).toBe(true);
    await expectDownloadsIdentical(rows);
    expect((await done("apply")).report.counts.encrypted).toBe(1);
  });

  it("seals a document uploaded during the run exactly once", async () => {
    const rows = await legacyCase();
    let uploaded: Row[] = [];
    let calls = 0;
    await done("apply", {
      hooks: {
        beforeReplace: async () => {
          if (++calls === 1) uploaded = await upload();
        },
      },
    });
    expect(uploaded).toHaveLength(3);
    for (const row of uploaded) {
      expect(await isSealed(row)).toBe(true);
      // One seal adds exactly 34 bytes plus the key id ("k1"); a second seal would add it again.
      expect((await readFile(filePath(row))).length).toBe(Number(row.size_bytes) + 36);
    }
    await expectDownloadsIdentical([...rows, ...uploaded]);
  });

  it("removes the sealed file when the erasure purge deleted the row during the run", async () => {
    const rows = await legacyCase();
    let first: Row | undefined;
    let calls = 0;
    const result = await done("apply", {
      hooks: {
        beforeReplace: async ({ final }) => {
          if (++calls !== 1) return;
          first = rowAt(rows, final);
          await database.client.query(
            "DELETE FROM kyc_document_access_tokens WHERE document_id=$1",
            [first.id],
          );
          await database.client.query("DELETE FROM kyc_documents WHERE id=$1", [first.id]);
        },
      },
    });
    if (first === undefined) throw new Error("hook did not run");
    expect(result.report.counts).toMatchObject({ erasedDuringRun: 1, encrypted: 2 });
    await expect(stat(filePath(first))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await tempFiles()).toEqual([]);
  });

  it("counts a missing file and a raw orphan without creating or deleting either", async () => {
    const rows = await upload();
    const missing = rows[0]!;
    await unlink(filePath(missing));
    const caseDirectory = path.dirname(filePath(missing));
    const orphan = path.join(caseDirectory, `${randomUUID()}.bin`);
    await writeFile(orphan, UPLOADS.SELFIE, { mode: 0o600 });
    const sealedOrphan = path.join(caseDirectory, `${randomUUID()}.bin`);
    await writeFile(sealedOrphan, await readFile(filePath(rows[1]!)), { mode: 0o600 });
    const check = await done("check");
    expect(check.exitCode).toBe(1);
    expect(check.report.counts).toMatchObject({
      missing: 1,
      orphans: 2,
      orphansRaw: 1,
      alreadyEncrypted: 2,
    });
    const applied = await done("apply");
    expect(applied.report.counts).toMatchObject({ missing: 1, encrypted: 0 });
    await expect(stat(filePath(missing))).rejects.toMatchObject({ code: "ENOENT" });
    expect((await readFile(orphan)).equals(UPLOADS.SELFIE)).toBe(true);
  });

  it("fails the check while a referenced file is skipped as unsafe (a second hard link)", async () => {
    const rows = await legacyCase();
    const linked = rows[0]!;
    // A second name for the same inode (nlink 2): the backfill must not replace it, and must not pass.
    const outside = path.join(root, "hard-link-outside-the-case");
    await link(filePath(linked), outside);
    const applied = await done("apply");
    expect(applied.report.counts).toMatchObject({ unsafe: 1, encrypted: 2 });
    expect((await readFile(filePath(linked))).equals(UPLOADS[linked.document_type])).toBe(true);
    const check = await done("check");
    expect(check.report.counts).toMatchObject({ unsafe: 1, legacyRemaining: 0 });
    expect(check.exitCode).toBe(1);
    await unlink(outside);
    expect((await done("apply")).report.counts).toMatchObject({ unsafe: 0, encrypted: 1 });
    expect((await done("check")).exitCode).toBe(0);
  });

  it("counts a raw file that does not match its row and leaves it unchanged", async () => {
    const rows = await upload();
    const [first, second] = rows;
    // Another document's raw bytes are refused (the same-type case is in the service test).
    await writeFile(filePath(first!), UPLOADS[second!.document_type]);
    const result = await done("apply");
    expect(result.report.counts).toMatchObject({ legacyMismatch: 1, alreadyEncrypted: 2 });
    expect((await readFile(filePath(first!))).equals(UPLOADS[second!.document_type])).toBe(true);
    expect((await done("check")).exitCode).toBe(1);
  });

  it("refuses a second concurrent run as busy", async () => {
    await legacyCase();
    let release!: () => void;
    let paused!: () => void;
    const pausedNow = new Promise<void>((resolve) => {
      paused = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const first = run("apply", {
      hooks: {
        afterTempWrite: async () => {
          if (++calls !== 1) return;
          paused();
          await gate;
        },
      },
    });
    await pausedNow;
    try {
      await expect(run("apply")).resolves.toEqual({ status: "busy", exitCode: 2 });
      await expect(run("check")).resolves.toEqual({ status: "busy", exitCode: 2 });
    } finally {
      release();
    }
    await expect(first).resolves.toMatchObject({ status: "done", exitCode: 0 });
  });

  it("rewraps files under the current key so a rotated-out key can be dropped", async () => {
    const rows = await upload(RING_K1);
    const store = new KycDocumentStore(RING_K2_K1, root);
    expect(store.sealedKeyId(await readFile(filePath(rows[0]!)))).toBe("k1");
    const plain = await done("apply", { keyring: RING_K2_K1 });
    expect(plain.report.counts).toMatchObject({ alreadyEncrypted: 3, rewrapped: 0 });
    const rewrapped = await done("apply", { keyring: RING_K2_K1, rewrap: true });
    expect(rewrapped.report.counts).toMatchObject({ rewrapped: 3, alreadyEncrypted: 0 });
    for (const row of rows) expect(store.sealedKeyId(await readFile(filePath(row)))).toBe("k2");
    await expectDownloadsIdentical(rows, RING_K2);
    expect((await done("check", { keyring: RING_K2 })).exitCode).toBe(0);
  });

  it("prints one report line of counts only, without ids, paths or key ids", async () => {
    const rows = await legacyCase();
    await mkdir(path.join(root, randomUUID()), { mode: 0o700 });
    const lines: string[] = [];
    const dependencies = {
      database: database.client,
      keyring: RING_K1,
      storageRoot: root,
      write: (line: string) => lines.push(line),
    };
    expect(await runKycFilesBackfillCommand([], dependencies)).toBe(0);
    expect(await runKycFilesBackfillCommand(["--check"], dependencies)).toBe(0);
    await expect(runKycFilesBackfillCommand(["--force"], dependencies)).rejects.toThrow(
      "KYC_FILES_BACKFILL_USAGE",
    );
    expect(lines).toHaveLength(2);
    for (const [index, line] of lines.entries()) {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      expect(Object.keys(parsed).sort()).toEqual(["event", "mode", ...COUNT_KEYS].sort());
      expect(parsed).toMatchObject({
        event: "kyc_files_backfill",
        mode: index === 0 ? "apply" : "check",
      });
      for (const key of COUNT_KEYS) expect(Number.isSafeInteger(parsed[key])).toBe(true);
      expect(line).not.toMatch(UUID);
      expect(line).not.toContain(root);
      expect(line).not.toContain('"k1"');
      for (const row of rows) expect(line).not.toContain(row.storage_object_ref);
    }
  });

  it("prints a code-only line, never a path or id, when the filesystem fails, and exits 1", async () => {
    const rows = await legacyCase();
    const caseDirectory = path.dirname(filePath(rows[0]!));
    const lines: string[] = [];
    const warnings: string[] = [];
    const dependencies = {
      database: database.client,
      keyring: RING_K1,
      storageRoot: root,
      write: (line: string) => lines.push(line),
      warn: (line: string) => warnings.push(line),
    };
    await chmod(caseDirectory, 0o000);
    try {
      expect(await runKycFilesBackfillCommand([], dependencies)).toBe(1);
    } finally {
      await chmod(caseDirectory, 0o700);
    }
    expect(lines).toEqual([]);
    expect(warnings).toEqual(["KYC_FILES_BACKFILL_FAILED: EACCES"]);
    for (const row of rows) expect(warnings.join("\n")).not.toContain(row.storage_object_ref);
    expect(warnings.join("\n")).not.toContain(root);
    expect(warnings.join("\n")).not.toMatch(UUID);
  });

  describe("start-up check on the newest files", () => {
    const check = (keyring: DataKeyring = RING_K1) =>
      new KycFileStartupCheck(database.client, new KycDocumentStore(keyring, root));
    const corrupt = async (row: Row) => {
      const bytes = await readFile(filePath(row));
      bytes[bytes.length - 1] = bytes[bytes.length - 1]! ^ 0x01;
      await writeFile(filePath(row), bytes);
    };
    const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);

    it("passes on an empty table and with the right key", async () => {
      await expect(check().onApplicationBootstrap()).resolves.toBeUndefined();
      await upload();
      await expect(check().onApplicationBootstrap()).resolves.toBeUndefined();
    });

    it("refuses to start with another key under the same key id", async () => {
      await upload();
      const wrong: DataKeyring = {
        current: { id: "k1", keyBase64: randomBytes(32).toString("base64") },
        previous: [],
      };
      await expect(check(wrong).onApplicationBootstrap()).rejects.toThrow("FILE_DECRYPT_FAILED");
    });

    it("refuses to start with an unknown key id", async () => {
      await upload();
      await expect(check(RING_K2).onApplicationBootstrap()).rejects.toThrow(
        "FILE_ENCRYPTION_KEY_UNKNOWN",
      );
    });

    it("starts with a code-only warning when the newest file is missing", async () => {
      const older = await upload(RING_K1, NOW);
      const newest = await upload(RING_K1, later(1));
      for (const row of newest) await unlink(filePath(row));
      const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
      await expect(check().onApplicationBootstrap()).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).toContain("DOCUMENT_FILE_UNAVAILABLE");
      expect(logged).not.toContain(root);
      expect(logged).not.toMatch(UUID);
      for (const row of [...older, ...newest]) expect(logged).not.toContain(row.storage_object_ref);
    });

    it("starts with a warning when only missing or legacy files were found", async () => {
      const rows = await upload();
      await makeLegacy(rows.slice(0, 2));
      await unlink(filePath(rows[2]!));
      const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
      await expect(check(RING_K2).onApplicationBootstrap()).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it("starts with a warning when the newest file is corrupt but an older one decrypts", async () => {
      const older = await upload(RING_K1, NOW);
      const newest = await upload(RING_K1, later(1));
      for (const row of newest) await corrupt(row);
      const warn = vi.spyOn(Logger.prototype, "warn").mockImplementation(() => {});
      await expect(check().onApplicationBootstrap()).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(warn.mock.calls)).toContain("FILE_DECRYPT_FAILED");
      expect(older).toHaveLength(3);
    });

    it("refuses to start when no checked sealed file decrypts", async () => {
      const older = await upload(RING_K1, NOW);
      const newest = await upload(RING_K1, later(1));
      for (const row of [...newest, ...older]) await corrupt(row);
      await expect(check().onApplicationBootstrap()).rejects.toThrow("FILE_DECRYPT_FAILED");
    });

    it("looks at the five newest rows only", async () => {
      const oldest = await upload(RING_K1, NOW);
      const middle = await upload(RING_K1, later(1));
      const newest = await upload(RING_K1, later(2));
      // The 5 newest rows are the newest case and two of the middle case; corrupt exactly those.
      for (const row of newest) await corrupt(row);
      const queried = (
        await database.client.query<{ id: string } & Record<string, unknown>>(
          "SELECT id FROM kyc_documents ORDER BY uploaded_at DESC, id DESC LIMIT 5",
          [],
        )
      ).rows.map((row) => row.id);
      for (const row of middle.filter((candidate) => queried.includes(candidate.id)))
        await corrupt(row);
      expect(oldest.every((row) => !queried.includes(row.id))).toBe(true);
      await expect(check().onApplicationBootstrap()).rejects.toThrow("FILE_DECRYPT_FAILED");
    });
  });
});
