import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Logger } from "@nestjs/common";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { KYC_DOCUMENT_MAX_BYTES } from "../domain/kyc-upload-limits.js";
import { DrizzleKycService } from "./drizzle-kyc-service.js";
import { KycOrphanReconciler, createKycReconciliationDatabase } from "./kyc-orphan-reconciler.js";

const userId = randomUUID();
describe("KYC crash-orphan scheduled dry-run authority", () => {
  let database: IsolatedTestDatabase;
  let root: string;
  let previousRoot: string | undefined;
  let previousKey: string | undefined;
  beforeAll(async () => {
    previousRoot = process.env["KYC_PRIVATE_STORAGE_ROOT"];
    previousKey = process.env["KYC_DATA_ENCRYPTION_KEY_BASE64"];
    root = await mkdtemp(path.join(tmpdir(), "prop-venturas-kyc-reconciliation-"));
    process.env["KYC_PRIVATE_STORAGE_ROOT"] = root;
    process.env["KYC_DATA_ENCRYPTION_KEY_BASE64"] = Buffer.from(
      Array.from({ length: 32 }, (_, index) => index + 1),
    ).toString("base64");
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: fileURLToPath(
        new URL("../../../../../../packages/database/src/migrations", import.meta.url),
      ),
    });
    await database.client.query(
      "INSERT INTO users (id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES ($1,710000,'orphan-test@example.test','orphan-test@example.test','ACTIVE',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
      [userId],
    );
  });
  afterAll(async () => {
    await database.close();
    await database.destroy();
    await rm(root, { recursive: true, force: true });
    if (previousRoot === undefined) delete process.env["KYC_PRIVATE_STORAGE_ROOT"];
    else process.env["KYC_PRIVATE_STORAGE_ROOT"] = previousRoot;
    if (previousKey === undefined) delete process.env["KYC_DATA_ENCRYPTION_KEY_BASE64"];
    else process.env["KYC_DATA_ENCRYPTION_KEY_BASE64"] = previousKey;
  });
  async function newCase(status: string) {
    const id = randomUUID();
    await database.client.query(
      "INSERT INTO kyc_cases (id,user_id,trigger_type,status,created_at,version) VALUES ($1,$2,'COMPETITION',$3,CURRENT_TIMESTAMP,0)",
      [id, userId, status],
    );
    await mkdir(path.join(root, id), { mode: 0o700 });
    return id;
  }
  async function file(caseId: string) {
    const filename = `${randomUUID()}.bin`;
    await writeFile(path.join(root, caseId, filename), "synthetic private bytes");
    return filename;
  }
  it("preserves all current and historical database-referenced documents", async () => {
    const id = await newCase("REQUIRED");
    const jpeg = Buffer.from([0xff, 0xd8, 0xff]).toString("base64");
    const input = {
      firstName: "Ada",
      lastName: "Lovelace",
      dateOfBirth: "1990-01-01",
      residentialAddress: "1 Private Street",
      countryCode: "CH",
      phone: "+15551234567",
      documents: ["GOVERNMENT_ID", "SELFIE", "PROOF_OF_ADDRESS"].map((kind) => ({
        kind: kind as "GOVERNMENT_ID" | "SELFIE" | "PROOF_OF_ADDRESS",
        contentType: "image/jpeg" as const,
        base64: jpeg,
      })),
    };
    const service = new DrizzleKycService(database.client);
    await service.submit(userId, id, input, new Date());
    await database.client.query("UPDATE kyc_cases SET status='RESUBMISSION_REQUIRED' WHERE id=$1", [
      id,
    ]);
    await service.submit(userId, id, input, new Date());
    const before = await readdir(path.join(root, id));
    const report = await new KycOrphanReconciler(database.client, 1).reconcile();
    expect(report.referenced).toBe(6);
    expect(await readdir(path.join(root, id))).toEqual(before);
    // KYC-FILES: every referenced file is kept, and it is sealed rather than the raw JPEG.
    for (const name of before) {
      const stored = await readFile(path.join(root, id, name));
      expect(stored.subarray(0, 5).toString("latin1")).toBe("PVKF\x01");
      expect(stored.equals(Buffer.from(jpeg, "base64"))).toBe(false);
    }
    expect(report.destructiveCleanupEnabled).toBe(false);
  });
  it("retains the decoded 10 MiB document ceiling when base64 length still fits", async () => {
    const id = await newCase("REQUIRED");
    const oversized = Buffer.alloc(KYC_DOCUMENT_MAX_BYTES + 1, 1);
    oversized.set([0xff, 0xd8, 0xff]);
    const base64 = oversized.toString("base64");
    expect(base64.length).toBe(13_981_016);
    const input = {
      firstName: "Ada",
      lastName: "Lovelace",
      dateOfBirth: "1990-01-01",
      residentialAddress: "1 Private Street",
      countryCode: "CH",
      phone: "+15551234567",
      documents: ["GOVERNMENT_ID", "SELFIE", "PROOF_OF_ADDRESS"].map((kind) => ({
        kind: kind as "GOVERNMENT_ID" | "SELFIE" | "PROOF_OF_ADDRESS",
        contentType: "image/jpeg" as const,
        base64,
      })),
    };
    await expect(
      new DrizzleKycService(database.client).submit(userId, id, input, new Date()),
    ).rejects.toThrow("KYC_DOCUMENT_ENCODING_INVALID");
    expect(await readdir(path.join(root, id))).toEqual([]);
  });
  it("quarantines absent references across authoritative observations without deleting them", async () => {
    const id = await newCase("REJECTED");
    const name = await file(id);
    const reconciler = new KycOrphanReconciler(database.client, 500);
    expect(
      (await new KycOrphanReconciler(database.client).reconcile()).recent,
    ).toBeGreaterThanOrEqual(1);
    await database.client.query("SELECT pg_sleep(0.6)", []);
    const quarantined = await reconciler.reconcile();
    expect(quarantined.quarantined).toBeGreaterThanOrEqual(1);
    expect(quarantined.candidates).toEqual([]);
    await database.client.query("SELECT pg_sleep(0.6)", []);
    const report = await reconciler.reconcile();
    expect(report.candidates).toHaveLength(1);
    expect(report.candidates[0]).toMatch(/^[0-9a-f]{64}$/u);
    expect(await readFile(path.join(root, id, name), "utf8")).toBe("synthetic private bytes");
    // Process restart forgets quarantine, extending retention rather than shortening it.
    expect((await new KycOrphanReconciler(database.client, 500).reconcile()).candidates).toEqual(
      [],
    );
  });
  it("protects pre-lock active staging in submittable cases even after quarantine age", async () => {
    const id = await newCase("REQUIRED");
    const name = await file(id);
    const report = await new KycOrphanReconciler(database.client, 1).reconcile();
    expect(report.active).toBeGreaterThanOrEqual(1);
    expect(await readFile(path.join(root, id, name), "utf8")).toBe("synthetic private bytes");
  });
  it("fails closed for an in-flight submission holding the PostgreSQL case lock", async () => {
    const id = await newCase("SUBMITTED");
    const name = await file(id);
    const held = await database.client.pool.connect();
    try {
      await held.query("BEGIN");
      await held.query("SELECT id FROM kyc_cases WHERE id=$1 FOR UPDATE", [id]);
      const report = await new KycOrphanReconciler(database.client, 1).reconcile();
      expect(report.authorityUnavailable).toBeGreaterThanOrEqual(1);
      expect(await readFile(path.join(root, id, name), "utf8")).toBe("synthetic private bytes");
    } finally {
      await held.query("ROLLBACK");
      held.release();
    }
  });
  it("retains unknown cases and rejects symlinks, unsafe filenames and nested paths", async () => {
    const unknown = randomUUID();
    await mkdir(path.join(root, unknown));
    const name = await file(unknown);
    const id = await newCase("REJECTED");
    await symlink(path.join(root, unknown), path.join(root, randomUUID()));
    await symlink(path.join(root, unknown, name), path.join(root, id, `${randomUUID()}.bin`));
    await mkdir(path.join(root, id, "nested"));
    const report = await new KycOrphanReconciler(database.client, 1).reconcile();
    expect(report.unsafe).toBeGreaterThanOrEqual(3);
    expect(report.authorityUnavailable).toBeGreaterThanOrEqual(1);
    expect(await readFile(path.join(root, unknown, name), "utf8")).toBe("synthetic private bytes");
  });
  it("bounds scanned files and keeps all files when database authority fails", async () => {
    const id = await newCase("REJECTED");
    await Promise.all(Array.from({ length: 120 }, () => file(id)));
    const rotating = new KycOrphanReconciler(database.client);
    const report = await rotating.reconcile();
    expect(report.scanned).toBeLessThanOrEqual(100);
    expect(report.bounded).toBe(true);
    const continuation = await rotating.reconcile();
    expect(continuation.scanned).toBeGreaterThan(0);
    expect(continuation.scanned).toBeLessThanOrEqual(100);
    await rotating.onApplicationShutdown();
    const offline = new KycOrphanReconciler({
      ...database.client,
      pool: {
        connect: () => Promise.reject(new Error("offline secret")),
      } as never,
    });
    expect((await offline.reconcile()).authorityUnavailable).toBeGreaterThan(0);
    expect(await readdir(path.join(root, id))).toHaveLength(120);
  });
  it("fails closed on saturated dedicated-pool acquisition and shuts down bounded work", async () => {
    const id = await newCase("REJECTED");
    const filename = await file(id);
    const url = new URL(loadDatabaseToolingConfig().databaseUrl);
    url.pathname = `/${database.databaseName}`;
    const dedicated = createKycReconciliationDatabase(url.toString());
    expect(dedicated.pool.options).toMatchObject({
      max: 1,
      connectionTimeoutMillis: 1_000,
      query_timeout: 2_000,
      statement_timeout: 1_000,
      idle_in_transaction_session_timeout: 2_000,
    });
    const reconciler = new KycOrphanReconciler(dedicated, undefined, true);
    const held = await dedicated.pool.connect();
    let released = false;
    try {
      const started = performance.now();
      const scan = reconciler.reconcile();
      await vi.waitFor(() => expect(dedicated.pool.waitingCount).toBe(1));
      const shutdown = reconciler.onApplicationShutdown();
      const report = await scan;
      expect(report.authorityUnavailable).toBe(1);
      expect(report.bounded).toBe(true);
      held.release();
      released = true;
      await shutdown;
      expect(performance.now() - started).toBeLessThan(3_000);
      expect(dedicated.pool.totalCount).toBe(0);
      expect(await readFile(path.join(root, id, filename), "utf8")).toBe("synthetic private bytes");
      await expect(reconciler.reconcile()).rejects.toThrow("KYC_RECONCILIATION_STOPPED");
    } finally {
      if (!released) held.release();
      await reconciler.onApplicationShutdown();
    }
  });
  it("rejects a symlink storage root and any unsafe root path", async () => {
    const alias = `${root}-alias`;
    await symlink(root, alias);
    try {
      process.env["KYC_PRIVATE_STORAGE_ROOT"] = alias;
      await expect(new KycOrphanReconciler(database.client).reconcile()).rejects.toThrow(
        "KYC_STORAGE_REFERENCE_INVALID",
      );
      process.env["KYC_PRIVATE_STORAGE_ROOT"] = `${root}/../escape`;
      await expect(new KycOrphanReconciler(database.client).reconcile()).rejects.toThrow(
        "KYC_STORAGE_REFERENCE_INVALID",
      );
    } finally {
      process.env["KYC_PRIVATE_STORAGE_ROOT"] = root;
      await rm(alias);
    }
  });
  it("invokes a scheduled startup dry-run and emits a bounded audit report", async () => {
    const reconciler = new KycOrphanReconciler(database.client);
    const scan = vi.spyOn(reconciler, "reconcile");
    const log = vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});
    try {
      reconciler.onApplicationBootstrap();
      await vi.waitFor(() =>
        expect(log).toHaveBeenCalledWith(
          expect.objectContaining({
            message: "KYC orphan reconciliation dry-run",
            mode: "dry-run",
            destructiveCleanupEnabled: false,
          }),
        ),
      );
      expect(scan).toHaveBeenCalledOnce();
      expect(JSON.stringify(log.mock.calls)).not.toContain("synthetic private bytes");
    } finally {
      await reconciler.onApplicationShutdown();
      vi.restoreAllMocks();
    }
  });
});
