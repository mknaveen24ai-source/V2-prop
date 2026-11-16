import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open as openFile } from "node:fs/promises";
import path from "node:path";
import { Logger, type OnApplicationBootstrap } from "@nestjs/common";
import type { DataKeyring } from "@propfirm/config/server";
import type { DatabaseClient, QueryResultRow } from "@propfirm/database";
import { FileCipher, FileEncryptionError } from "../../../platform/security/file-encryption.js";
import type { KycDocumentKind } from "../domain/index.js";
import { KYC_DOCUMENT_MAX_BYTES } from "../domain/kyc-upload-limits.js";

/**
 * KYC-FILES (D-84, design 3.2 and 3.4): identity documents are sealed with the KYC keyring before
 * they reach the volume. The associated data binds each file to its case, submission, document,
 * slot and content type. The file header decides the format, not a database marker: a file without
 * the `PVKF` header is a legacy raw upload and is served only when its signature, length and SHA-256
 * equal the row (so a planted raw file must be byte-identical to the original upload).
 * Errors are codes only and never carry a path, a reference, a key id or file bytes.
 */

export const KYC_FILE_MAGIC = "PVKF";
export type KycContentType = "image/jpeg" | "image/png" | "application/pdf";
/** Largest sealed file: the upload cap plus the header (34 bytes plus a key id of up to 32). */
export const KYC_FILE_MAX_STORED_BYTES = KYC_DOCUMENT_MAX_BYTES + 66;
const STORAGE_REFERENCE = /^[0-9a-f-]{36}\/[0-9a-f-]{36}\.bin$/u;

export interface KycDocumentFileIdentity {
  readonly caseId: string;
  readonly submissionId: string;
  readonly documentId: string;
  readonly documentType: KycDocumentKind;
  readonly contentType: KycContentType;
}

export interface KycDocumentFileRecord extends KycDocumentFileIdentity {
  readonly storageObjectRef: string;
  readonly sizeBytes: string | bigint;
  readonly checksum: string | null;
}

export type KycDocumentFileReason =
  | "REFERENCE_INVALID"
  | "MISSING"
  | "NOT_REGULAR"
  | "OVERSIZE"
  | "IO"
  | "FILE_ENCRYPTED_VALUE_INVALID"
  | "FILE_ENCRYPTION_KEY_UNKNOWN"
  | "FILE_DECRYPT_FAILED"
  | "SIZE_MISMATCH"
  | "CHECKSUM_MISMATCH"
  | "LEGACY_MISMATCH";

/** `message` is the code; `reason` and `sealed` are code-only detail for operators and the start-up check. */
export class KycDocumentFileError extends Error {
  override readonly name = "KycDocumentFileError";

  constructor(
    code: "DOCUMENT_FILE_UNAVAILABLE" | "DOCUMENT_FILE_REJECTED",
    readonly reason: KycDocumentFileReason,
    readonly sealed: boolean,
  ) {
    super(code);
  }
}

const unavailable = (reason: KycDocumentFileReason) =>
  new KycDocumentFileError("DOCUMENT_FILE_UNAVAILABLE", reason, false);
const rejected = (reason: KycDocumentFileReason, sealed: boolean) =>
  new KycDocumentFileError("DOCUMENT_FILE_REJECTED", reason, sealed);

function filesystemCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

/** The upload signature rule (moved unchanged from `decodeDocument`). */
export function documentSignatureMatches(
  bytes: Buffer,
  contentType: string,
  documentType: KycDocumentKind,
): boolean {
  const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isPng =
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const isPdf = bytes.length >= 5 && bytes.subarray(0, 5).toString("ascii") === "%PDF-";
  const validMime =
    (contentType === "image/jpeg" && isJpeg) ||
    (contentType === "image/png" && isPng) ||
    (contentType === "application/pdf" && isPdf);
  return validMime && !(documentType === "SELFIE" && !isJpeg && !isPng);
}

export function kycFileContext(identity: KycDocumentFileIdentity): string {
  return [
    "kyc-document",
    "v1",
    identity.caseId.toLowerCase(),
    identity.submissionId.toLowerCase(),
    identity.documentId.toLowerCase(),
    identity.documentType,
    identity.contentType,
  ].join("|");
}

export interface OpenedKycDocument {
  readonly plaintext: Buffer;
  readonly format: "ENCRYPTED" | "LEGACY_RAW";
}

export class KycDocumentStore {
  readonly #cipher: FileCipher;

  constructor(
    keyring: DataKeyring,
    private readonly storageRoot: string,
  ) {
    this.#cipher = new FileCipher(keyring, KYC_FILE_MAGIC);
  }

  get keyId(): string {
    return this.#cipher.keyId;
  }

  isSealed(stored: Uint8Array): boolean {
    return this.#cipher.isSealed(stored);
  }

  sealedKeyId(stored: Uint8Array): string {
    return this.#cipher.keyIdOf(stored);
  }

  /** Pure: no filesystem access. */
  seal(identity: KycDocumentFileIdentity, plaintext: Buffer): Buffer {
    return this.#cipher.encrypt(plaintext, kycFileContext(identity));
  }

  open(record: KycDocumentFileRecord, stored: Buffer): OpenedKycDocument {
    const expectedSize = record.sizeBytes.toString();
    if (this.#cipher.isSealed(stored)) {
      let plaintext: Buffer;
      try {
        plaintext = this.#cipher.decrypt(stored, kycFileContext(record));
      } catch (error) {
        const code = error instanceof FileEncryptionError ? error.message : "";
        throw rejected(
          code === "FILE_ENCRYPTED_VALUE_INVALID" || code === "FILE_ENCRYPTION_KEY_UNKNOWN"
            ? code
            : "FILE_DECRYPT_FAILED",
          true,
        );
      }
      // Defence in depth: the row still describes the plaintext (this also proves the backfill).
      if (plaintext.length.toString() !== expectedSize) throw rejected("SIZE_MISMATCH", true);
      if (record.checksum !== null && sha256(plaintext) !== record.checksum)
        throw rejected("CHECKSUM_MISMATCH", true);
      return { plaintext, format: "ENCRYPTED" };
    }
    if (
      !documentSignatureMatches(stored, record.contentType, record.documentType) ||
      stored.length.toString() !== expectedSize ||
      // A raw file is trusted only against the recorded checksum; no checksum means no serving.
      record.checksum === null ||
      sha256(stored) !== record.checksum
    )
      throw rejected("LEGACY_MISMATCH", false);
    return { plaintext: stored, format: "LEGACY_RAW" };
  }

  /** The stored bytes of a referenced file, with the same guards as `read`. */
  async readStored(record: KycDocumentFileRecord): Promise<Buffer> {
    const reference = record.storageObjectRef;
    if (
      !STORAGE_REFERENCE.test(reference) ||
      reference.slice(0, reference.indexOf("/")) !== record.caseId.toLowerCase()
    )
      throw unavailable("REFERENCE_INVALID");
    let handle: Awaited<ReturnType<typeof openFile>>;
    try {
      handle = await openFile(
        path.join(this.storageRoot, reference),
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
    } catch (error) {
      // The fs error names the absolute path, so it is dropped (no `cause`).
      const code = filesystemCode(error);
      throw unavailable(code === "ENOENT" ? "MISSING" : code === "ELOOP" ? "NOT_REGULAR" : "IO");
    }
    try {
      const metadata = await handle.stat();
      if (!metadata.isFile()) throw unavailable("NOT_REGULAR");
      if (metadata.size > KYC_FILE_MAX_STORED_BYTES) throw unavailable("OVERSIZE");
      const stored = await handle.readFile();
      if (stored.length > KYC_FILE_MAX_STORED_BYTES) throw unavailable("OVERSIZE");
      return stored;
    } catch (error) {
      if (error instanceof KycDocumentFileError) throw error;
      throw unavailable("IO");
    } finally {
      await handle.close().catch(() => undefined);
    }
  }

  async read(record: KycDocumentFileRecord): Promise<OpenedKycDocument> {
    return this.open(record, await this.readStored(record));
  }
}

export interface KycDocumentFileRow extends QueryResultRow {
  readonly id: string;
  readonly kyc_submission_id: string;
  readonly kyc_case_id: string;
  readonly document_type: KycDocumentKind;
  readonly content_type: string;
  readonly storage_object_ref: string;
  readonly size_bytes: string | bigint;
  readonly checksum: string | null;
}

export const KYC_DOCUMENT_FILE_COLUMNS = `document.id,document.kyc_submission_id,
  submission.kyc_case_id,document.document_type,document.content_type,
  document.storage_object_ref,document.size_bytes,document.checksum`;

export function kycDocumentFileRecord(row: KycDocumentFileRow): KycDocumentFileRecord {
  return {
    caseId: row.kyc_case_id,
    submissionId: row.kyc_submission_id,
    documentId: row.id,
    documentType: row.document_type,
    contentType: row.content_type as KycContentType,
    storageObjectRef: row.storage_object_ref,
    sizeBytes: row.size_bytes,
    checksum: row.checksum,
  };
}

const STARTUP_SAMPLE_SIZE = 5;

export class KycFileStartupCheckError extends Error {
  override readonly name = "KycFileStartupCheckError";
  readonly code = "KYC_FILE_STARTUP_CHECK_FAILED";

  constructor(readonly reason: "FILE_DECRYPT_FAILED" | "FILE_ENCRYPTION_KEY_UNKNOWN") {
    super(`KYC_FILE_STARTUP_CHECK_FAILED: ${reason}`);
  }
}

/**
 * KYC-FILES design 6.2 (coordinator rule): before serving, open up to the 5 newest stored documents.
 * The API refuses to start only when at least one sealed file was checked and none of them decrypts
 * with the configured keyring (a wrong key under the right id, an unknown key id, or the wrong volume
 * holding someone else's files). Empty table passes. Missing, legacy or otherwise unusable files are
 * skipped with one code-only warning (counts and codes; never a path, an id or personal data).
 */
export class KycFileStartupCheck implements OnApplicationBootstrap {
  readonly #logger = new Logger(KycFileStartupCheck.name);

  constructor(
    private readonly database: Pick<DatabaseClient, "query">,
    private readonly store: KycDocumentStore,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const rows = await this.database.query<KycDocumentFileRow>(
      `SELECT ${KYC_DOCUMENT_FILE_COLUMNS}
         FROM kyc_documents document
         JOIN kyc_submissions submission ON submission.id=document.kyc_submission_id
        ORDER BY document.uploaded_at DESC, document.id DESC LIMIT $1`,
      [STARTUP_SAMPLE_SIZE],
    );
    let sealedChecked = 0;
    let decrypted = 0;
    let keyFailure: KycFileStartupCheckError["reason"] | undefined;
    const skipped: Record<string, number> = {};
    const skip = (code: string) => {
      skipped[code] = (skipped[code] ?? 0) + 1;
    };
    for (const row of rows.rows) {
      try {
        const { format } = await this.store.read(kycDocumentFileRecord(row));
        if (format === "ENCRYPTED") {
          sealedChecked += 1;
          decrypted += 1;
        } else skip("LEGACY_RAW");
      } catch (error) {
        if (!(error instanceof KycDocumentFileError)) throw error;
        skip(`${error.message}:${error.reason}`);
        if (
          error.sealed &&
          (error.reason === "FILE_DECRYPT_FAILED" || error.reason === "FILE_ENCRYPTION_KEY_UNKNOWN")
        ) {
          sealedChecked += 1;
          keyFailure ??= error.reason;
        } else if (
          error.sealed &&
          (error.reason === "SIZE_MISMATCH" || error.reason === "CHECKSUM_MISMATCH")
        ) {
          // The file authenticated, so the key is right; the row disagrees and is reported.
          sealedChecked += 1;
          decrypted += 1;
        }
      }
    }
    if (sealedChecked > 0 && decrypted === 0)
      throw new KycFileStartupCheckError(keyFailure ?? "FILE_DECRYPT_FAILED");
    if (Object.keys(skipped).length > 0)
      this.#logger.warn({
        message: "KYC file start-up check skipped files",
        checked: rows.rows.length,
        decrypted,
        skipped,
      });
  }
}
