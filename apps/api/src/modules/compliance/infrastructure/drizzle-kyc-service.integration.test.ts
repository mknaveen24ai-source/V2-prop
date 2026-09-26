import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DrizzleKycService } from "./drizzle-kyc-service.js";

const USER_ID = "51000000-0000-4000-8000-000000000001";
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

  beforeAll(async () => {
    storageRoot = await mkdtemp(path.join(tmpdir(), "pipzora-kyc-"));
    process.env["KYC_PRIVATE_STORAGE_ROOT"] = storageRoot;
    process.env["KYC_DATA_ENCRYPTION_KEY_BASE64"] = Buffer.alloc(32, 7).toString("base64");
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
    await service.startReview(CASE_ID, "4", NOW);
    await expect(
      service.decide({
        caseId: CASE_ID,
        expectedVersion: "5",
        adminId: ADMIN_ID,
        action: "APPROVE",
        internalReason: "Identity evidence verified",
        customerSafeReason: null,
        requiredCorrections: [],
        decidedAt: NOW,
      }),
    ).resolves.toMatchObject({ status: "APPROVED" });

    const approved = await service.adminDetail(CASE_ID);
    const documentId = approved.submissions[0]?.documents[0]?.id;
    if (documentId === undefined) throw new Error("KYC document fixture missing");
    const access = await service.issueDocumentAccess({
      documentId,
      adminId: ADMIN_ID,
      adminSessionId: SESSION_ID,
      issuedAt: NOW,
    });
    const token = access.url.split("/").at(-1);
    if (token === undefined) throw new Error("KYC access token missing");
    const document = await service.readAuthorizedDocument({
      token,
      adminId: ADMIN_ID,
      adminSessionId: SESSION_ID,
      readAt: NOW,
    });
    expect(typeof document.contentType).toBe("string");
    await expect(
      service.readAuthorizedDocument({
        token,
        adminId: ADMIN_ID,
        adminSessionId: SESSION_ID,
        readAt: new Date(NOW.getTime() + 5 * 60_000 + 1),
      }),
    ).rejects.toThrow("KYC_DOCUMENT_ACCESS_INVALID");
  });
});
