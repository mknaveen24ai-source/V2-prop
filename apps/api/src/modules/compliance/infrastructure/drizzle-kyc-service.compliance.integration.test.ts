import { randomUUID } from "node:crypto";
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
import { DrizzleKycService, type KycScreeningInput } from "./drizzle-kyc-service.js";
import { seedKycEvidence } from "./kyc-evidence-fixture.js";

const USER_ID = "52000000-0000-4000-8000-000000000001";
const ADMIN_ID = "52000000-0000-4000-8000-000000000002";
const NOW = new Date("2026-09-21T08:00:00.000Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString("base64");
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString("base64");
const pdf = Buffer.from("%PDF-1.7\n", "ascii").toString("base64");

const clear: KycScreeningInput = {
  outcome: "NO_MATCH",
  listsChecked: ["SANCTIONS_OFAC", "SANCTIONS_UN", "PEP"],
  reasonCodes: ["NO_HIT"],
};

function submission(overrides: { dateOfBirth?: string; countryCode?: string } = {}) {
  return {
    firstName: "Ada",
    lastName: "Lovelace",
    dateOfBirth: overrides.dateOfBirth ?? "1990-01-02",
    residentialAddress: "1 Private Street, Zurich",
    countryCode: overrides.countryCode ?? "CH",
    phone: "+15551234567",
    documents: [
      { kind: "GOVERNMENT_ID" as const, contentType: "application/pdf" as const, base64: pdf },
      { kind: "SELFIE" as const, contentType: "image/jpeg" as const, base64: jpeg },
      { kind: "PROOF_OF_ADDRESS" as const, contentType: "image/png" as const, base64: png },
    ],
  };
}

/** F-03 (D-08, D-17, D-41, D-42) in the KYC service: age at submission and approval, screening. */
describe("KYC service compliance gates", () => {
  let database: IsolatedTestDatabase;
  let storageRoot: string;
  let service: DrizzleKycService;

  beforeAll(async () => {
    storageRoot = await mkdtemp(path.join(tmpdir(), "prop-venturas-kyc-gates-"));
    process.env["KYC_PRIVATE_STORAGE_ROOT"] = storageRoot;
    process.env["KYC_DATA_ENCRYPTION_KEY_BASE64"] = Buffer.from(
      Array.from({ length: 32 }, (_, index) => index + 1),
    ).toString("base64");
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    service = new DrizzleKycService(database.client);
    await database.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,520001,'kyc-gates@example.test','kyc-gates@example.test','ACTIVE',$2,$2)`,
      [USER_ID, NOW],
    );
    await database.client.query(
      `INSERT INTO trader_profiles
         (user_id,first_name,last_name,country_code,marketing_consent,terms_accepted_at,
          privacy_accepted_at,risk_disclosure_accepted_at,created_at,updated_at)
       VALUES ($1,'Ada','Lovelace','CH',false,$2,$2,$2,$2,$2)`,
      [USER_ID, NOW],
    );
    await database.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES ($1,'kyc-gates-admin@example.test','kyc-gates-admin@example.test','KYC Admin',
               'SUPER_ADMIN','ACTIVE',$2,$2)`,
      [ADMIN_ID, NOW],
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

  async function newCase(status = "REQUIRED", version = 0) {
    const caseId = randomUUID();
    await database.client.query(
      `INSERT INTO kyc_cases (id,user_id,trigger_type,status,created_at,version)
       VALUES ($1,$2,'COMPETITION',$3,$4,$5)`,
      [caseId, USER_ID, status, NOW, version],
    );
    return caseId;
  }

  /** A case under review whose single submission carries the given evidence (version 2). */
  async function caseUnderReview(evidence: { countryCode?: string; dateOfBirth?: string } = {}) {
    const caseId = await newCase("UNDER_REVIEW", 2);
    const submissionId = await seedKycEvidence(database.client, { kycCaseId: caseId, ...evidence });
    return { caseId, submissionId };
  }

  const decide = (
    caseId: string,
    action: "APPROVE" | "REJECT",
    screening?: KycScreeningInput,
    decidedAt = NOW,
  ) =>
    service.decide({
      caseId,
      expectedVersion: "2",
      adminId: ADMIN_ID,
      action,
      internalReason: "Identity evidence reviewed",
      customerSafeReason: action === "REJECT" ? "We could not verify your identity." : null,
      requiredCorrections: [],
      decidedAt,
      ...(screening === undefined ? {} : { screening }),
    });

  async function caseStatus(caseId: string) {
    const result = await database.client.query<{
      status: string;
      reviews: number;
      screens: number;
    }>(
      `SELECT status,
              (SELECT count(*)::int FROM kyc_reviews WHERE kyc_case_id=$1) AS reviews,
              (SELECT count(*)::int FROM kyc_screening_attestations WHERE kyc_case_id=$1) AS screens
         FROM kyc_cases WHERE id=$1`,
      [caseId],
    );
    return result.rows[0];
  }

  describe("submission date of birth", () => {
    it.each([
      ["a day short of 18", "2008-09-22", "KYC_UNDER_MINIMUM_AGE"],
      ["a minor", "2015-01-01", "KYC_UNDER_MINIMUM_AGE"],
      ["not a date", "1990-xx-02", "KYC_DATE_OF_BIRTH_INVALID"],
      ["an impossible day", "1990-02-30", "KYC_DATE_OF_BIRTH_INVALID"],
      ["in the future", "2999-01-01", "KYC_DATE_OF_BIRTH_INVALID"],
    ])("refuses %s (%s) and writes nothing", async (_label, dateOfBirth, code) => {
      const caseId = await newCase();
      await expect(
        service.submit(USER_ID, caseId, submission({ dateOfBirth }), NOW),
      ).rejects.toMatchObject({ code });
      expect(await caseStatus(caseId)).toMatchObject({ status: "REQUIRED" });
      const rows = await database.client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM kyc_submissions WHERE kyc_case_id=$1",
        [caseId],
      );
      expect(rows.rows[0]?.n).toBe(0);
    });

    it("accepts an applicant who turns 18 on the submission day", async () => {
      const caseId = await newCase();
      await expect(
        service.submit(USER_ID, caseId, submission({ dateOfBirth: "2008-09-21" }), NOW),
      ).resolves.toMatchObject({ status: "SUBMITTED" });
    });
  });

  describe("approval needs the recorded sanctions/PEP screening", () => {
    it("refuses an approval with no screening and leaves the case under review", async () => {
      const { caseId } = await caseUnderReview();
      await expect(decide(caseId, "APPROVE")).rejects.toMatchObject({
        code: "SANCTIONS_SCREENING_REQUIRED",
      });
      expect(await caseStatus(caseId)).toEqual({ status: "UNDER_REVIEW", reviews: 0, screens: 0 });
    });

    it.each(["SANCTIONS_MATCH", "PEP_MATCH", "POSSIBLE_MATCH"] as const)(
      "refuses an approval when the recorded outcome is %s",
      async (outcome) => {
        const { caseId } = await caseUnderReview();
        await expect(
          decide(caseId, "APPROVE", {
            outcome,
            listsChecked: ["SANCTIONS_OFAC", "PEP"],
            reasonCodes: ["ESCALATED_FOR_REVIEW"],
          }),
        ).rejects.toMatchObject({ code: "SANCTIONS_APPROVAL_BLOCKED" });
        expect(await caseStatus(caseId)).toEqual({
          status: "UNDER_REVIEW",
          reviews: 0,
          screens: 0,
        });
      },
    );

    it("approves with a no-match attestation bound to the review and the submission", async () => {
      const { caseId, submissionId } = await caseUnderReview();
      await expect(decide(caseId, "APPROVE", clear)).resolves.toMatchObject({
        status: "APPROVED",
      });
      expect(await caseStatus(caseId)).toEqual({ status: "APPROVED", reviews: 1, screens: 1 });
      const attestation = await database.client.query(
        `SELECT a.kyc_submission_id::text,a.admin_id::text,a.outcome,a.lists_checked,a.reason_codes,
                (a.kyc_review_id = r.id) AS bound_to_review
           FROM kyc_screening_attestations a JOIN kyc_reviews r ON r.kyc_case_id=a.kyc_case_id
          WHERE a.kyc_case_id=$1`,
        [caseId],
      );
      expect(attestation.rows).toEqual([
        {
          kyc_submission_id: submissionId,
          admin_id: ADMIN_ID,
          outcome: "NO_MATCH",
          lists_checked: ["SANCTIONS_OFAC", "SANCTIONS_UN", "PEP"],
          reason_codes: ["NO_HIT"],
          bound_to_review: true,
        },
      ]);
    });

    it("records a match found while rejecting, without approving", async () => {
      const { caseId } = await caseUnderReview();
      await expect(
        decide(caseId, "REJECT", {
          outcome: "SANCTIONS_MATCH",
          listsChecked: ["SANCTIONS_OFAC"],
          reasonCodes: ["CONFIRMED_HIT"],
        }),
      ).resolves.toMatchObject({ status: "REJECTED" });
      const stored = await database.client.query(
        "SELECT outcome FROM kyc_screening_attestations WHERE kyc_case_id=$1",
        [caseId],
      );
      expect(stored.rows).toEqual([{ outcome: "SANCTIONS_MATCH" }]);
    });

    it("does not require screening to reject", async () => {
      const { caseId } = await caseUnderReview();
      await expect(decide(caseId, "REJECT")).resolves.toMatchObject({ status: "REJECTED" });
      expect(await caseStatus(caseId)).toEqual({ status: "REJECTED", reviews: 1, screens: 0 });
    });

    it("refuses a no-match attestation that does not cover both sanctions and PEP lists", async () => {
      const { caseId } = await caseUnderReview();
      await expect(
        decide(caseId, "APPROVE", { outcome: "NO_MATCH", listsChecked: ["PEP"], reasonCodes: [] }),
      ).rejects.toMatchObject({ code: "KYC_SCREENING_COVERAGE_INCOMPLETE" });
      await expect(
        decide(caseId, "APPROVE", {
          outcome: "NO_MATCH",
          listsChecked: ["SANCTIONS_UN"],
          reasonCodes: [],
        }),
      ).rejects.toMatchObject({ code: "KYC_SCREENING_COVERAGE_INCOMPLETE" });
      expect(await caseStatus(caseId)).toEqual({ status: "UNDER_REVIEW", reviews: 0, screens: 0 });
    });
  });

  describe("approval re-checks the evidence", () => {
    it("re-reads the age from the decrypted date of birth (an under-18 submission inserted directly)", async () => {
      const { caseId } = await caseUnderReview({ dateOfBirth: "2008-09-22" });
      await expect(decide(caseId, "APPROVE", clear)).rejects.toMatchObject({
        code: "KYC_UNDER_MINIMUM_AGE",
      });
      expect(await caseStatus(caseId)).toEqual({ status: "UNDER_REVIEW", reviews: 0, screens: 0 });
      // Exactly 18 on the decision day passes; the clock is the decision time.
      const adult = await caseUnderReview({ dateOfBirth: "2008-09-21" });
      await expect(decide(adult.caseId, "APPROVE", clear)).resolves.toMatchObject({
        status: "APPROVED",
      });
    });

    it.each(["US", "KP", "RU"])(
      "refuses to approve a submission whose country is %s",
      async (countryCode) => {
        const { caseId } = await caseUnderReview({ countryCode });
        await expect(decide(caseId, "APPROVE", clear)).rejects.toMatchObject({
          code: "JURISDICTION_RESTRICTED",
        });
        expect(await caseStatus(caseId)).toMatchObject({ status: "UNDER_REVIEW", reviews: 0 });
        // Rejecting stays possible.
        await expect(decide(caseId, "REJECT")).resolves.toMatchObject({ status: "REJECTED" });
      },
    );

    it("refuses to approve while the trader profile country is restricted", async () => {
      const { caseId } = await caseUnderReview();
      await database.client.query("UPDATE trader_profiles SET country_code='IR' WHERE user_id=$1", [
        USER_ID,
      ]);
      try {
        await expect(decide(caseId, "APPROVE", clear)).rejects.toMatchObject({
          code: "JURISDICTION_RESTRICTED",
        });
      } finally {
        await database.client.query(
          "UPDATE trader_profiles SET country_code='CH' WHERE user_id=$1",
          [USER_ID],
        );
      }
    });
  });

  describe("admin detail compliance flags (D-41)", () => {
    it("flags Ukraine for a region check without blocking it", async () => {
      const { caseId } = await caseUnderReview({ countryCode: "UA" });
      const detail = await service.adminDetail(caseId);
      expect(detail.submissions[0]?.compliance).toEqual({
        countryRestricted: false,
        regionReviewRequired: true,
        ageCheck: "OK",
      });
      await expect(decide(caseId, "APPROVE", clear)).resolves.toMatchObject({
        status: "APPROVED",
      });
    });

    it("flags a restricted country and an under-18 date of birth for the reviewer", async () => {
      const restricted = await caseUnderReview({ countryCode: "RU" });
      expect((await service.adminDetail(restricted.caseId)).submissions[0]?.compliance).toEqual({
        countryRestricted: true,
        regionReviewRequired: false,
        ageCheck: "OK",
      });
      const minor = await caseUnderReview({ dateOfBirth: "2999-01-01" });
      expect((await service.adminDetail(minor.caseId)).submissions[0]?.compliance).toMatchObject({
        ageCheck: "IN_THE_FUTURE",
      });
    });

    it("lists the recorded screening attestations, newest first", async () => {
      const { caseId } = await caseUnderReview();
      await decide(caseId, "APPROVE", clear);
      await service.recordScreening({
        caseId,
        adminId: ADMIN_ID,
        screening: { outcome: "POSSIBLE_MATCH", listsChecked: ["PEP"], reasonCodes: [] },
        recordedAt: new Date(NOW.getTime() + 60_000),
      });
      const detail = await service.adminDetail(caseId);
      expect(detail.screeningAttestations.map((entry) => entry.outcome)).toEqual([
        "POSSIBLE_MATCH",
        "NO_MATCH",
      ]);
      // Codes only: the attestation holds no applicant name, free text or document data.
      expect(JSON.stringify(detail.screeningAttestations)).not.toContain("Ada");
    });
  });

  describe("recording a screening result afterwards", () => {
    it("is only allowed for an approved case", async () => {
      for (const status of ["REQUIRED", "SUBMITTED", "UNDER_REVIEW", "REJECTED"]) {
        const caseId = await newCase(status);
        await seedKycEvidence(database.client, { kycCaseId: caseId });
        await expect(
          service.recordScreening({ caseId, adminId: ADMIN_ID, screening: clear, recordedAt: NOW }),
        ).rejects.toMatchObject({ code: "KYC_SCREENING_NOT_ALLOWED" });
      }
      await expect(
        service.recordScreening({
          caseId: randomUUID(),
          adminId: ADMIN_ID,
          screening: clear,
          recordedAt: NOW,
        }),
      ).rejects.toThrow("KYC_CASE_NOT_FOUND");
    });

    it("appends a result to an approved case that predates the attestation", async () => {
      const caseId = await newCase("APPROVED", 3);
      const submissionId = await seedKycEvidence(database.client, { kycCaseId: caseId });
      await expect(
        service.recordScreening({ caseId, adminId: ADMIN_ID, screening: clear, recordedAt: NOW }),
      ).resolves.toMatchObject({ caseId, outcome: "NO_MATCH" });
      const stored = await database.client.query(
        "SELECT kyc_submission_id::text,kyc_review_id FROM kyc_screening_attestations WHERE kyc_case_id=$1",
        [caseId],
      );
      expect(stored.rows).toEqual([{ kyc_submission_id: submissionId, kyc_review_id: null }]);
    });
  });
});
