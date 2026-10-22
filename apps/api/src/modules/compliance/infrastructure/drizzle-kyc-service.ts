import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, rmdir, unlink } from "node:fs/promises";
import path from "node:path";
import { Logger } from "@nestjs/common";
import {
  AccountRiskHoldError,
  withTransaction,
  type DatabaseClient,
  type QueryResultRow,
} from "@propfirm/database";
import { z } from "zod";
import {
  assertCompleteKycEvidence,
  validateKycReviewEvidence,
  type KycDocumentKind,
} from "../domain/index.js";
import { DrizzleUniversalFundedService } from "../../funded/infrastructure/index.js";
import {
  KYC_DOCUMENT_MAX_BYTES as MAX_DOCUMENT_BYTES,
  KYC_DOCUMENT_MAX_BASE64_CHARACTERS as MAX_DOCUMENT_BASE64_CHARACTERS,
} from "../domain/kyc-upload-limits.js";

const ACCESS_TTL_MILLISECONDS = 5 * 60_000;
const caseIdSchema = z.string().uuid();

function filesystemCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

function assertSubmissionAllowed(kycCase: KycCaseRow | undefined, userId: string): void {
  if (kycCase === undefined || kycCase.user_id !== userId) {
    throw new Error("KYC_CASE_NOT_AVAILABLE");
  }
  if (kycCase.status !== "REQUIRED" && kycCase.status !== "RESUBMISSION_REQUIRED") {
    throw new Error("KYC_SUBMISSION_NOT_ALLOWED");
  }
}

interface KycCaseRow extends QueryResultRow {
  readonly id: string;
  readonly user_id: string;
  readonly status: string;
  readonly source_challenge_id: string | null;
  readonly created_at: Date;
  readonly submitted_at: Date | null;
  readonly reviewed_at: Date | null;
  readonly version: string | bigint;
}

interface KycSubmissionRow extends QueryResultRow {
  readonly id: string;
  readonly submission_number: number;
  readonly first_name_encrypted: string;
  readonly last_name_encrypted: string;
  readonly date_of_birth_encrypted: string;
  readonly residential_address_encrypted: string;
  readonly country_code: string;
  readonly phone_encrypted: string;
  readonly submitted_at: Date;
}

interface KycDocumentRow extends QueryResultRow {
  readonly id: string;
  readonly kyc_submission_id: string;
  readonly document_type: KycDocumentKind;
  readonly storage_object_ref: string;
  readonly content_type: string;
  readonly size_bytes: string | bigint;
  readonly checksum: string | null;
  readonly scan_status: string | null;
  readonly uploaded_at: Date;
}

function encryptionKey(): Buffer {
  const encoded = process.env["KYC_DATA_ENCRYPTION_KEY_BASE64"];
  if (encoded === undefined) throw new Error("KYC_DATA_ENCRYPTION_KEY_REQUIRED");
  const key = Buffer.from(encoded, "base64");
  if (key.length !== 32) throw new Error("KYC_DATA_ENCRYPTION_KEY_INVALID");
  return key;
}

function encrypt(value: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return `${iv.toString("base64")}.${cipher.getAuthTag().toString("base64")}.${encrypted.toString("base64")}`;
}

function decrypt(value: string): string {
  const [ivEncoded, tagEncoded, encryptedEncoded] = value.split(".");
  if (ivEncoded === undefined || tagEncoded === undefined || encryptedEncoded === undefined) {
    throw new Error("KYC_ENCRYPTED_VALUE_INVALID");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    encryptionKey(),
    Buffer.from(ivEncoded, "base64"),
  );
  decipher.setAuthTag(Buffer.from(tagEncoded, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(encryptedEncoded, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

function storageRoot(): string {
  const configured = process.env["KYC_PRIVATE_STORAGE_ROOT"];
  if (configured !== undefined && path.isAbsolute(configured)) return configured;
  if (process.env["NODE_ENV"] === "production") {
    throw new Error("KYC_PRIVATE_STORAGE_ROOT_REQUIRED");
  }
  return "/tmp/pipzora-private-kyc";
}

function decodeDocument(input: {
  readonly kind: KycDocumentKind;
  readonly contentType: string;
  readonly base64: string;
}): Buffer {
  if (input.base64.length === 0 || input.base64.length > MAX_DOCUMENT_BASE64_CHARACTERS) {
    throw new Error("KYC_DOCUMENT_SIZE_INVALID");
  }
  const bytes = Buffer.from(input.base64, "base64");
  if (
    bytes.length === 0 ||
    bytes.length > MAX_DOCUMENT_BYTES ||
    bytes.toString("base64").replace(/=+$/u, "") !== input.base64.replace(/=+$/u, "")
  ) {
    throw new Error("KYC_DOCUMENT_ENCODING_INVALID");
  }
  const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isPng =
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const isPdf = bytes.length >= 5 && bytes.subarray(0, 5).toString("ascii") === "%PDF-";
  const validMime =
    (input.contentType === "image/jpeg" && isJpeg) ||
    (input.contentType === "image/png" && isPng) ||
    (input.contentType === "application/pdf" && isPdf);
  if (!validMime || (input.kind === "SELFIE" && !isJpeg && !isPng)) {
    throw new Error("KYC_DOCUMENT_TYPE_INVALID");
  }
  return bytes;
}

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export interface KycSubmissionInput {
  readonly firstName: string;
  readonly lastName: string;
  readonly dateOfBirth: string;
  readonly residentialAddress: string;
  readonly countryCode: string;
  readonly phone: string;
  readonly documents: readonly {
    readonly kind: KycDocumentKind;
    readonly contentType: "image/jpeg" | "image/png" | "application/pdf";
    readonly base64: string;
  }[];
}

export class DrizzleKycService {
  readonly #logger = new Logger(DrizzleKycService.name);
  constructor(private readonly database: DatabaseClient) {}

  async traderStatus(userId: string) {
    const result = await this.database.query<
      KycCaseRow & {
        customer_safe_reason: string | null;
        required_corrections: unknown;
      }
    >(
      `SELECT kyc_case.id,kyc_case.user_id,kyc_case.status,kyc_case.source_challenge_id,
              kyc_case.created_at,kyc_case.submitted_at,kyc_case.reviewed_at,kyc_case.version,
              review.customer_safe_reason,review.required_corrections
         FROM kyc_cases kyc_case
         LEFT JOIN LATERAL (
           SELECT customer_safe_reason,required_corrections FROM kyc_reviews
            WHERE kyc_case_id=kyc_case.id ORDER BY created_at DESC LIMIT 1
         ) review ON true
        WHERE kyc_case.user_id=$1 ORDER BY kyc_case.created_at DESC LIMIT 1`,
      [userId],
    );
    const row = result.rows[0];
    if (row === undefined) return Object.freeze({ status: "NOT_REQUIRED" as const });
    return Object.freeze({
      caseId: row.id,
      status: row.status,
      sourceChallengeId: row.source_challenge_id,
      submittedAt: row.submitted_at?.toISOString() ?? null,
      reviewedAt: row.reviewed_at?.toISOString() ?? null,
      customerSafeReason: row.customer_safe_reason,
      requiredCorrections: Array.isArray(row.required_corrections)
        ? row.required_corrections.filter((value): value is string => typeof value === "string")
        : [],
      version: row.version.toString(),
    });
  }

  async submit(userId: string, caseId: string, input: KycSubmissionInput, submittedAt: Date) {
    if (!caseIdSchema.safeParse(caseId).success) throw new Error("KYC_CASE_NOT_AVAILABLE");
    const precheck = await this.database.query<KycCaseRow>(
      "SELECT id,user_id,status FROM kyc_cases WHERE id=$1",
      [caseId],
    );
    assertSubmissionAllowed(precheck.rows[0], userId);
    const kinds = input.documents.map((document) => document.kind);
    if (new Set(kinds).size !== 3 || input.documents.length !== 3) {
      throw new Error("KYC_DOCUMENT_SET_INVALID");
    }
    const evidence = {
      firstNameEncrypted: encrypt(input.firstName.trim()),
      lastNameEncrypted: encrypt(input.lastName.trim()),
      dateOfBirthEncrypted: encrypt(input.dateOfBirth.trim()),
      residentialAddressEncrypted: encrypt(input.residentialAddress.trim()),
      countryCode: input.countryCode.trim().toUpperCase(),
      phoneEncrypted: encrypt(input.phone.trim()),
      documentKinds: kinds,
    };
    assertCompleteKycEvidence(evidence);
    const root = storageRoot();
    const caseDirectory = path.join(root, caseId);
    let createdDirectory: { dev: number; ino: number } | undefined;
    const ownedFiles: Array<{ ref: string; absolutePath: string }> = [];
    let commitPossible = false;
    let operationError: unknown;
    const staged: Array<{
      readonly id: string;
      readonly kind: KycDocumentKind;
      readonly contentType: string;
      readonly bytes: Buffer;
      readonly ref: string;
      readonly absolutePath: string;
      readonly checksum: string;
    }> = [];
    try {
      await mkdir(root, { recursive: true, mode: 0o700 });
      let directoryCreated = false;
      try {
        await mkdir(caseDirectory, { mode: 0o700 });
        directoryCreated = true;
      } catch (error: unknown) {
        if (filesystemCode(error) !== "EEXIST") throw error;
      }
      const directory = await lstat(caseDirectory);
      if (!directory.isDirectory() || directory.isSymbolicLink()) {
        throw new Error("KYC_STORAGE_REFERENCE_INVALID");
      }
      if (directoryCreated) createdDirectory = { dev: directory.dev, ino: directory.ino };
      for (const document of input.documents) {
        const bytes = decodeDocument(document);
        const id = randomUUID();
        const ref = `${caseId}/${id}.bin`;
        const absolutePath = path.join(root, ref);
        const file = await open(
          absolutePath,
          constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
          0o600,
        );
        // Exclusive creation proves ownership before any potentially partial write.
        ownedFiles.push({ ref, absolutePath });
        try {
          await file.writeFile(bytes);
        } catch (error: unknown) {
          try {
            await file.close();
          } catch {
            this.#logger.error("KYC staging file close failed; reconciliation required");
          }
          throw error;
        }
        await file.close();
        staged.push({
          id,
          kind: document.kind,
          contentType: document.contentType,
          bytes,
          ref,
          absolutePath,
          checksum: createHash("sha256").update(bytes).digest("hex"),
        });
      }
      const client = await this.database.pool.connect();
      let discardConnection = false;
      try {
        await client.query("BEGIN");
        const transaction: Pick<DatabaseClient, "query"> = {
          query: (text, parameters) => client.query(text, [...parameters]),
        };
        const selected = await transaction.query<KycCaseRow>(
          `SELECT id,user_id,status,source_challenge_id,created_at,submitted_at,reviewed_at,version
             FROM kyc_cases WHERE id=$1 FOR UPDATE`,
          [caseId],
        );
        assertSubmissionAllowed(selected.rows[0], userId);
        const numberResult = await transaction.query<
          { submission_number: number } & QueryResultRow
        >(
          "SELECT COALESCE(MAX(submission_number),0)::int+1 AS submission_number FROM kyc_submissions WHERE kyc_case_id=$1",
          [caseId],
        );
        const submissionNumber = numberResult.rows[0]?.submission_number ?? 1;
        const submissionId = randomUUID();
        await transaction.query(
          `INSERT INTO kyc_submissions
             (id,kyc_case_id,submission_number,first_name_encrypted,last_name_encrypted,
              date_of_birth_encrypted,residential_address_encrypted,country_code,
              phone_encrypted,submitted_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            submissionId,
            caseId,
            submissionNumber,
            evidence.firstNameEncrypted,
            evidence.lastNameEncrypted,
            evidence.dateOfBirthEncrypted,
            evidence.residentialAddressEncrypted,
            evidence.countryCode,
            evidence.phoneEncrypted,
            submittedAt,
          ],
        );
        for (const document of staged) {
          await transaction.query(
            `INSERT INTO kyc_documents
               (id,kyc_submission_id,document_type,storage_object_ref,content_type,size_bytes,
                checksum,scan_status,uploaded_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,'MAGIC_VALIDATED',$8)`,
            [
              document.id,
              submissionId,
              document.kind,
              document.ref,
              document.contentType,
              document.bytes.length,
              document.checksum,
              submittedAt,
            ],
          );
        }
        const updated = await transaction.query(
          `UPDATE kyc_cases SET status='SUBMITTED',submitted_at=$2,reviewed_at=NULL,
                  version=version+1
            WHERE id=$1 AND status IN ('REQUIRED','RESUBMISSION_REQUIRED')`,
          [caseId, submittedAt],
        );
        if (updated.rowCount !== 1) throw new Error("KYC_SUBMISSION_CONFLICT");
        await transaction.query(
          `INSERT INTO outbox_messages
             (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,
              published_at,attempt_count)
           VALUES ($1,'KycSubmitted','KycCase',$2,$3::jsonb,$4,$4,NULL,0)`,
          [
            randomUUID(),
            caseId,
            JSON.stringify({ caseId, userId, submissionId, submissionNumber }),
            submittedAt,
          ],
        );
        const result = Object.freeze({ caseId, submissionNumber, status: "SUBMITTED" as const });
        // A COMMIT rejection cannot prove rollback, even if ROLLBACK succeeds.
        commitPossible = true;
        await client.query("COMMIT");
        return result;
      } catch (error: unknown) {
        operationError = error;
        try {
          await client.query("ROLLBACK");
        } catch {
          // Never return a possibly live failed transaction to the shared pool.
          discardConnection = true;
          this.#logger.error("KYC transaction rollback failed; connection discarded");
        }
        throw error;
      } finally {
        client.release(
          discardConnection ? new Error("KYC_TRANSACTION_CONNECTION_UNSAFE") : undefined,
        );
      }
    } catch (error: unknown) {
      let uncommitted = ownedFiles;
      if (commitPossible && ownedFiles.length > 0) {
        try {
          const committedRefs = await withTransaction(
            this.database.pool,
            async (transaction) => {
              // A plain SELECT could miss an in-flight COMMIT. This lock waits for
              // the submitting transaction to finish before reading its references.
              const locked = await transaction.query(
                "SELECT id FROM kyc_cases WHERE id=$1 FOR UPDATE",
                [caseId],
              );
              if (locked.rowCount !== 1) throw new Error("KYC_RECONCILIATION_CASE_UNAVAILABLE");
              const references = await transaction.query<
                { storage_object_ref: string } & QueryResultRow
              >(
                "SELECT storage_object_ref FROM kyc_documents WHERE storage_object_ref=ANY($1::text[])",
                [ownedFiles.map((document) => document.ref)],
              );
              return new Set(references.rows.map((document) => document.storage_object_ref));
            },
            { lockTimeoutMilliseconds: 5_000, statementTimeoutMilliseconds: 5_000 },
          );
          uncommitted = ownedFiles.filter((document) => !committedRefs.has(document.ref));
        } catch {
          uncommitted = [];
          this.#logger.error({
            message: "KYC commit outcome unavailable; retained files require reconciliation",
            retainedFileCount: ownedFiles.length,
          });
        }
      }
      const cleanup = await Promise.allSettled(
        uncommitted.map(async (document) => {
          try {
            await unlink(document.absolutePath);
          } catch (cleanupError: unknown) {
            if (filesystemCode(cleanupError) !== "ENOENT") throw cleanupError;
          }
        }),
      );
      const failedFileCount = cleanup.filter((result) => result.status === "rejected").length;
      if (failedFileCount > 0) {
        this.#logger.error({
          message: "KYC staged file cleanup failed; reconciliation required",
          failedFileCount,
        });
      }
      if (createdDirectory !== undefined) {
        try {
          const directory = await lstat(caseDirectory);
          if (directory.dev === createdDirectory.dev && directory.ino === createdDirectory.ino) {
            // Non-recursive removal is safe when another request has populated it.
            await rmdir(caseDirectory);
          }
        } catch (cleanupError: unknown) {
          if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(filesystemCode(cleanupError) ?? "")) {
            this.#logger.error("KYC empty directory cleanup failed; reconciliation required");
          }
        }
      }
      throw operationError ?? error;
    }
  }

  async adminQueue() {
    const result = await this.database.query<
      KycCaseRow & { email: string; submission_number: number | null }
    >(
      `SELECT kyc_case.id,kyc_case.user_id,kyc_case.status,kyc_case.source_challenge_id,
              kyc_case.created_at,kyc_case.submitted_at,kyc_case.reviewed_at,kyc_case.version,
              users.email_original AS email,submission.submission_number
         FROM kyc_cases kyc_case JOIN users ON users.id=kyc_case.user_id
         LEFT JOIN LATERAL (
           SELECT submission_number FROM kyc_submissions WHERE kyc_case_id=kyc_case.id
            ORDER BY submission_number DESC LIMIT 1
         ) submission ON true
        WHERE kyc_case.status IN ('SUBMITTED','UNDER_REVIEW','RESUBMISSION_REQUIRED')
        ORDER BY kyc_case.submitted_at NULLS LAST,kyc_case.id LIMIT 500`,
      [],
    );
    return Object.freeze(
      result.rows.map((row) =>
        Object.freeze({
          caseId: row.id,
          userId: row.user_id,
          email: row.email,
          status: row.status,
          submissionNumber: row.submission_number,
          submittedAt: row.submitted_at?.toISOString() ?? null,
          version: row.version.toString(),
        }),
      ),
    );
  }

  async adminDetail(caseId: string) {
    const caseResult = await this.database.query<KycCaseRow>(
      `SELECT id,user_id,status,source_challenge_id,created_at,submitted_at,reviewed_at,version
         FROM kyc_cases WHERE id=$1`,
      [caseId],
    );
    const kycCase = caseResult.rows[0];
    if (kycCase === undefined) throw new Error("KYC_CASE_NOT_FOUND");
    const submissions = await this.database.query<KycSubmissionRow>(
      `SELECT id,submission_number,first_name_encrypted,last_name_encrypted,
              date_of_birth_encrypted,residential_address_encrypted,country_code,
              phone_encrypted,submitted_at
         FROM kyc_submissions WHERE kyc_case_id=$1 ORDER BY submission_number DESC`,
      [caseId],
    );
    const documents =
      submissions.rows.length === 0
        ? []
        : (
            await this.database.query<KycDocumentRow>(
              `SELECT id,kyc_submission_id,document_type,storage_object_ref,content_type,
                      size_bytes,checksum,scan_status,uploaded_at
                 FROM kyc_documents
                WHERE kyc_submission_id=ANY($1::uuid[])
                ORDER BY kyc_submission_id,document_type`,
              [submissions.rows.map((submission) => submission.id)],
            )
          ).rows;
    const documentsBySubmission = new Map<string, KycDocumentRow[]>();
    for (const document of documents) {
      const grouped = documentsBySubmission.get(document.kyc_submission_id) ?? [];
      grouped.push(document);
      documentsBySubmission.set(document.kyc_submission_id, grouped);
    }
    const responseSubmissions = [];
    for (const submission of submissions.rows) {
      const submissionDocuments = documentsBySubmission.get(submission.id) ?? [];
      responseSubmissions.push(
        Object.freeze({
          id: submission.id,
          submissionNumber: submission.submission_number,
          firstName: decrypt(submission.first_name_encrypted),
          lastName: decrypt(submission.last_name_encrypted),
          dateOfBirth: decrypt(submission.date_of_birth_encrypted),
          residentialAddress: decrypt(submission.residential_address_encrypted),
          countryCode: submission.country_code,
          phone: decrypt(submission.phone_encrypted),
          submittedAt: submission.submitted_at.toISOString(),
          documents: Object.freeze(
            submissionDocuments.map((document) =>
              Object.freeze({
                id: document.id,
                kind: document.document_type,
                contentType: document.content_type,
                sizeBytes: document.size_bytes.toString(),
                checksum: document.checksum,
                validationStatus: document.scan_status,
                uploadedAt: document.uploaded_at.toISOString(),
              }),
            ),
          ),
        }),
      );
    }
    const reviews = await this.database.query<
      {
        id: string;
        submission_id: string;
        admin_id: string;
        decision: string;
        reason: string;
        customer_safe_reason: string | null;
        required_corrections: unknown;
        created_at: Date;
      } & QueryResultRow
    >(
      `SELECT id,submission_id,admin_id,decision,reason,customer_safe_reason,
              required_corrections,created_at FROM kyc_reviews
        WHERE kyc_case_id=$1 ORDER BY created_at DESC`,
      [caseId],
    );
    return Object.freeze({
      caseId: kycCase.id,
      userId: kycCase.user_id,
      sourceChallengeId: kycCase.source_challenge_id,
      status: kycCase.status,
      version: kycCase.version.toString(),
      submissions: Object.freeze(responseSubmissions),
      reviews: Object.freeze(
        reviews.rows.map((review) =>
          Object.freeze({
            id: review.id,
            submissionId: review.submission_id,
            adminId: review.admin_id,
            decision: review.decision,
            internalReason: review.reason,
            customerSafeReason: review.customer_safe_reason,
            requiredCorrections: review.required_corrections,
            createdAt: review.created_at.toISOString(),
          }),
        ),
      ),
    });
  }

  startReview(caseId: string, expectedVersion: string, reviewedAt: Date) {
    return withTransaction(this.database.pool, async (transaction) => {
      const updated = await transaction.query(
        `UPDATE kyc_cases SET status='UNDER_REVIEW',version=version+1
          WHERE id=$1 AND status='SUBMITTED' AND version=$2`,
        [caseId, BigInt(expectedVersion)],
      );
      if (updated.rowCount !== 1) throw new Error("KYC_REVIEW_STALE");
      return Object.freeze({
        caseId,
        status: "UNDER_REVIEW" as const,
        startedAt: reviewedAt.toISOString(),
      });
    });
  }

  async decide(input: {
    readonly caseId: string;
    readonly expectedVersion: string;
    readonly adminId: string;
    readonly action: "APPROVE" | "REJECT" | "REQUEST_RESUBMISSION";
    readonly internalReason: string;
    readonly customerSafeReason: string | null;
    readonly requiredCorrections: readonly string[];
    readonly decidedAt: Date;
  }) {
    const evidence = validateKycReviewEvidence(
      input.action,
      {
        internalReason: input.internalReason,
        customerSafeReason: input.customerSafeReason,
      },
      input.requiredCorrections,
    );
    const status =
      input.action === "APPROVE"
        ? "APPROVED"
        : input.action === "REJECT"
          ? "REJECTED"
          : "RESUBMISSION_REQUIRED";
    const decision = await withTransaction(this.database.pool, async (transaction) => {
      const selected = await transaction.query<
        { id: string; status: string; version: string | bigint } & QueryResultRow
      >("SELECT id,status,version FROM kyc_cases WHERE id=$1 FOR UPDATE", [input.caseId]);
      const kycCase = selected.rows[0];
      if (
        kycCase === undefined ||
        kycCase.status !== "UNDER_REVIEW" ||
        kycCase.version.toString() !== input.expectedVersion
      ) {
        throw new Error("KYC_REVIEW_STALE");
      }
      const submission = await transaction.query<{ id: string } & QueryResultRow>(
        "SELECT id FROM kyc_submissions WHERE kyc_case_id=$1 ORDER BY submission_number DESC LIMIT 1 FOR UPDATE",
        [input.caseId],
      );
      const submissionId = submission.rows[0]?.id;
      if (submissionId === undefined) throw new Error("KYC_SUBMISSION_NOT_FOUND");
      await transaction.query(
        `INSERT INTO kyc_reviews
           (id,kyc_case_id,submission_id,admin_id,decision,reason,customer_safe_reason,
            required_corrections,created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)`,
        [
          randomUUID(),
          input.caseId,
          submissionId,
          input.adminId,
          input.action,
          evidence.reasons.internalReason,
          evidence.reasons.customerSafeReason,
          JSON.stringify(evidence.requiredCorrections),
          input.decidedAt,
        ],
      );
      const updated = await transaction.query(
        `UPDATE kyc_cases SET status=$2,reviewed_at=$3,version=version+1
          WHERE id=$1 AND status='UNDER_REVIEW' AND version=$4`,
        [input.caseId, status, input.decidedAt, BigInt(input.expectedVersion)],
      );
      if (updated.rowCount !== 1) throw new Error("KYC_REVIEW_STALE");
      await transaction.query(
        `INSERT INTO outbox_messages
           (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,
            published_at,attempt_count)
         VALUES ($1,'KycReviewed','KycCase',$2,$3::jsonb,$4,$4,NULL,0)`,
        [
          randomUUID(),
          input.caseId,
          JSON.stringify({ caseId: input.caseId, submissionId, status, adminId: input.adminId }),
          input.decidedAt,
        ],
      );
      return Object.freeze({
        caseId: input.caseId,
        status,
        customerSafeReason: evidence.reasons.customerSafeReason,
        requiredCorrections: evidence.requiredCorrections,
      });
    });
    if (status !== "APPROVED") return decision;
    const source = await this.database.query<
      { source_challenge_id: string | null } & QueryResultRow
    >("SELECT source_challenge_id FROM kyc_cases WHERE id=$1", [input.caseId]);
    const sourceChallengeId = source.rows[0]?.source_challenge_id;
    if (sourceChallengeId === null || sourceChallengeId === undefined) return decision;
    try {
      const funded = await new DrizzleUniversalFundedService(
        this.database,
      ).ensureForApprovedChallenge(sourceChallengeId, input.decidedAt);
      return Object.freeze({ ...decision, funded });
    } catch (error: unknown) {
      // The KYC decision is committed. Funded creation waits for the source evaluation's risk
      // outcome; an authorized hold resolution resumes it (RiskHoldsService).
      if (!(error instanceof AccountRiskHoldError)) throw error;
      return Object.freeze({ ...decision, funded: null, fundedDeferred: error.code });
    }
  }

  async issueDocumentAccess(input: {
    readonly documentId: string;
    readonly adminId: string;
    readonly adminSessionId: string;
    readonly issuedAt: Date;
  }) {
    const exists = await this.database.query<{ exists: boolean } & QueryResultRow>(
      "SELECT EXISTS (SELECT 1 FROM kyc_documents WHERE id=$1) AS exists",
      [input.documentId],
    );
    if (!(exists.rows[0]?.exists ?? false)) throw new Error("KYC_DOCUMENT_NOT_FOUND");
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(input.issuedAt.getTime() + ACCESS_TTL_MILLISECONDS);
    await this.database.query(
      `INSERT INTO kyc_document_access_tokens
         (id,token_hash,document_id,admin_id,admin_session_id,expires_at,created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        randomUUID(),
        tokenHash(token),
        input.documentId,
        input.adminId,
        input.adminSessionId,
        expiresAt,
        input.issuedAt,
      ],
    );
    return Object.freeze({
      url: `/api/v1/admin/kyc/document-access/${token}`,
      expiresAt: expiresAt.toISOString(),
    });
  }

  async readAuthorizedDocument(input: {
    readonly token: string;
    readonly adminId: string;
    readonly adminSessionId: string;
    readonly readAt: Date;
  }) {
    const result = await this.database.query<KycDocumentRow>(
      `SELECT document.id,document.document_type,document.storage_object_ref,
              document.content_type,document.size_bytes,document.checksum,document.scan_status,
              document.uploaded_at
         FROM kyc_document_access_tokens access
         JOIN kyc_documents document ON document.id=access.document_id
        WHERE access.token_hash=$1 AND access.admin_id=$2 AND access.admin_session_id=$3
          AND access.expires_at>$4`,
      [tokenHash(input.token), input.adminId, input.adminSessionId, input.readAt],
    );
    const document = result.rows[0];
    if (document === undefined) throw new Error("KYC_DOCUMENT_ACCESS_INVALID");
    if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.bin$/u.test(document.storage_object_ref)) {
      throw new Error("KYC_STORAGE_REFERENCE_INVALID");
    }
    return Object.freeze({
      bytes: await readFile(path.join(storageRoot(), document.storage_object_ref)),
      contentType: document.content_type,
      filename: `${document.document_type.toLowerCase()}.${
        document.content_type === "application/pdf"
          ? "pdf"
          : document.content_type === "image/png"
            ? "png"
            : "jpg"
      }`,
    });
  }
}
