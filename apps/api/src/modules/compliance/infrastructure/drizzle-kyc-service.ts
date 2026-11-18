import { createHash, randomBytes, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rmdir, unlink } from "node:fs/promises";
import path from "node:path";
import { Logger } from "@nestjs/common";
import { loadApiConfig, type ApiConfig } from "@propfirm/config/server";
import { recordAdminAuditEvent } from "../../../platform/audit/index.js";
import { FieldCipher } from "../../../platform/security/field-encryption.js";
import {
  AccountRiskHoldError,
  withTransaction,
  type DatabaseClient,
  type QueryResultRow,
} from "@propfirm/database";
import { z } from "zod";
import {
  approvalBlockedByScreening,
  approvalNeedsScreening,
  assertCompleteKycEvidence,
  assertCountriesAllowed,
  assessDateOfBirth,
  isRestrictedCountry,
  kycDateOfBirthInvalid,
  requiresRegionReview,
  screeningClearanceReasonRequired,
  screeningCoverageIncomplete,
  screeningMatchNotClearable,
  screeningRecordNotAllowed,
  underMinimumAge,
  validateKycReviewEvidence,
  type KycDocumentKind,
} from "../domain/index.js";
import {
  evaluateScreeningCandidate,
  isoFromMicros,
  microsFromDate,
  type ScreeningEvaluation,
} from "../domain/screening-state.js";
import type { KycScreeningList, KycScreeningOutcome } from "@propfirm/database";
import { DrizzleUniversalFundedService } from "../../funded/infrastructure/index.js";
import {
  KYC_DOCUMENT_MAX_BYTES as MAX_DOCUMENT_BYTES,
  KYC_DOCUMENT_MAX_BASE64_CHARACTERS as MAX_DOCUMENT_BASE64_CHARACTERS,
} from "../domain/kyc-upload-limits.js";
import { screeningFact } from "./sanctions-screener.js";
import {
  KYC_DOCUMENT_FILE_COLUMNS,
  KycDocumentStore,
  documentSignatureMatches,
  kycDocumentFileRecord,
  type KycDocumentFileRow,
} from "./kyc-document-store.js";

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
  if (!documentSignatureMatches(bytes, input.contentType, input.kind)) {
    throw new Error("KYC_DOCUMENT_TYPE_INVALID");
  }
  return bytes;
}

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** F-03 (D-17, D-42): what the reviewer attests. Codes only, never names or free text. */
export interface KycScreeningInput {
  readonly outcome: KycScreeningOutcome;
  readonly listsChecked: readonly KycScreeningList[];
  readonly reasonCodes: readonly string[];
}

/** A "no match" must say that both a sanctions list and the PEP list were checked (also a DB check). */
function assertScreeningCoverage(screening: KycScreeningInput): void {
  if (screening.outcome !== "NO_MATCH") return;
  const sanctions = screening.listsChecked.some((list) => list.startsWith("SANCTIONS_"));
  if (!sanctions || !screening.listsChecked.includes("PEP")) throw screeningCoverageIncomplete();
}

/** F-04 (D-90): a no-match may be recorded while a match is in force only when it clears it. */
function assertClearanceAllowed(screening: ScreeningEvaluation): void {
  if (screening.before.state !== "MATCH") return;
  if (!screening.before.clearable) throw screeningMatchNotClearable();
  if (screening.after.state !== "CLEAR") throw screeningClearanceReasonRequired();
}

/** Throws the stable code for a date of birth that is invalid, in the future or under 18. */
function assertAdultDateOfBirth(dateOfBirth: string, now: Date): void {
  switch (assessDateOfBirth(dateOfBirth, now)) {
    case "OK":
      return;
    case "UNDER_MINIMUM_AGE":
      throw underMinimumAge();
    default:
      throw kycDateOfBirthInvalid();
  }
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
  readonly #cipher: FieldCipher;
  readonly #storageRoot: string;
  readonly #files: KycDocumentStore;

  constructor(
    private readonly database: DatabaseClient,
    protection: ApiConfig["dataProtection"]["kyc"] = loadApiConfig().dataProtection.kyc,
  ) {
    this.#cipher = new FieldCipher(protection.keyring, "base64");
    this.#storageRoot = protection.storageRoot;
    this.#files = new KycDocumentStore(protection.keyring, protection.storageRoot);
  }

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
    // F-03: server-side date-of-birth rules (real date, not in the future, at least 18).
    assertAdultDateOfBirth(input.dateOfBirth.trim(), submittedAt);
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
      firstNameEncrypted: this.#cipher.encrypt(input.firstName.trim()),
      lastNameEncrypted: this.#cipher.encrypt(input.lastName.trim()),
      dateOfBirthEncrypted: this.#cipher.encrypt(input.dateOfBirth.trim()),
      residentialAddressEncrypted: this.#cipher.encrypt(input.residentialAddress.trim()),
      countryCode: input.countryCode.trim().toUpperCase(),
      phoneEncrypted: this.#cipher.encrypt(input.phone.trim()),
      documentKinds: kinds,
    };
    assertCompleteKycEvidence(evidence);
    const root = this.#storageRoot;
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
      // KYC-FILES: the submission id is part of each file's associated data, so it exists first.
      const submissionId = randomUUID();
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
          // KYC-FILES: only sealed bytes reach the volume; the row is written after the fsync.
          await file.writeFile(
            this.#files.seal(
              {
                caseId,
                submissionId,
                documentId: id,
                documentType: document.kind,
                contentType: document.contentType,
              },
              bytes,
            ),
          );
          await file.sync();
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
      const directoryHandle = await open(
        caseDirectory,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      try {
        await directoryHandle.sync();
      } finally {
        await directoryHandle.close();
      }
      if (directoryCreated) {
        // A new case directory entry lives in the storage root: make that entry durable too.
        const rootHandle = await open(root, constants.O_RDONLY | constants.O_DIRECTORY);
        try {
          await rootHandle.sync();
        } finally {
          await rootHandle.close();
        }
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
      const dateOfBirth = this.#cipher.decrypt(submission.date_of_birth_encrypted);
      responseSubmissions.push(
        Object.freeze({
          id: submission.id,
          submissionNumber: submission.submission_number,
          firstName: this.#cipher.decrypt(submission.first_name_encrypted),
          lastName: this.#cipher.decrypt(submission.last_name_encrypted),
          dateOfBirth,
          residentialAddress: this.#cipher.decrypt(submission.residential_address_encrypted),
          countryCode: submission.country_code,
          phone: this.#cipher.decrypt(submission.phone_encrypted),
          submittedAt: submission.submitted_at.toISOString(),
          // F-03: what the reviewer must act on. Ukraine cannot be blocked by country code (D-41).
          compliance: Object.freeze({
            countryRestricted: isRestrictedCountry(submission.country_code),
            regionReviewRequired: requiresRegionReview(submission.country_code),
            ageCheck: assessDateOfBirth(dateOfBirth, new Date()),
          }),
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
    const attestations = await this.database.query<
      {
        id: string;
        kyc_submission_id: string;
        admin_id: string;
        outcome: string;
        lists_checked: string[];
        reason_codes: string[];
        attested_at: Date;
      } & QueryResultRow
    >(
      `SELECT id,kyc_submission_id,admin_id,outcome,lists_checked,reason_codes,attested_at
         FROM kyc_screening_attestations WHERE kyc_case_id=$1 ORDER BY attested_at DESC,id DESC`,
      [caseId],
    );
    return Object.freeze({
      caseId: kycCase.id,
      userId: kycCase.user_id,
      sourceChallengeId: kycCase.source_challenge_id,
      status: kycCase.status,
      version: kycCase.version.toString(),
      submissions: Object.freeze(responseSubmissions),
      screeningAttestations: Object.freeze(
        attestations.rows.map((attestation) =>
          Object.freeze({
            id: attestation.id,
            submissionId: attestation.kyc_submission_id,
            adminId: attestation.admin_id,
            outcome: attestation.outcome,
            listsChecked: attestation.lists_checked,
            reasonCodes: attestation.reason_codes,
            attestedAt: attestation.attested_at.toISOString(),
          }),
        ),
      ),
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
      await recordAdminAuditEvent(transaction, {
        before: { status: "SUBMITTED", version: expectedVersion },
        after: { status: "UNDER_REVIEW" },
      });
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
    readonly screening?: KycScreeningInput | undefined;
  }) {
    const evidence = validateKycReviewEvidence(
      input.action,
      {
        internalReason: input.internalReason,
        customerSafeReason: input.customerSafeReason,
      },
      input.requiredCorrections,
    );
    if (input.screening !== undefined) assertScreeningCoverage(input.screening);
    const status =
      input.action === "APPROVE"
        ? "APPROVED"
        : input.action === "REJECT"
          ? "REJECTED"
          : "RESUBMISSION_REQUIRED";
    const decision = await withTransaction(this.database.pool, async (transaction) => {
      const selected = await transaction.query<
        { id: string; user_id: string; status: string; version: string | bigint } & QueryResultRow
      >("SELECT id,user_id,status,version FROM kyc_cases WHERE id=$1 FOR UPDATE", [input.caseId]);
      const kycCase = selected.rows[0];
      if (
        kycCase === undefined ||
        kycCase.status !== "UNDER_REVIEW" ||
        kycCase.version.toString() !== input.expectedVersion
      ) {
        throw new Error("KYC_REVIEW_STALE");
      }
      const submission = await transaction.query<
        { id: string; country_code: string; date_of_birth_encrypted: string } & QueryResultRow
      >(
        `SELECT id,country_code,date_of_birth_encrypted FROM kyc_submissions
          WHERE kyc_case_id=$1 ORDER BY submission_number DESC LIMIT 1 FOR UPDATE`,
        [input.caseId],
      );
      const submissionRow = submission.rows[0];
      const submissionId = submissionRow?.id;
      if (submissionRow === undefined || submissionId === undefined) {
        throw new Error("KYC_SUBMISSION_NOT_FOUND");
      }
      // F-04 (D-90): any screening is recorded under the person's screening lock, against all of
      // the person's attestations.
      const screening =
        input.screening === undefined
          ? undefined
          : await this.#lockAndEvaluateScreening(
              transaction,
              kycCase.user_id,
              input.screening,
              input.decidedAt,
            );
      if (input.action === "APPROVE") {
        // F-03: approval re-checks the country and the age from the decrypted date of birth, and
        // needs the founder's recorded "screened against sanctions and PEP lists: no match".
        const profile = await transaction.query<{ country_code: string } & QueryResultRow>(
          `SELECT profile.country_code FROM trader_profiles profile
             JOIN kyc_cases kyc ON kyc.user_id=profile.user_id WHERE kyc.id=$1`,
          [input.caseId],
        );
        assertCountriesAllowed([
          ["KYC", submissionRow.country_code],
          ["PROFILE", profile.rows[0]?.country_code],
        ]);
        assertAdultDateOfBirth(
          this.#cipher.decrypt(submissionRow.date_of_birth_encrypted),
          input.decidedAt,
        );
        if (input.screening === undefined || screening === undefined) {
          throw approvalNeedsScreening();
        }
        if (input.screening.outcome !== "NO_MATCH") throw approvalBlockedByScreening();
        // F-04 (D-90): a match recorded earlier on any case of this person (also before a
        // resubmission) blocks approval until this no-match clears it as a false positive.
        if (screening.before.state === "MATCH" && !screening.before.clearable) {
          throw screeningMatchNotClearable();
        }
        if (screening.after.state !== "CLEAR") throw approvalBlockedByScreening();
      } else if (input.screening?.outcome === "NO_MATCH" && screening !== undefined) {
        // A reject or resubmission request carrying a no-match clears a match in force too, so the
        // same rule applies to it.
        assertClearanceAllowed(screening);
      }
      const reviewId = randomUUID();
      await transaction.query(
        `INSERT INTO kyc_reviews
           (id,kyc_case_id,submission_id,admin_id,decision,reason,customer_safe_reason,
            required_corrections,created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)`,
        [
          reviewId,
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
      if (input.screening !== undefined && screening !== undefined) {
        await this.#insertAttestation(transaction, {
          caseId: input.caseId,
          submissionId,
          reviewId,
          adminId: input.adminId,
          screening: input.screening,
          attestedAtMicros: screening.attestedAtMicros,
        });
      }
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
      await recordAdminAuditEvent(transaction, {
        before: { status: "UNDER_REVIEW", version: input.expectedVersion },
        after: {
          status,
          action: input.action,
          submissionId,
          reason: evidence.reasons.internalReason,
          requiredCorrections: evidence.requiredCorrections,
          screening:
            input.screening === undefined || screening === undefined
              ? null
              : {
                  outcome: input.screening.outcome,
                  listsChecked: input.screening.listsChecked,
                  reasonCodes: input.screening.reasonCodes,
                  clearedAttestationIds: screening.clearedAttestationIds,
                  attestedAt: isoFromMicros(screening.attestedAtMicros),
                },
        },
      });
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

  /**
   * F-04 (D-90): takes the person's screening lock, then evaluates the attestation about to be
   * recorded against every attestation of the person's KYC cases. Called after the caller's
   * `FOR UPDATE` on the case; nothing else takes this lock, so the order cannot deadlock. The stored
   * time is never earlier than the person's newest row (see `evaluateScreeningCandidate`).
   */
  async #lockAndEvaluateScreening(
    transaction: Pick<DatabaseClient, "query">,
    userId: string,
    screening: KycScreeningInput,
    givenAt: Date,
  ): Promise<ScreeningEvaluation> {
    await transaction.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      `kyc-screening:${userId}`,
    ]);
    const rows = await transaction.query<
      {
        id: string;
        outcome: string;
        reason_codes: string[];
        attested_at_micros: string;
      } & QueryResultRow
    >(
      `SELECT attestation.id::text,attestation.outcome,attestation.reason_codes,
              (extract(epoch FROM attestation.attested_at)*1000000)::bigint::text AS attested_at_micros
         FROM kyc_screening_attestations attestation
         JOIN kyc_cases kyc ON kyc.id=attestation.kyc_case_id
        WHERE kyc.user_id=$1`,
      [userId],
    );
    return evaluateScreeningCandidate(rows.rows.map(screeningFact), {
      outcome: screening.outcome,
      reasonCodes: screening.reasonCodes,
      givenAtMicros: microsFromDate(givenAt),
    });
  }

  async #insertAttestation(
    transaction: Pick<DatabaseClient, "query">,
    input: {
      readonly caseId: string;
      readonly submissionId: string;
      readonly reviewId: string | null;
      readonly adminId: string;
      readonly screening: KycScreeningInput;
      /** Exact microseconds since the epoch, stored without rounding. */
      readonly attestedAtMicros: bigint;
    },
  ): Promise<void> {
    await transaction.query(
      `INSERT INTO kyc_screening_attestations
         (id,kyc_case_id,kyc_submission_id,kyc_review_id,admin_id,outcome,lists_checked,
          reason_codes,attested_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7::text[],$8::text[],
               'epoch'::timestamptz + $9::bigint * interval '1 microsecond')`,
      [
        randomUUID(),
        input.caseId,
        input.submissionId,
        input.reviewId,
        input.adminId,
        input.screening.outcome,
        [...input.screening.listsChecked],
        [...input.screening.reasonCodes],
        input.attestedAtMicros.toString(),
      ],
    );
  }

  /**
   * Records a screening result for a case that is already approved: the cases approved before the
   * attestation existed, or a later match. A match blocks payout release until compliance review.
   */
  recordScreening(input: {
    readonly caseId: string;
    readonly adminId: string;
    readonly screening: KycScreeningInput;
    readonly recordedAt: Date;
  }) {
    assertScreeningCoverage(input.screening);
    return withTransaction(this.database.pool, async (transaction) => {
      const selected = await transaction.query<
        { status: string; user_id: string } & QueryResultRow
      >("SELECT status,user_id FROM kyc_cases WHERE id=$1 FOR UPDATE", [input.caseId]);
      const kycCase = selected.rows[0];
      if (kycCase === undefined) throw new Error("KYC_CASE_NOT_FOUND");
      if (kycCase.status !== "APPROVED") throw screeningRecordNotAllowed();
      const submission = await transaction.query<{ id: string } & QueryResultRow>(
        "SELECT id FROM kyc_submissions WHERE kyc_case_id=$1 ORDER BY submission_number DESC LIMIT 1",
        [input.caseId],
      );
      const submissionId = submission.rows[0]?.id;
      if (submissionId === undefined) throw new Error("KYC_SUBMISSION_NOT_FOUND");
      // F-04 (D-90): every result is recorded under the person's screening lock. A no-match while
      // a match of this person is in force must clear it explicitly (FALSE_POSITIVE_CLEARED); a
      // confirmed hit never clears.
      const screening = await this.#lockAndEvaluateScreening(
        transaction,
        kycCase.user_id,
        input.screening,
        input.recordedAt,
      );
      if (input.screening.outcome === "NO_MATCH") assertClearanceAllowed(screening);
      await this.#insertAttestation(transaction, {
        caseId: input.caseId,
        submissionId,
        reviewId: null,
        adminId: input.adminId,
        screening: input.screening,
        attestedAtMicros: screening.attestedAtMicros,
      });
      const recordedAt = isoFromMicros(screening.attestedAtMicros);
      await recordAdminAuditEvent(transaction, {
        after: {
          outcome: input.screening.outcome,
          listsChecked: input.screening.listsChecked,
          reasonCodes: input.screening.reasonCodes,
          clearedAttestationIds: screening.clearedAttestationIds,
          attestedAt: recordedAt,
          submissionId,
        },
      });
      return Object.freeze({
        caseId: input.caseId,
        outcome: input.screening.outcome,
        recordedAt,
      });
    });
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
    await withTransaction(this.database.pool, async (transaction) => {
      await transaction.query(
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
      // The access token itself is a credential and is never recorded.
      await recordAdminAuditEvent(transaction, {
        after: { documentId: input.documentId, expiresAt: expiresAt.toISOString() },
      });
    });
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
    const result = await this.database.query<KycDocumentFileRow>(
      `SELECT ${KYC_DOCUMENT_FILE_COLUMNS}
         FROM kyc_document_access_tokens access
         JOIN kyc_documents document ON document.id=access.document_id
         JOIN kyc_submissions submission ON submission.id=document.kyc_submission_id
        WHERE access.token_hash=$1 AND access.admin_id=$2 AND access.admin_session_id=$3
          AND access.expires_at>$4`,
      [tokenHash(input.token), input.adminId, input.adminSessionId, input.readAt],
    );
    const document = result.rows[0];
    if (document === undefined) throw new Error("KYC_DOCUMENT_ACCESS_INVALID");
    if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.bin$/u.test(document.storage_object_ref)) {
      throw new Error("KYC_STORAGE_REFERENCE_INVALID");
    }
    // KYC-FILES: decrypts a sealed file, or serves a legacy raw file only when it equals the upload.
    const { plaintext } = await this.#files.read(kycDocumentFileRecord(document));
    return Object.freeze({
      bytes: plaintext,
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
