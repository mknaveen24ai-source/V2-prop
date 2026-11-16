import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { fundedTrader, idem } from "../lib/fixtures.mjs";
import { sql, state } from "../lib/stack.mjs";

// Minimal byte sequences carrying each format's magic number.
const b64 = (bytes) => Buffer.from(bytes).toString("base64");
const PNG = b64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG = b64([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
const PDF = b64([...Buffer.from("%PDF-1.4\n%binary\n")]);
const HTML = b64([...Buffer.from("<html><script>alert(1)</script></html>")]);
const SVG = b64([
  ...Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>'),
]);
// A real PDF header followed by HTML: a content-type polyglot.
const PDF_HTML = b64([...Buffer.from("%PDF-1.4\n<html><script>x</script></html>")]);

let trader;
let caseId;
const img = (overrides = {}) => ({ contentType: "image/png", base64: PNG, ...overrides });
// A GOVERNMENT_ID doc under test, with a valid SELFIE and PROOF_OF_ADDRESS alongside.
const docsWithId = (idDoc) => [
  { kind: "GOVERNMENT_ID", ...idDoc },
  { kind: "SELFIE", contentType: "image/jpeg", base64: JPEG },
  { kind: "PROOF_OF_ADDRESS", contentType: "application/pdf", base64: PDF },
];
const body = (documents, overrides = {}) => ({
  firstName: "K",
  lastName: "Y",
  dateOfBirth: "1990-01-01",
  residentialAddress: "1 Test Street",
  countryCode: "IN",
  phone: "+911234567890",
  documents,
  ...overrides,
});
const submit = (documents, overrides) =>
  trader.client.post(`/api/v1/kyc/${caseId}/submissions`, body(documents, overrides), idem());
const status = async () =>
  (await sql("SELECT status FROM kyc_cases WHERE id=$1", [caseId]))[0].status;

beforeAll(async () => {
  trader = await fundedTrader();
});
beforeEach(async () => {
  // Submission is single-shot, so each test gets a fresh REQUIRED case.
  caseId = randomUUID();
  await sql(
    "INSERT INTO kyc_cases(id,user_id,trigger_type,status,created_at,version) VALUES($1,$2,'COMPETITION','REQUIRED',prop_venturas_risk_now(),0)",
    [caseId, trader.userId],
  );
});

describe("[KYC uploads] document validation", () => {
  it("rejects the wrong number of documents", async () => {
    expect((await submit([{ kind: "GOVERNMENT_ID", ...img() }])).status).toBe(400);
    expect((await submit([...docsWithId(img()), { kind: "GOVERNMENT_ID", ...img() }])).status).toBe(
      400,
    );
    expect(await status()).toBe("REQUIRED");
  });

  it.each([
    ["text/html", HTML],
    ["image/svg+xml", SVG],
    ["application/octet-stream", PNG],
    ["image/gif", PNG],
  ])("rejects disallowed content type %s at the schema (400)", async (contentType, base64) => {
    expect((await submit(docsWithId({ contentType, base64 }))).status).toBe(400);
    expect(await status()).toBe("REQUIRED");
  });

  it("rejects an invalid-base64 document (409 at the service layer)", async () => {
    expect((await submit(docsWithId(img({ base64: "!!!!not-base64!!!!" })))).status).toBe(409);
    expect(await status()).toBe("REQUIRED");
  });

  it("rejects a trivially short document (400)", async () => {
    expect((await submit(docsWithId(img({ base64: "AA" })))).status).toBe(400);
  });

  it.each([
    ["null byte + traversal filename", "../../etc/passwd\u0000.png"],
    ["path traversal filename", "../../../../etc/passwd"],
  ])("rejects an extra client %s (strict schema)", async (_label, fileName) => {
    expect((await submit(docsWithId(img({ fileName })))).status).toBe(400);
    expect(await status()).toBe("REQUIRED");
  });

  it.each([
    ["HTML bytes declared as png", "image/png", HTML],
    ["HTML bytes declared as pdf", "application/pdf", HTML],
    ["SVG bytes declared as png", "image/png", SVG],
    ["png bytes declared as pdf", "application/pdf", PNG],
    ["pdf bytes declared as png", "image/png", PDF],
  ])(
    "rejects %s: declared type must match the magic bytes (409)",
    async (_label, contentType, base64) => {
      const response = await submit(docsWithId({ contentType, base64 }));
      expect(response.status).toBe(409);
      expect(await status()).toBe("REQUIRED");
    },
  );

  it("rejects a SELFIE supplied as a PDF", async () => {
    const response = await submit([
      { kind: "GOVERNMENT_ID", contentType: "application/pdf", base64: PDF },
      { kind: "SELFIE", contentType: "application/pdf", base64: PDF },
      { kind: "PROOF_OF_ADDRESS", contentType: "application/pdf", base64: PDF },
    ]);
    expect(response.status).toBe(409);
    expect(await status()).toBe("REQUIRED");
  });

  it("rejects an oversized document before storing it", async () => {
    const huge = Buffer.alloc(11 * 1024 * 1024, 0x41).toString("base64");
    const response = await submit(docsWithId(img({ base64: huge })));
    expect([400, 413]).toContain(response.status);
    expect(response.status).not.toBe(500);
    expect(await status()).toBe("REQUIRED");
  });

  it.fails(
    "[S-14] a PDF-header/HTML polyglot declared as application/pdf is not accepted",
    async () => {
      const response = await submit(
        docsWithId({ contentType: "application/pdf", base64: PDF_HTML }),
      );
      // Magic-byte validation only checks the %PDF- prefix, so a polyglot passes today.
      expect(response.status).toBeGreaterThanOrEqual(400);
    },
  );

  it("accepts three well-formed documents and stores UUID-only object refs", async () => {
    const response = await submit([
      { kind: "GOVERNMENT_ID", contentType: "image/png", base64: PNG },
      { kind: "SELFIE", contentType: "image/jpeg", base64: JPEG },
      { kind: "PROOF_OF_ADDRESS", contentType: "application/pdf", base64: PDF },
    ]);
    expect(response.status).toBe(201);
    expect(await status()).toBe("SUBMITTED");
    const refs = await sql(
      "SELECT d.storage_object_ref FROM kyc_documents d JOIN kyc_submissions s ON s.id=d.kyc_submission_id WHERE s.kyc_case_id=$1",
      [caseId],
    );
    expect(refs.length).toBe(3);
    for (const row of refs) expect(row.storage_object_ref).toMatch(/^[0-9a-f-]+\/[0-9a-f-]+\.bin$/);
    // KYC-FILES: the volume holds sealed files only, never the identity document itself.
    const signatures = [Buffer.from(PNG, "base64").subarray(0, 8), Buffer.from([0xff, 0xd8, 0xff])];
    for (const row of refs) {
      const stored = await readFile(join(state.kycRoot, row.storage_object_ref));
      expect(stored.subarray(0, 4).toString("ascii")).toBe("PVKF");
      for (const signature of [...signatures, Buffer.from("%PDF-")])
        expect(stored.subarray(0, signature.length).equals(signature)).toBe(false);
      expect(stored.includes(Buffer.from("%PDF-1.4"))).toBe(false);
    }
  });
});
