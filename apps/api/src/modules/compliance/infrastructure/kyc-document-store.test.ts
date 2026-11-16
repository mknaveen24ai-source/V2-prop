import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DataKeyring } from "@propfirm/config/server";
import { KYC_DOCUMENT_MAX_BYTES } from "../domain/kyc-upload-limits.js";
import {
  KycDocumentFileError,
  KycDocumentStore,
  documentSignatureMatches,
  kycFileContext,
  type KycDocumentFileRecord,
} from "./kyc-document-store.js";

/** KYC-FILES design 3.2 and 3.4: seal on upload, open on download, legacy raw files by checksum. */

const keyring: DataKeyring = {
  current: { id: "k1", keyBase64: randomBytes(32).toString("base64") },
  previous: [],
};
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
const PDF = Buffer.from("%PDF-1.4\n%binary\n", "ascii");
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

function recordFor(
  plaintext: Buffer,
  overrides: Partial<KycDocumentFileRecord> = {},
): KycDocumentFileRecord {
  const caseId = overrides.caseId ?? randomUUID();
  const documentId = overrides.documentId ?? randomUUID();
  return {
    caseId,
    submissionId: randomUUID(),
    documentId,
    documentType: "GOVERNMENT_ID",
    contentType: "image/png",
    storageObjectRef: `${caseId}/${documentId}.bin`,
    sizeBytes: String(plaintext.length),
    checksum: sha256(plaintext),
    ...overrides,
  };
}

function rejection(run: () => unknown): KycDocumentFileError {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(KycDocumentFileError);
    return error as KycDocumentFileError;
  }
  throw new Error("expected a KycDocumentFileError");
}

describe("KYC-FILES document store", () => {
  let root: string;
  let store: KycDocumentStore;

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), "prop-venturas-kyc-store-"));
    store = new KycDocumentStore(keyring, root);
  });
  afterAll(async () => rm(root, { recursive: true, force: true }));

  async function place(record: KycDocumentFileRecord, bytes: Buffer) {
    await mkdir(path.join(root, record.caseId), { recursive: true, mode: 0o700 });
    await writeFile(path.join(root, record.storageObjectRef), bytes, { mode: 0o600 });
  }

  it.each([
    ["image/png", "PROOF_OF_ADDRESS", PNG],
    ["image/jpeg", "SELFIE", JPEG],
    ["application/pdf", "GOVERNMENT_ID", PDF],
  ] as const)("seals and opens a %s byte for byte", (contentType, documentType, plaintext) => {
    const record = recordFor(plaintext, { contentType, documentType });
    const sealed = store.seal(record, plaintext);
    expect(sealed.subarray(0, 5).toString("latin1")).toBe("PVKF\x01");
    for (const signature of [PNG.subarray(0, 8), JPEG.subarray(0, 4), Buffer.from("%PDF-1.4")])
      expect(sealed.includes(signature)).toBe(false);
    const opened = store.open(record, sealed);
    expect(opened.format).toBe("ENCRYPTED");
    expect(opened.plaintext.equals(plaintext)).toBe(true);
  });

  it.each(["caseId", "submissionId", "documentId", "documentType", "contentType"] as const)(
    "refuses a file moved to another document (changed %s)",
    (field) => {
      const record = recordFor(PNG, { contentType: "image/png", documentType: "PROOF_OF_ADDRESS" });
      const sealed = store.seal(record, PNG);
      const other: Record<string, string> = {
        caseId: randomUUID(),
        submissionId: randomUUID(),
        documentId: randomUUID(),
        documentType: "GOVERNMENT_ID",
        contentType: "image/jpeg",
      };
      const moved: KycDocumentFileRecord = { ...record, [field]: other[field] };
      const error = rejection(() => store.open(moved, sealed));
      expect(error.message).toBe("DOCUMENT_FILE_REJECTED");
      expect(error.sealed).toBe(true);
      expect(error.reason).toBe("FILE_DECRYPT_FAILED");
    },
  );

  it("accepts a legacy raw file only with the right signature, length and checksum", () => {
    const record = recordFor(PDF, { contentType: "application/pdf" });
    const opened = store.open(record, PDF);
    expect(opened.format).toBe("LEGACY_RAW");
    expect(opened.plaintext.equals(PDF)).toBe(true);
  });

  it("refuses a legacy raw file whose row has no checksum", () => {
    const record = recordFor(PDF, { contentType: "application/pdf", checksum: null });
    const error = rejection(() => store.open(record, PDF));
    expect([error.message, error.reason, error.sealed]).toEqual([
      "DOCUMENT_FILE_REJECTED",
      "LEGACY_MISMATCH",
      false,
    ]);
  });

  it("refuses a legacy raw file with a wrong checksum, length or signature", () => {
    const record = recordFor(PDF, { contentType: "application/pdf" });
    const cases: Array<[KycDocumentFileRecord, Buffer]> = [
      [{ ...record, checksum: sha256(PNG) }, PDF],
      [{ ...record, sizeBytes: String(PDF.length + 1) }, PDF],
      [{ ...record, documentType: "SELFIE" }, PDF],
      [{ ...record, contentType: "image/png" }, PDF],
      [recordFor(JPEG, { contentType: "image/jpeg", checksum: null }), PNG],
    ];
    for (const [candidate, bytes] of cases) {
      const error = rejection(() => store.open(candidate, bytes));
      expect(error.message).toBe("DOCUMENT_FILE_REJECTED");
      expect(error.sealed).toBe(false);
      expect(error.reason).toBe("LEGACY_MISMATCH");
    }
  });

  it("refuses an encrypted file whose size or checksum disagrees with its row", () => {
    const record = recordFor(JPEG, { contentType: "image/jpeg", documentType: "SELFIE" });
    const sealed = store.seal(record, JPEG);
    const size = rejection(() =>
      store.open({ ...record, sizeBytes: String(JPEG.length + 1) }, sealed),
    );
    expect([size.message, size.reason, size.sealed]).toEqual([
      "DOCUMENT_FILE_REJECTED",
      "SIZE_MISMATCH",
      true,
    ]);
    const checksum = rejection(() => store.open({ ...record, checksum: sha256(PNG) }, sealed));
    expect([checksum.message, checksum.reason, checksum.sealed]).toEqual([
      "DOCUMENT_FILE_REJECTED",
      "CHECKSUM_MISMATCH",
      true,
    ]);
    expect(store.open({ ...record, checksum: null }, sealed).plaintext.equals(JPEG)).toBe(true);
  });

  it("reads a sealed file and a legacy file from disk", async () => {
    const sealedRecord = recordFor(PNG);
    await place(sealedRecord, store.seal(sealedRecord, PNG));
    await expect(store.read(sealedRecord)).resolves.toMatchObject({ format: "ENCRYPTED" });
    const legacyRecord = recordFor(PNG);
    await place(legacyRecord, PNG);
    const legacy = await store.read(legacyRecord);
    expect(legacy.format).toBe("LEGACY_RAW");
    expect(legacy.plaintext.equals(PNG)).toBe(true);
  });

  it("reports unavailable files without the root or the reference in the error", async () => {
    const missing = recordFor(PNG);
    const link = recordFor(PNG);
    await place(link, PNG);
    const target = path.join(root, link.storageObjectRef);
    const linked = recordFor(PNG, { caseId: link.caseId });
    await symlink(target, path.join(root, linked.storageObjectRef));
    const directory = recordFor(PNG);
    await mkdir(path.join(root, directory.storageObjectRef), { recursive: true });
    const oversize = recordFor(PNG);
    await place(oversize, PNG);
    await truncate(path.join(root, oversize.storageObjectRef), KYC_DOCUMENT_MAX_BYTES + 67);
    const outside = { ...recordFor(PNG), storageObjectRef: "../escape.bin" };
    const otherCase = { ...recordFor(PNG), storageObjectRef: link.storageObjectRef };
    for (const record of [missing, linked, directory, oversize, outside, otherCase]) {
      const error = await store.read(record).then(
        () => undefined,
        (failure: unknown) => failure,
      );
      expect(error).toBeInstanceOf(KycDocumentFileError);
      const failure = error as KycDocumentFileError;
      expect(failure.message).toBe("DOCUMENT_FILE_UNAVAILABLE");
      const text = `${failure.message} ${String(failure.cause)} ${failure.stack ?? ""}`;
      for (const forbidden of [root, record.storageObjectRef, record.caseId, record.documentId])
        expect(text).not.toContain(forbidden);
    }
  });

  it("matches the old inline signature rules for every upload case of the security suite", () => {
    const HTML = Buffer.from("<html><script>alert(1)</script></html>");
    const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>');
    const POLYGLOT = Buffer.from("%PDF-1.4\n<html><script>x</script></html>");
    const samples = { PNG, JPEG, PDF, HTML, SVG, POLYGLOT, EMPTY: Buffer.alloc(0) };
    const legacy = (bytes: Buffer, contentType: string, kind: string) => {
      const isJpeg =
        bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
      const isPng =
        bytes.length >= 8 &&
        bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      const isPdf = bytes.length >= 5 && bytes.subarray(0, 5).toString("ascii") === "%PDF-";
      const validMime =
        (contentType === "image/jpeg" && isJpeg) ||
        (contentType === "image/png" && isPng) ||
        (contentType === "application/pdf" && isPdf);
      return validMime && !(kind === "SELFIE" && !isJpeg && !isPng);
    };
    for (const bytes of Object.values(samples))
      for (const contentType of [
        "image/png",
        "image/jpeg",
        "application/pdf",
        "text/html",
        "image/svg+xml",
      ])
        for (const kind of ["GOVERNMENT_ID", "SELFIE", "PROOF_OF_ADDRESS"] as const)
          expect(documentSignatureMatches(bytes, contentType, kind)).toBe(
            legacy(bytes, contentType, kind),
          );
  });

  it("builds the documented context with lowercase identifiers", () => {
    const caseId = randomUUID();
    const submissionId = randomUUID();
    const documentId = randomUUID();
    expect(
      kycFileContext({
        caseId: caseId.toUpperCase(),
        submissionId,
        documentId,
        documentType: "SELFIE",
        contentType: "image/jpeg",
      }),
    ).toBe(`kyc-document|v1|${caseId}|${submissionId}|${documentId}|SELFIE|image/jpeg`);
  });
});
