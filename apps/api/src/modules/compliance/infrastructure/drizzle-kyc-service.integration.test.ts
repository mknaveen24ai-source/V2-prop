import { createHash, randomBytes, randomUUID } from "node:crypto";
import * as filesystem from "node:fs/promises";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { Logger } from "@nestjs/common";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { loadApiConfig } from "@propfirm/config/server";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { runWithAdminAudit } from "../../../platform/audit/index.js";
import { DrizzleKycService } from "./drizzle-kyc-service.js";
import { KycDocumentFileError, KycDocumentStore } from "./kyc-document-store.js";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof filesystem>();
  return {
    ...actual,
    mkdir: vi.fn(actual.mkdir),
    open: vi.fn(actual.open),
    unlink: vi.fn(actual.unlink),
    rmdir: vi.fn(actual.rmdir),
  };
});

const USER_ID = "51000000-0000-4000-8000-000000000001";
const OTHER_USER_ID = "51000000-0000-4000-8000-000000000005";
const ADMIN_ID = "51000000-0000-4000-8000-000000000002";
const CASE_ID = "51000000-0000-4000-8000-000000000003";
const SESSION_ID = "51000000-0000-4000-8000-000000000004";
const NOW = new Date("2026-09-21T08:00:00.000Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString("base64");
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64");
const pdf = Buffer.from("%PDF-1.7\n", "ascii").toString("base64");

function submission(phone = "+15551234567") {
  return {
    firstName: "Ada",
    lastName: "Lovelace",
    dateOfBirth: "1990-01-02",
    residentialAddress: "1 Private Street, Zurich",
    countryCode: "CH",
    phone,
    documents: [
      { kind: "GOVERNMENT_ID" as const, contentType: "application/pdf" as const, base64: pdf },
      { kind: "SELFIE" as const, contentType: "image/jpeg" as const, base64: jpeg },
      { kind: "PROOF_OF_ADDRESS" as const, contentType: "image/png" as const, base64: png },
    ],
  };
}

describe("Days 51-52 private manual KYC runtime", () => {
  let database: IsolatedTestDatabase;
  let storageRoot: string;
  let service: DrizzleKycService;
  let transactionPool: typeof database.client.pool;
  const transactionConnect = vi.fn(() => database.client.pool.connect());

  afterEach(() => {
    vi.restoreAllMocks();
    transactionConnect.mockReset();
    service = new DrizzleKycService(database.client);
    vi.mocked(filesystem.open).mockReset();
    vi.mocked(filesystem.mkdir).mockReset();
    vi.mocked(filesystem.unlink).mockReset();
    vi.mocked(filesystem.rmdir).mockReset();
  });

  async function newCase(status = "REQUIRED") {
    const caseId = randomUUID();
    await database.client.query(
      `INSERT INTO kyc_cases (id,user_id,trigger_type,status,created_at,version)
       VALUES ($1,$2,'COMPETITION',$3,$4,0)`,
      [caseId, USER_ID, status, NOW],
    );
    return caseId;
  }

  async function expectNoRecords(caseId: string, status = "REQUIRED") {
    const result = await database.client.query(
      `SELECT status,version,
         (SELECT count(*)::int FROM kyc_submissions WHERE kyc_case_id=$1) AS submissions,
         (SELECT count(*)::int FROM kyc_documents d JOIN kyc_submissions s
           ON s.id=d.kyc_submission_id WHERE s.kyc_case_id=$1) AS documents,
         (SELECT count(*)::int FROM outbox_messages WHERE aggregate_id=$1) AS events
       FROM kyc_cases WHERE id=$1`,
      [caseId],
    );
    expect(result.rows).toEqual([
      { status, version: "0", submissions: 0, documents: 0, events: 0 },
    ]);
  }

  interface DocumentRecordRow extends Record<string, unknown> {
    readonly id: string;
    readonly kyc_submission_id: string;
    readonly kyc_case_id: string;
    readonly document_type: "GOVERNMENT_ID" | "SELFIE" | "PROOF_OF_ADDRESS";
    readonly content_type: "image/jpeg" | "image/png" | "application/pdf";
    readonly storage_object_ref: string;
    readonly checksum: string;
    readonly size_bytes: string;
  }

  async function documentRows(caseId: string) {
    return (
      await database.client.query<DocumentRecordRow>(
        `SELECT d.id,d.kyc_submission_id,s.kyc_case_id,d.document_type,d.content_type,
                d.storage_object_ref,d.checksum,d.size_bytes FROM kyc_documents d
         JOIN kyc_submissions s ON s.id=d.kyc_submission_id WHERE s.kyc_case_id=$1
         ORDER BY d.document_type`,
        [caseId],
      )
    ).rows;
  }

  const fileRecord = (row: DocumentRecordRow) => ({
    caseId: row.kyc_case_id,
    submissionId: row.kyc_submission_id,
    documentId: row.id,
    documentType: row.document_type,
    contentType: row.content_type,
    storageObjectRef: row.storage_object_ref,
    sizeBytes: row.size_bytes,
    checksum: row.checksum,
  });

  const testStore = () =>
    new KycDocumentStore(loadApiConfig().dataProtection.kyc.keyring, storageRoot);

  async function download(documentId: string, reader: DrizzleKycService = service) {
    const access = await service.issueDocumentAccess({
      documentId,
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

  async function expectCommittedIntegrity(caseId: string, expectedCount = 3) {
    const result = await database.client.query<
      { storage_object_ref: string; checksum: string; size_bytes: string } & Record<string, unknown>
    >(
      `SELECT d.storage_object_ref,d.checksum,d.size_bytes FROM kyc_documents d
       JOIN kyc_submissions s ON s.id=d.kyc_submission_id WHERE s.kyc_case_id=$1`,
      [caseId],
    );
    expect(result.rows).toHaveLength(expectedCount);
    const expectedBytes = new Set(submission().documents.map((document) => document.base64));
    const uploads = submission().documents.map((document) =>
      Buffer.from(document.base64, "base64"),
    );
    const records = new Map(
      (await documentRows(caseId)).map((row) => [row.storage_object_ref, fileRecord(row)]),
    );
    for (const document of result.rows) {
      const absolutePath = path.join(storageRoot, document.storage_object_ref);
      const stored = await readFile(absolutePath);
      // KYC-FILES: the volume holds only sealed bytes, never the upload.
      expect(stored.subarray(0, 5).toString("latin1")).toBe("PVKF\x01");
      for (const upload of uploads) {
        expect(stored.equals(upload)).toBe(false);
        expect(stored.includes(upload)).toBe(false);
      }
      const opened = testStore().open(records.get(document.storage_object_ref)!, stored);
      expect(opened.format).toBe("ENCRYPTED");
      const bytes = opened.plaintext;
      expect(expectedBytes.has(bytes.toString("base64"))).toBe(true);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(document.checksum);
      expect(bytes.length.toString()).toBe(document.size_bytes);
      expect((await stat(absolutePath)).mode & 0o777).toBe(0o600);
    }
    expect((await stat(path.join(storageRoot, caseId))).mode & 0o777).toBe(0o700);
    return result.rows;
  }

  async function realFilesystem() {
    return vi.importActual<typeof filesystem>("node:fs/promises");
  }

  function transactionFault(
    mode: "body" | "commit-before" | "commit-after" | "commit-after-rollback-fails",
  ) {
    const initiating = new Error(`Injected ${mode}`);
    const connect = () => database.client.pool.connect();
    // Keep read-only prechecks on the real pool; inject only transaction connections.
    transactionPool = Object.create(database.client.pool) as typeof database.client.pool;
    Object.defineProperty(transactionPool, "connect", {
      value: transactionConnect,
      configurable: true,
    });
    service = new DrizzleKycService({ ...database.client, pool: transactionPool });
    transactionConnect.mockImplementationOnce(async () => {
      const client = await connect();
      const originalQuery = client.query.bind(client);
      const query = (text: string, parameters?: unknown[]) => originalQuery(text, parameters);
      const release = client.release.bind(client);
      const spy = vi.spyOn(client, "query") as MockInstance<typeof query>;
      spy.mockImplementation(async (text: string, parameters?: unknown[]) => {
        if (mode === "body" && text.includes("INSERT INTO outbox_messages")) {
          // PostgreSQL really aborts the transaction after document inserts.
          try {
            await query("SELECT 1/0");
          } catch {
            throw initiating;
          }
        }
        if (text === "COMMIT") {
          if (mode === "commit-before") throw initiating;
          await query(text, parameters);
          throw initiating;
        }
        if (text === "ROLLBACK" && mode === "commit-after-rollback-fails") {
          throw new Error("Injected rollback connection failure");
        }
        return query(text, parameters);
      });
      vi.spyOn(client, "release").mockImplementationOnce((error) => {
        spy.mockRestore();
        release(error);
      });
      return client;
    });
    return initiating;
  }

  beforeAll(async () => {
    storageRoot = await mkdtemp(path.join(tmpdir(), "prop-venturas-kyc-"));
    process.env["KYC_PRIVATE_STORAGE_ROOT"] = storageRoot;
    process.env["KYC_DATA_ENCRYPTION_KEY_BASE64"] = Buffer.from(
      Array.from({ length: 32 }, (_, index) => index + 1),
    ).toString("base64");
    const config = loadDatabaseToolingConfig();
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
    service = new DrizzleKycService(database.client);
    await database.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,510001,'kyc@example.test','kyc@example.test','ACTIVE',$2,$2)`,
      [USER_ID, NOW],
    );
    await database.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,510002,'kyc-other@example.test','kyc-other@example.test','ACTIVE',$2,$2)`,
      [OTHER_USER_ID, NOW],
    );
    await database.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES ($1,'kyc-admin@example.test','kyc-admin@example.test','KYC Admin',
               'SUPER_ADMIN','ACTIVE',$2,$2)`,
      [ADMIN_ID, NOW],
    );
    await database.client.query(
      `INSERT INTO kyc_cases
         (id,user_id,trigger_type,source_challenge_id,status,created_at,submitted_at,reviewed_at,version)
       VALUES ($1,$2,'COMPETITION',NULL,'REQUIRED',$3,NULL,NULL,0)`,
      [CASE_ID, USER_ID, NOW],
    );
  }, 30_000);

  afterAll(async () => {
    delete process.env["KYC_PRIVATE_STORAGE_ROOT"];
    delete process.env["KYC_DATA_ENCRYPTION_KEY_BASE64"];
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
    if (storageRoot !== undefined) await rm(storageRoot, { recursive: true, force: true });
  });

  it("keeps immutable encrypted submissions, hides internal reasons, and rejects stale review", async () => {
    await expect(service.submit(USER_ID, CASE_ID, submission(), NOW)).resolves.toMatchObject({
      submissionNumber: 1,
      status: "SUBMITTED",
    });
    const encrypted = await database.client.query<
      { first_name_encrypted: string; storage_object_ref: string } & Record<string, unknown>
    >(
      `SELECT submission.first_name_encrypted,document.storage_object_ref
         FROM kyc_submissions submission JOIN kyc_documents document
           ON document.kyc_submission_id=submission.id
        WHERE submission.kyc_case_id=$1 LIMIT 1`,
      [CASE_ID],
    );
    expect(encrypted.rows[0]?.first_name_encrypted).not.toContain("Ada");
    expect(encrypted.rows[0]?.storage_object_ref).not.toContain(storageRoot);

    await service.startReview(CASE_ID, "1", NOW);
    const outcomes = await Promise.allSettled([
      service.decide({
        caseId: CASE_ID,
        expectedVersion: "2",
        adminId: ADMIN_ID,
        action: "REQUEST_RESUBMISSION",
        internalReason: "Government ID image is incomplete",
        customerSafeReason: "Please provide a complete government ID image.",
        requiredCorrections: ["Upload all four corners of the government ID"],
        decidedAt: NOW,
      }),
      service.decide({
        caseId: CASE_ID,
        expectedVersion: "2",
        adminId: ADMIN_ID,
        action: "APPROVE",
        internalReason: "Concurrent stale approval",
        customerSafeReason: null,
        requiredCorrections: [],
        decidedAt: NOW,
      }),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    const trader = await service.traderStatus(USER_ID);
    expect(trader).toMatchObject({ status: "RESUBMISSION_REQUIRED" });
    expect(JSON.stringify(trader)).not.toContain("Government ID image is incomplete");

    await service.submit(USER_ID, CASE_ID, submission("+15557654321"), NOW);
    const detail = await service.adminDetail(CASE_ID);
    expect(detail.submissions).toHaveLength(2);
    expect(detail.submissions[0]).toMatchObject({ firstName: "Ada", phone: "+15557654321" });
    // O-02: each KYC admin action writes one audit row in its own transaction.
    const audited = <Result>(requestId: string, run: () => Promise<Result>) =>
      runWithAdminAudit(
        {
          handler: "AdminKycApiController.test",
          surface: "ADMIN",
          action: "KYC_TEST",
          targetType: "KYC_CASE",
          routeTargetId: CASE_ID,
          ip: "203.0.113.30",
          userAgent: "kyc-audit-test",
          requestId,
          actor: { id: ADMIN_ID, role: "ADMIN" },
          recorded: 0,
        },
        run,
      );
    await audited("req-kyc-start", () => service.startReview(CASE_ID, "4", NOW));
    await expect(
      audited("req-kyc-decide", () =>
        service.decide({
          caseId: CASE_ID,
          expectedVersion: "5",
          adminId: ADMIN_ID,
          action: "APPROVE",
          internalReason: "Identity evidence verified",
          customerSafeReason: null,
          requiredCorrections: [],
          decidedAt: NOW,
          // F-03 (D-42): approval needs the recorded sanctions/PEP screening.
          screening: {
            outcome: "NO_MATCH",
            listsChecked: ["SANCTIONS_OFAC", "SANCTIONS_UN", "PEP"],
            reasonCodes: ["NO_HIT"],
          },
        }),
      ),
    ).resolves.toMatchObject({ status: "APPROVED" });

    const approved = await service.adminDetail(CASE_ID);
    const documentId = approved.submissions[0]?.documents[0]?.id;
    if (documentId === undefined) throw new Error("KYC document fixture missing");
    const access = await audited("req-kyc-access", () =>
      service.issueDocumentAccess({
        documentId,
        adminId: ADMIN_ID,
        adminSessionId: SESSION_ID,
        issuedAt: NOW,
      }),
    );
    const token = access.url.split("/").at(-1);
    if (token === undefined) throw new Error("KYC access token missing");
    const auditRows = await database.client.query<{
      request_id: string;
      before: unknown;
      after: Record<string, unknown>;
    }>("SELECT request_id,before,after FROM admin_audit_events ORDER BY occurred_at,id", []);
    expect(auditRows.rows.map((row) => row.request_id)).toEqual([
      "req-kyc-start",
      "req-kyc-decide",
      "req-kyc-access",
    ]);
    expect(auditRows.rows[1]).toMatchObject({
      before: { status: "UNDER_REVIEW" },
      after: { status: "APPROVED", action: "APPROVE" },
    });
    expect(auditRows.rows[2]?.after).toMatchObject({ documentId });
    // The document access token is a credential and never reaches the audit trail.
    expect(JSON.stringify(auditRows.rows)).not.toContain(token);
    const document = await service.readAuthorizedDocument({
      token,
      adminId: ADMIN_ID,
      adminSessionId: SESSION_ID,
      readAt: NOW,
    });
    // KYC-FILES: the download is the decrypted upload, with the unchanged type and file name.
    const uploaded = submission().documents.find(
      (candidate) => candidate.contentType === document.contentType,
    );
    if (uploaded === undefined) throw new Error("KYC download content type unexpected");
    expect(Buffer.from(document.bytes).equals(Buffer.from(uploaded.base64, "base64"))).toBe(true);
    const extension = { "application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg" }[
      uploaded.contentType
    ];
    expect(document.filename).toBe(`${uploaded.kind.toLowerCase()}.${extension}`);
    await expect(
      service.readAuthorizedDocument({
        token,
        adminId: ADMIN_ID,
        adminSessionId: SESSION_ID,
        readAt: new Date(NOW.getTime() + 5 * 60_000 + 1),
      }),
    ).rejects.toThrow("KYC_DOCUMENT_ACCESS_INVALID");
  });

  it("AC-01 rejects an unknown case before any filesystem operation or database write", async () => {
    const caseId = randomUUID();
    const before = await readdir(storageRoot);
    vi.mocked(filesystem.mkdir).mockClear();
    vi.mocked(filesystem.open).mockClear();
    await expect(service.submit(USER_ID, caseId, submission(), NOW)).rejects.toThrow(
      "KYC_CASE_NOT_AVAILABLE",
    );
    expect(filesystem.mkdir).not.toHaveBeenCalled();
    expect(filesystem.open).not.toHaveBeenCalled();
    expect(await readdir(storageRoot)).toEqual(before);
    const records = await database.client.query(
      "SELECT count(*)::int AS count FROM kyc_submissions WHERE kyc_case_id=$1",
      [caseId],
    );
    expect(records.rows).toEqual([{ count: 0 }]);
  });

  it("AC-02 rejects the wrong owner and preserves existing private files and rows", async () => {
    const caseId = await newCase();
    const directory = path.join(storageRoot, caseId);
    await mkdir(directory, { mode: 0o700 });
    const existing = path.join(directory, "other-request.bin");
    await writeFile(existing, "synthetic other request", { mode: 0o600 });
    vi.mocked(filesystem.mkdir).mockClear();
    vi.mocked(filesystem.open).mockClear();
    await expect(service.submit(OTHER_USER_ID, caseId, submission(), NOW)).rejects.toThrow(
      "KYC_CASE_NOT_AVAILABLE",
    );
    expect(filesystem.mkdir).not.toHaveBeenCalled();
    expect(filesystem.open).not.toHaveBeenCalled();
    expect(await readdir(directory)).toEqual(["other-request.bin"]);
    expect(await readFile(existing, "utf8")).toBe("synthetic other request");
    await expectNoRecords(caseId);
  });

  it.each(["SUBMITTED", "UNDER_REVIEW", "APPROVED", "REJECTED"])(
    "AC-03 rejects %s before staging",
    async (status) => {
      const caseId = await newCase(status);
      const before = await readdir(storageRoot);
      vi.mocked(filesystem.mkdir).mockClear();
      vi.mocked(filesystem.open).mockClear();
      await expect(service.submit(USER_ID, caseId, submission(), NOW)).rejects.toThrow(
        "KYC_SUBMISSION_NOT_ALLOWED",
      );
      expect(filesystem.mkdir).not.toHaveBeenCalled();
      expect(filesystem.open).not.toHaveBeenCalled();
      expect(await readdir(storageRoot)).toEqual(before);
      await expectNoRecords(caseId, status);
    },
  );

  it.each(["../escape", "/tmp/escape", `${CASE_ID}/../escape`, "invalid"])(
    "rejects direct-service path traversal identifier %s",
    async (caseId) => {
      vi.mocked(filesystem.mkdir).mockClear();
      vi.mocked(filesystem.open).mockClear();
      await expect(service.submit(USER_ID, caseId, submission(), NOW)).rejects.toThrow(
        "KYC_CASE_NOT_AVAILABLE",
      );
      expect(filesystem.mkdir).not.toHaveBeenCalled();
      expect(filesystem.open).not.toHaveBeenCalled();
    },
  );

  it("AC-04 removes the first written document and its newly created directory after decoding fails", async () => {
    const caseId = await newCase();
    const input = submission();
    input.documents[1]!.base64 = "invalid!";
    vi.mocked(filesystem.open).mockClear();
    await expect(service.submit(USER_ID, caseId, input, NOW)).rejects.toThrow(
      "KYC_DOCUMENT_ENCODING_INVALID",
    );
    expect(filesystem.open).toHaveBeenCalledTimes(1);
    await expect(stat(path.join(storageRoot, caseId))).rejects.toMatchObject({ code: "ENOENT" });
    await expectNoRecords(caseId);
  });

  it("AC-05 cleans actual partial writes while preserving another request's file", async () => {
    const caseId = await newCase();
    const directory = path.join(storageRoot, caseId);
    await mkdir(directory, { mode: 0o700 });
    const existing = path.join(directory, "other-request.bin");
    await writeFile(existing, "preserved");
    const actual = await realFilesystem();
    const initiating = new Error("Injected partial write failure");
    let opens = 0;
    let partialPath = "";
    vi.mocked(filesystem.open).mockImplementation(async (...args) => {
      const handle = await actual.open(...args);
      if (++opens === 2) {
        partialPath = String(args[0]);
        vi.spyOn(handle, "writeFile").mockImplementationOnce(async () => {
          await handle.write(Buffer.from("partial"));
          expect(await readFile(partialPath, "utf8")).toBe("partial");
          throw initiating;
        });
      }
      return handle;
    });
    await expect(service.submit(USER_ID, caseId, submission(), NOW)).rejects.toBe(initiating);
    expect(opens).toBe(2);
    expect(await readdir(directory)).toEqual(["other-request.bin"]);
    expect(await readFile(existing, "utf8")).toBe("preserved");
    await expect(stat(partialPath)).rejects.toMatchObject({ code: "ENOENT" });
    await expectNoRecords(caseId);
  });

  it("preserves a colliding file that exclusive open did not create", async () => {
    const caseId = await newCase();
    const actual = await realFilesystem();
    let collidingPath = "";
    vi.mocked(filesystem.open).mockImplementationOnce(async (...args) => {
      collidingPath = String(args[0]);
      await actual.writeFile(collidingPath, "another owner", { flag: "wx", mode: 0o600 });
      return actual.open(...args);
    });
    await expect(service.submit(USER_ID, caseId, submission(), NOW)).rejects.toMatchObject({
      code: "EEXIST",
    });
    expect(await readFile(collidingPath, "utf8")).toBe("another owner");
    expect(filesystem.unlink).not.toHaveBeenCalled();
    await expectNoRecords(caseId);
  });

  it("makes a newly created case directory entry durable by syncing the storage root", async () => {
    const caseId = await newCase();
    const actual = await realFilesystem();
    const synced: string[] = [];
    vi.mocked(filesystem.open).mockImplementation(async (...args) => {
      const handle = await actual.open(...args);
      const target = String(args[0]);
      const sync = handle.sync.bind(handle);
      vi.spyOn(handle, "sync").mockImplementation(async () => {
        synced.push(target);
        return sync();
      });
      return handle;
    });
    await service.submit(USER_ID, caseId, submission(), NOW);
    const directory = path.join(storageRoot, caseId);
    expect(synced.filter((target) => target === directory)).toHaveLength(1);
    expect(synced.at(-1)).toBe(storageRoot);
    expect(synced.indexOf(storageRoot)).toBeGreaterThan(synced.indexOf(directory));
  });

  it("removes the owned files and writes no rows when the case directory fsync fails", async () => {
    const caseId = await newCase();
    const directory = path.join(storageRoot, caseId);
    const actual = await realFilesystem();
    const initiating = Object.assign(new Error("Injected directory fsync failure"), {
      code: "EIO",
    });
    vi.mocked(filesystem.open).mockImplementation(async (...args) => {
      const handle = await actual.open(...args);
      if (String(args[0]) === directory) {
        vi.spyOn(handle, "sync").mockImplementationOnce(() => {
          throw initiating;
        });
      }
      return handle;
    });
    await expect(service.submit(USER_ID, caseId, submission(), NOW)).rejects.toBe(initiating);
    expect(filesystem.unlink).toHaveBeenCalledTimes(3);
    await expect(stat(directory)).rejects.toMatchObject({ code: "ENOENT" });
    await expectNoRecords(caseId);
  });

  it("handles case directory creation failure without touching existing directories", async () => {
    const caseId = await newCase();
    const actual = await realFilesystem();
    const initiating = Object.assign(new Error("Injected mkdir denial"), { code: "EACCES" });
    vi.mocked(filesystem.mkdir)
      .mockImplementationOnce(actual.mkdir)
      .mockRejectedValueOnce(initiating);
    await expect(service.submit(USER_ID, caseId, submission(), NOW)).rejects.toBe(initiating);
    expect(filesystem.open).not.toHaveBeenCalled();
    expect(filesystem.rmdir).not.toHaveBeenCalled();
    await expectNoRecords(caseId);
  });

  it("rejects a symlink case directory without writing through it", async () => {
    const caseId = await newCase();
    const target = await mkdtemp(path.join(storageRoot, "link-target-"));
    await symlink(target, path.join(storageRoot, caseId));
    await expect(service.submit(USER_ID, caseId, submission(), NOW)).rejects.toThrow(
      "KYC_STORAGE_REFERENCE_INVALID",
    );
    expect(await readdir(target)).toEqual([]);
    expect(filesystem.open).not.toHaveBeenCalled();
    expect(filesystem.rmdir).not.toHaveBeenCalled();
    await expectNoRecords(caseId);
  });

  it("AC-06 cleans files after a real PostgreSQL statement failure rolls back all inserted records", async () => {
    const caseId = await newCase();
    const initiating = transactionFault("body");
    await expect(service.submit(USER_ID, caseId, submission(), NOW)).rejects.toBe(initiating);
    await expectNoRecords(caseId);
    await expect(stat(path.join(storageRoot, caseId))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("AC-07 attempts every unlink, preserves the original error and logs only bounded diagnostics", async () => {
    const caseId = await newCase();
    const initiating = transactionFault("body");
    const log = vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    const unlinkFailure = Object.assign(new Error("must not log identity content"), {
      code: "EACCES",
    });
    vi.mocked(filesystem.unlink).mockRejectedValueOnce(unlinkFailure);
    await expect(service.submit(USER_ID, caseId, submission(), NOW)).rejects.toBe(initiating);
    expect(filesystem.unlink).toHaveBeenCalledTimes(3);
    expect(await readdir(path.join(storageRoot, caseId))).toHaveLength(1);
    expect(log).toHaveBeenCalledWith({
      message: "KYC staged file cleanup failed; reconciliation required",
      failedFileCount: 1,
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain(unlinkFailure.message);
    expect(JSON.stringify(log.mock.calls)).not.toContain(submission().firstName);
    expect(JSON.stringify(log.mock.calls)).not.toContain(pdf);
    await expectNoRecords(caseId);
  });

  it("keeps the initiating error when non-recursive directory cleanup fails and does not retry", async () => {
    const caseId = await newCase();
    const input = submission();
    input.documents[1]!.base64 = "invalid!";
    const log = vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    vi.mocked(filesystem.rmdir).mockRejectedValueOnce(
      Object.assign(new Error("denied"), { code: "EACCES" }),
    );
    await expect(service.submit(USER_ID, caseId, input, NOW)).rejects.toThrow(
      "KYC_DOCUMENT_ENCODING_INVALID",
    );
    expect(filesystem.rmdir).toHaveBeenCalledTimes(1);
    expect(await readdir(path.join(storageRoot, caseId))).toEqual([]);
    expect(log).toHaveBeenCalledWith("KYC empty directory cleanup failed; reconciliation required");
    await expectNoRecords(caseId);
  });

  it("AC-08 serializes competing submissions and the loser cannot delete winning documents", async () => {
    const caseId = await newCase();
    let arrivals = 0;
    let unblock!: () => void;
    const bothStaged = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    transactionPool = Object.create(database.client.pool) as typeof database.client.pool;
    Object.defineProperty(transactionPool, "connect", {
      value: transactionConnect,
      configurable: true,
    });
    service = new DrizzleKycService({ ...database.client, pool: transactionPool });
    transactionConnect.mockImplementation(async () => {
      // submit acquires its transaction connection only after all three files are staged.
      if (++arrivals === 2) unblock();
      await bothStaged;
      return database.client.pool.connect();
    });
    const outcomes = await Promise.allSettled([
      service.submit(USER_ID, caseId, submission(), NOW),
      service.submit(USER_ID, caseId, submission(), NOW),
    ]);
    expect(arrivals).toBe(2);
    expect(transactionConnect).toHaveBeenCalledTimes(2);
    expect(outcomes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = outcomes.find((result) => result.status === "rejected");
    expect(rejected).toMatchObject({
      status: "rejected",
      reason: new Error("KYC_SUBMISSION_NOT_ALLOWED"),
    });
    const state = await database.client.query(
      `SELECT status,version,(SELECT count(*)::int FROM kyc_submissions WHERE kyc_case_id=$1) AS submissions,
       (SELECT count(*)::int FROM outbox_messages WHERE aggregate_id=$1) AS events FROM kyc_cases WHERE id=$1`,
      [caseId],
    );
    expect(state.rows).toEqual([{ status: "SUBMITTED", version: "1", submissions: 1, events: 1 }]);
    expect(await readdir(path.join(storageRoot, caseId))).toHaveLength(3);
    await expectCommittedIntegrity(caseId);
  });

  it("AC-09 preserves historical committed evidence after failed resubmission", async () => {
    await expectCommittedIntegrity(CASE_ID, 6);
    const historical = (await service.adminDetail(CASE_ID)).submissions[1]!.documents[0]!;
    const access = await service.issueDocumentAccess({
      documentId: historical.id,
      adminId: ADMIN_ID,
      adminSessionId: SESSION_ID,
      issuedAt: NOW,
    });
    const token = access.url.split("/").at(-1)!;
    await expect(
      service.readAuthorizedDocument({
        token,
        adminId: ADMIN_ID,
        adminSessionId: SESSION_ID,
        readAt: NOW,
      }),
    ).resolves.toHaveProperty("bytes");
    const caseId = await newCase();
    await service.submit(USER_ID, caseId, submission(), NOW);
    const before = await expectCommittedIntegrity(caseId);
    await database.client.query("UPDATE kyc_cases SET status='RESUBMISSION_REQUIRED' WHERE id=$1", [
      caseId,
    ]);
    const input = submission();
    input.documents[1]!.base64 = "invalid!";
    await expect(service.submit(USER_ID, caseId, input, NOW)).rejects.toThrow(
      "KYC_DOCUMENT_ENCODING_INVALID",
    );
    expect(await expectCommittedIntegrity(caseId)).toEqual(before);
    expect(await readdir(path.join(storageRoot, caseId))).toHaveLength(3);
  });

  it.each(["commit-after", "commit-after-rollback-fails"] as const)(
    "AC-10 preserves truly committed files after %s response failure",
    async (mode) => {
      const caseId = await newCase();
      const initiating = transactionFault(mode);
      await expect(service.submit(USER_ID, caseId, submission(), NOW)).rejects.toBe(initiating);
      expect(filesystem.unlink).not.toHaveBeenCalled();
      await expectCommittedIntegrity(caseId);
      expect(await readdir(path.join(storageRoot, caseId))).toHaveLength(3);
    },
  );

  it("AC-10 deletes only authoritatively absent references after commit failed before PostgreSQL received it", async () => {
    const caseId = await newCase();
    const initiating = transactionFault("commit-before");
    await expect(service.submit(USER_ID, caseId, submission(), NOW)).rejects.toBe(initiating);
    expect(filesystem.unlink).toHaveBeenCalledTimes(3);
    await expectNoRecords(caseId);
    await expect(stat(path.join(storageRoot, caseId))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["commit-after", "commit-before"] as const)(
    "AC-10 retains uncertain files when authoritative evidence is unavailable after %s",
    async (mode) => {
      const caseId = await newCase();
      const initiating = transactionFault(mode);
      transactionConnect.mockRejectedValueOnce(new Error("Injected reconciliation outage"));
      const log = vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
      await expect(service.submit(USER_ID, caseId, submission(), NOW)).rejects.toBe(initiating);
      expect(filesystem.unlink).not.toHaveBeenCalled();
      expect(log).toHaveBeenCalledWith({
        message: "KYC commit outcome unavailable; retained files require reconciliation",
        retainedFileCount: 3,
      });
      if (mode === "commit-after") await expectCommittedIntegrity(caseId);
      else {
        await expectNoRecords(caseId);
        expect(await readdir(path.join(storageRoot, caseId))).toHaveLength(3);
      }
    },
  );

  it("AC-10 waits for the live submitting transaction before deciding whether files are committed", async () => {
    const caseId = await newCase();
    const held = await database.client.pool.connect();
    const originalHeldQuery = held.query.bind(held);
    const query = (text: string, parameters?: unknown[]) => originalHeldQuery(text, parameters);
    const release = held.release.bind(held);
    const initiating = new Error("Injected lost commit response with backend still active");
    let signalLock!: () => void;
    const lockRequested = new Promise<void>((resolve) => {
      signalLock = resolve;
    });
    transactionPool = Object.create(database.client.pool) as typeof database.client.pool;
    const connect = () => database.client.pool.connect();
    Object.defineProperty(transactionPool, "connect", {
      value: transactionConnect,
      configurable: true,
    });
    service = new DrizzleKycService({ ...database.client, pool: transactionPool });
    transactionConnect
      .mockReturnValueOnce(Promise.resolve(held))
      .mockImplementationOnce(async () => {
        const reader = await connect();
        const originalReadQuery = reader.query.bind(reader);
        const readQuery = (text: string, parameters?: unknown[]) =>
          originalReadQuery(text, parameters);
        const readRelease = reader.release.bind(reader);
        const readSpy = vi.spyOn(reader, "query") as MockInstance<typeof readQuery>;
        readSpy.mockImplementation(async (text: string, parameters?: unknown[]) => {
          const result = readQuery(text, parameters);
          if (text === "SELECT id FROM kyc_cases WHERE id=$1 FOR UPDATE") signalLock();
          return result;
        });
        vi.spyOn(reader, "release").mockImplementationOnce((error) => {
          readSpy.mockRestore();
          readRelease(error);
        });
        return reader;
      });
    const querySpy = vi.spyOn(held, "query") as MockInstance<typeof query>;
    querySpy.mockImplementation(async (text: string, parameters?: unknown[]) => {
      if (text === "COMMIT" || text === "ROLLBACK") throw initiating;
      return query(text, parameters);
    });
    // Keep this test backend alive to model a delayed server commit after the
    // application has already lost its connection. Production discards it.
    const releaseSpy = vi.spyOn(held, "release").mockImplementation(() => {});
    const log = vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    const outcome = Promise.allSettled([service.submit(USER_ID, caseId, submission(), NOW)]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        lockRequested,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error("Reconciliation did not acquire the case lock")),
            3000,
          );
        }),
      ]);
      expect(filesystem.unlink).not.toHaveBeenCalled();
      const invisible = await database.client.query(
        `SELECT count(*)::int AS count FROM kyc_documents d JOIN kyc_submissions s
         ON s.id=d.kyc_submission_id WHERE s.kyc_case_id=$1`,
        [caseId],
      );
      expect(invisible.rows).toEqual([{ count: 0 }]);
      expect(await readdir(path.join(storageRoot, caseId))).toHaveLength(3);
      await query("COMMIT");
      expect(await outcome).toEqual([{ status: "rejected", reason: initiating }]);
      expect(releaseSpy).toHaveBeenCalledWith(
        expect.objectContaining({ message: "KYC_TRANSACTION_CONNECTION_UNSAFE" }),
      );
      expect(log).toHaveBeenCalledWith("KYC transaction rollback failed; connection discarded");
      expect(filesystem.unlink).not.toHaveBeenCalled();
      await expectCommittedIntegrity(caseId);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      await query("ROLLBACK");
      querySpy.mockRestore();
      releaseSpy.mockRestore();
      release();
      await outcome;
    }
  });

  it("keeps a pre-existing empty case directory after a staging failure", async () => {
    const caseId = await newCase();
    const directory = path.join(storageRoot, caseId);
    await mkdir(directory, { mode: 0o700 });
    const before = await stat(directory);
    const input = submission();
    input.documents[1]!.base64 = "invalid!";
    await expect(service.submit(USER_ID, caseId, input, NOW)).rejects.toThrow(
      "KYC_DOCUMENT_ENCODING_INVALID",
    );
    expect(await readdir(directory)).toEqual([]);
    expect((await stat(directory)).ino).toBe(before.ino);
    expect(filesystem.rmdir).not.toHaveBeenCalled();
    await expectNoRecords(caseId);
  });

  it("never recursively removes a newly created directory populated by another request during cleanup", async () => {
    const caseId = await newCase();
    const actual = await realFilesystem();
    const directory = path.join(storageRoot, caseId);
    vi.mocked(filesystem.rmdir).mockImplementationOnce(async (target) => {
      await actual.writeFile(path.join(directory, "concurrent-request.bin"), "preserved", {
        flag: "wx",
      });
      return actual.rmdir(target);
    });
    const input = submission();
    input.documents[1]!.base64 = "invalid!";
    await expect(service.submit(USER_ID, caseId, input, NOW)).rejects.toThrow(
      "KYC_DOCUMENT_ENCODING_INVALID",
    );
    expect(filesystem.rmdir).toHaveBeenCalledTimes(1);
    expect(await readdir(directory)).toEqual(["concurrent-request.bin"]);
    expect(await readFile(path.join(directory, "concurrent-request.bin"), "utf8")).toBe(
      "preserved",
    );
    await expectNoRecords(caseId);
  });
  describe("KYC-FILES encryption at rest", () => {
    async function committedCase() {
      const caseId = await newCase();
      await service.submit(USER_ID, caseId, submission(), NOW);
      return documentRows(caseId);
    }

    it("refuses a sealed file copied over another document's path, and a flipped byte", async () => {
      const [first, second] = await committedCase();
      const firstPath = path.join(storageRoot, first!.storage_object_ref);
      const secondPath = path.join(storageRoot, second!.storage_object_ref);
      await copyFile(firstPath, secondPath);
      const moved = download(second!.id);
      await expect(moved).rejects.toBeInstanceOf(KycDocumentFileError);
      await expect(moved).rejects.toThrow("DOCUMENT_FILE_REJECTED");
      const flipped = await readFile(firstPath);
      flipped[flipped.length - 1] = flipped[flipped.length - 1]! ^ 0x01;
      await writeFile(firstPath, flipped);
      await expect(download(first!.id)).rejects.toThrow("DOCUMENT_FILE_REJECTED");
    });

    it("serves a raw legacy file equal to the upload and refuses another document's raw bytes", async () => {
      // Three JPEGs of one length: only the stored checksum tells them apart.
      const jpegOf = (marker: number) =>
        Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, marker, 0x4a, 0x46]);
      const uploads = new Map([
        ["GOVERNMENT_ID", jpegOf(1)],
        ["SELFIE", jpegOf(2)],
        ["PROOF_OF_ADDRESS", jpegOf(3)],
      ] as const);
      const caseId = await newCase();
      await service.submit(
        USER_ID,
        caseId,
        {
          ...submission(),
          documents: [...uploads].map(([kind, bytes]) => ({
            kind,
            contentType: "image/jpeg" as const,
            base64: bytes.toString("base64"),
          })),
        },
        NOW,
      );
      const [first, second] = await documentRows(caseId);
      await writeFile(
        path.join(storageRoot, first!.storage_object_ref),
        uploads.get(first!.document_type)!,
      );
      const legacy = await download(first!.id);
      expect(Buffer.from(legacy.bytes).equals(uploads.get(first!.document_type)!)).toBe(true);
      await writeFile(
        path.join(storageRoot, second!.storage_object_ref),
        uploads.get(first!.document_type)!,
      );
      await expect(download(second!.id)).rejects.toThrow("DOCUMENT_FILE_REJECTED");
    });

    it("refuses to serve a file when the key under the same id is different", async () => {
      const [first] = await committedCase();
      const kyc = loadApiConfig().dataProtection.kyc;
      const otherKey = new DrizzleKycService(database.client, {
        keyring: {
          current: { id: kyc.keyring.current.id, keyBase64: randomBytes(32).toString("base64") },
          previous: [],
        },
        storageRoot,
      });
      await expect(download(first!.id, otherKey)).rejects.toThrow("DOCUMENT_FILE_REJECTED");
      expect(Buffer.from((await download(first!.id)).bytes).length.toString()).toBe(
        first!.size_bytes,
      );
    });

    it("fails the upload, removes its files and writes no rows when fsync fails", async () => {
      const caseId = await newCase();
      const actual = await realFilesystem();
      const initiating = Object.assign(new Error("Injected fsync failure"), { code: "EIO" });
      let opens = 0;
      vi.mocked(filesystem.open).mockImplementation(async (...args) => {
        const handle = await actual.open(...args);
        if (++opens === 2) vi.spyOn(handle, "sync").mockRejectedValueOnce(initiating);
        return handle;
      });
      await expect(service.submit(USER_ID, caseId, submission(), NOW)).rejects.toBe(initiating);
      expect(opens).toBe(2);
      expect(filesystem.unlink).toHaveBeenCalledTimes(2);
      await expect(stat(path.join(storageRoot, caseId))).rejects.toMatchObject({ code: "ENOENT" });
      await expectNoRecords(caseId);
    });
  });
});
