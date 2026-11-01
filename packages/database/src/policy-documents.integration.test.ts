import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "./migrations/migrate.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import { withTransaction } from "./transactions/index.js";

const folder = fileURLToPath(new URL("./migrations", import.meta.url));
const CREATED_AT = "2026-10-25T10:00:00.000Z";
const ERASURE_ID = "018f47a4-7f2c-7b10-9f3b-00000000e001";

async function sha256Hex(database: IsolatedTestDatabase, content: string): Promise<string> {
  const result = await database.client.query<{ digest: string }>(
    "SELECT encode(sha256(convert_to($1::text, 'UTF8')), 'hex') AS digest",
    [content],
  );
  return result.rows[0]?.digest ?? "";
}

async function insertUser(database: IsolatedTestDatabase, withProfile: Date | null) {
  const id = randomUUID();
  await database.client.query(
    `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
     VALUES($1,(SELECT COALESCE(max(display_number),0)+1 FROM users),$2,$2,'ACTIVE',$3,$3)`,
    [id, `${id}@policy.test`, CREATED_AT],
  );
  if (withProfile !== null) {
    await database.client.query(
      `INSERT INTO trader_profiles(user_id,first_name,last_name,country_code,terms_accepted_at,
         privacy_accepted_at,risk_disclosure_accepted_at,created_at,updated_at)
       VALUES($1,'A','B','IN',$2,$3,$4,$2,$2)`,
      [
        id,
        withProfile,
        new Date(withProfile.getTime() + 1_000),
        new Date(withProfile.getTime() + 2_000),
      ],
    );
  }
  return id;
}

describe("L-03 migration 0054 legacy backfill", () => {
  let temporary: string;
  let historical: string;
  let database: IsolatedTestDatabase;

  beforeAll(async () => {
    temporary = await mkdtemp(join(tmpdir(), "prop-venturas-policy-backfill-"));
    historical = join(temporary, "migrations");
    await mkdir(join(historical, "meta"), { recursive: true });
    const journal = JSON.parse(await readFile(join(folder, "meta/_journal.json"), "utf8")) as {
      entries: { idx: number; tag: string }[];
    };
    journal.entries = journal.entries.filter((entry) => entry.idx < 54);
    for (const entry of journal.entries) {
      await copyFile(join(folder, entry.tag + ".sql"), join(historical, entry.tag + ".sql"));
    }
    await writeFile(join(historical, "meta/_journal.json"), JSON.stringify(journal));
  });

  beforeEach(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: historical,
    });
  }, 30_000);

  afterEach(async () => {
    if (database) {
      await database.close();
      await database.destroy();
    }
  });

  afterAll(async () => {
    if (temporary) await rm(temporary, { recursive: true, force: true });
  });

  it("links every existing profile's three accepted_at columns to a legacy-unversioned version", async () => {
    const firstAccepted = new Date("2026-03-01T08:00:00.000Z");
    const secondAccepted = new Date("2026-06-15T09:30:00.000Z");
    const first = await insertUser(database, firstAccepted);
    const second = await insertUser(database, secondAccepted);
    await insertUser(database, null);

    await applyMigrations({ database: database.client.db, migrationsFolder: folder });

    const documents = await database.client.query<{
      document_type: string;
      version: string;
      published: boolean;
      effective: boolean;
    }>(
      `SELECT document_type,version,published_at IS NOT NULL AS published,
              effective_at IS NOT NULL AS effective
         FROM policy_documents ORDER BY document_type`,
      [],
    );
    expect(documents.rows).toEqual([
      {
        document_type: "PRIVACY",
        version: "legacy-unversioned",
        published: true,
        effective: true,
      },
      {
        document_type: "RISK_DISCLOSURE",
        version: "legacy-unversioned",
        published: true,
        effective: true,
      },
      {
        document_type: "TERMS",
        version: "legacy-unversioned",
        published: true,
        effective: true,
      },
    ]);

    const acceptances = await database.client.query<{
      user_id: string;
      document_type: string;
      version: string;
      accepted_at: Date;
      context: string;
      ip: string | null;
      user_agent: string | null;
      hash_matches: boolean;
    }>(
      `SELECT acceptance.user_id,acceptance.document_type,acceptance.version,acceptance.accepted_at,
              acceptance.context,acceptance.ip::text AS ip,acceptance.user_agent,
              acceptance.content_sha256=document.content_sha256 AS hash_matches
         FROM policy_acceptances acceptance
         JOIN policy_documents document ON document.id=acceptance.document_id
        ORDER BY acceptance.user_id,acceptance.document_type`,
      [],
    );
    // Two profiles x three document types; the profile-less user gets nothing.
    expect(acceptances.rows).toHaveLength(6);
    for (const row of acceptances.rows) {
      expect(row.version).toBe("legacy-unversioned");
      expect(row.context).toBe("LEGACY_BACKFILL");
      expect(row.ip).toBeNull();
      expect(row.user_agent).toBeNull();
      expect(row.hash_matches).toBe(true);
    }
    const acceptedAt = (userId: string, type: string) =>
      acceptances.rows.find((row) => row.user_id === userId && row.document_type === type)
        ?.accepted_at;
    expect(acceptedAt(first, "TERMS")).toEqual(firstAccepted);
    expect(acceptedAt(first, "PRIVACY")).toEqual(new Date(firstAccepted.getTime() + 1_000));
    expect(acceptedAt(first, "RISK_DISCLOSURE")).toEqual(new Date(firstAccepted.getTime() + 2_000));
    expect(acceptedAt(second, "TERMS")).toEqual(secondAccepted);
  });

  it("creates no document or acceptance for REFUND or PAYOUT", async () => {
    await insertUser(database, new Date("2026-03-01T08:00:00.000Z"));
    await applyMigrations({ database: database.client.db, migrationsFolder: folder });
    const rows = await database.client.query(
      "SELECT 1 FROM policy_documents WHERE document_type IN ('REFUND','PAYOUT')",
      [],
    );
    expect(rows.rowCount).toBe(0);
  });
});

describe("L-03 / F-03 migration 0054 constraints and guards", () => {
  let database: IsolatedTestDatabase;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: folder,
    });
  }, 30_000);

  afterEach(async () => {
    await resetDatabaseTables(database);
  });

  afterAll(async () => {
    await database.close();
    await database.destroy();
  });

  async function insertDocument(options?: {
    type?: string;
    version?: string;
    content?: string;
    publish?: boolean;
    digest?: string;
  }): Promise<string> {
    const id = randomUUID();
    const content = options?.content ?? "Draft wording. DRAFT - REQUIRES LEGAL REVIEW";
    const digest = options?.digest ?? (await sha256Hex(database, content));
    await database.client.query(
      `INSERT INTO policy_documents(id,document_type,version,title,content,content_sha256,
         published_at,effective_at,created_at)
       VALUES($1,$2,$3,'Title',$4,$5,$6,$6,$7)`,
      [
        id,
        options?.type ?? "TERMS",
        options?.version ?? `v-${id.slice(0, 8)}`,
        content,
        digest,
        options?.publish === true ? CREATED_AT : null,
        CREATED_AT,
      ],
    );
    return id;
  }

  async function documentBinding(id: string) {
    const row = await database.client.query<{
      document_type: string;
      version: string;
      content_sha256: string;
    }>("SELECT document_type,version,content_sha256 FROM policy_documents WHERE id=$1", [id]);
    const binding = row.rows[0];
    if (binding === undefined) throw new Error("document fixture missing");
    return binding;
  }

  async function insertAcceptance(
    userId: string,
    documentId: string,
    overrides: Partial<{ version: string; hash: string; context: string }> = {},
  ): Promise<string> {
    const binding = await documentBinding(documentId);
    const id = randomUUID();
    await database.client.query(
      `INSERT INTO policy_acceptances(id,user_id,document_id,document_type,version,content_sha256,
         accepted_at,ip,user_agent,context)
       VALUES($1,$2,$3,$4,$5,$6,$7,'203.0.113.9','Test UA',$8)`,
      [
        id,
        userId,
        documentId,
        binding.document_type,
        overrides.version ?? binding.version,
        overrides.hash ?? binding.content_sha256,
        CREATED_AT,
        overrides.context ?? "REGISTER",
      ],
    );
    return id;
  }

  it("binds the content digest to the content and validates type and version", async () => {
    await expect(insertDocument({ digest: "0".repeat(64) })).rejects.toMatchObject({
      constraint: "policy_documents_content_sha256_check",
    });
    await expect(insertDocument({ type: "COOKIES" })).rejects.toMatchObject({
      constraint: "policy_documents_type_check",
    });
    await expect(insertDocument({ version: "has space" })).rejects.toMatchObject({
      constraint: "policy_documents_version_check",
    });
    await insertDocument({ type: "REFUND", version: "2026-11-01" });
    await expect(insertDocument({ type: "REFUND", version: "2026-11-01" })).rejects.toMatchObject({
      constraint: "policy_documents_type_version_unique",
    });
  });

  it("keeps content immutable, publishes a draft exactly once and never deletes a published version", async () => {
    const draft = await insertDocument();
    await expect(
      database.client.query("UPDATE policy_documents SET content='changed' WHERE id=$1", [draft]),
    ).rejects.toThrow(/POLICY_DOCUMENT_IMMUTABLE/);
    await expect(
      database.client.query("UPDATE policy_documents SET title='changed' WHERE id=$1", [draft]),
    ).rejects.toThrow(/POLICY_DOCUMENT_IMMUTABLE/);

    await database.client.query(
      "UPDATE policy_documents SET published_at=$2,effective_at=$3 WHERE id=$1",
      [draft, CREATED_AT, "2026-11-01T00:00:00.000Z"],
    );
    await expect(
      database.client.query("UPDATE policy_documents SET effective_at=$2 WHERE id=$1", [
        draft,
        "2026-12-01T00:00:00.000Z",
      ]),
    ).rejects.toThrow(/POLICY_DOCUMENT_PUBLISHED/);
    await expect(
      database.client.query("DELETE FROM policy_documents WHERE id=$1", [draft]),
    ).rejects.toThrow(/POLICY_DOCUMENT_IMMUTABLE/);

    const discarded = await insertDocument();
    await database.client.query("DELETE FROM policy_documents WHERE id=$1", [discarded]);
  });

  it("refuses an effective date before the publication time and a half-published row", async () => {
    const draft = await insertDocument();
    await expect(
      database.client.query(
        "UPDATE policy_documents SET published_at=$2,effective_at=$3 WHERE id=$1",
        [draft, "2026-10-25T10:00:00.000Z", "2026-10-25T09:00:00.000Z"],
      ),
    ).rejects.toMatchObject({ constraint: "policy_documents_publication_check" });
    await expect(
      database.client.query("UPDATE policy_documents SET published_at=$2 WHERE id=$1", [
        draft,
        CREATED_AT,
      ]),
    ).rejects.toMatchObject({ constraint: "policy_documents_publication_check" });
  });

  it("rejects an acceptance whose type, version or hash differs from the document", async () => {
    const userId = await insertUser(database, null);
    const documentId = await insertDocument({ publish: true });
    await expect(insertAcceptance(userId, documentId, { version: "other" })).rejects.toMatchObject({
      constraint: "policy_acceptances_document_binding_fk",
    });
    await expect(
      insertAcceptance(userId, documentId, { hash: "1".repeat(64) }),
    ).rejects.toMatchObject({ constraint: "policy_acceptances_document_binding_fk" });
    await expect(
      insertAcceptance(userId, documentId, { context: "SIGNED_ON_PAPER" }),
    ).rejects.toMatchObject({ constraint: "policy_acceptances_context_check" });
    await insertAcceptance(userId, documentId);
    // Registration / re-acceptance record a version once; checkout acceptances may repeat (D-49).
    await expect(insertAcceptance(userId, documentId)).rejects.toMatchObject({
      constraint: "policy_acceptances_once_unique",
    });
    await insertAcceptance(userId, documentId, { context: "CHECKOUT" });
    await insertAcceptance(userId, documentId, { context: "CHECKOUT" });
  });

  it("keeps acceptances append-only except the erasure-scoped clearing of ip and user_agent", async () => {
    const userId = await insertUser(database, null);
    const documentId = await insertDocument({ publish: true });
    const acceptanceId = await insertAcceptance(userId, documentId);

    await expect(
      database.client.query("UPDATE policy_acceptances SET ip=NULL WHERE id=$1", [acceptanceId]),
    ).rejects.toThrow(/POLICY_ACCEPTANCE_IMMUTABLE/);
    await expect(
      database.client.query("DELETE FROM policy_acceptances WHERE id=$1", [acceptanceId]),
    ).rejects.toThrow(/POLICY_ACCEPTANCE_IMMUTABLE/);

    // L-02 (migration 0056): the erasure setting only unlocks the table when it names an APPROVED
    // erasure request of this acceptance's own user, so the fixture needs one.
    const reviewer = randomUUID();
    await database.client.query(
      `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES($1,$2,$2,'Privacy reviewer','SUPER_ADMIN','ACTIVE',$3,$3)`,
      [reviewer, `${reviewer}@policy.test`, CREATED_AT],
    );
    await database.client.query(
      `INSERT INTO data_erasure_requests(id,user_id,requested_by,status,requested_at,updated_at)
       VALUES($1,$2,'TRADER','REQUESTED',$3,$3)`,
      [ERASURE_ID, userId, CREATED_AT],
    );
    await database.client.query(
      `UPDATE data_erasure_requests SET status='APPROVED',reviewed_by_admin_id=$2,
              review_reason='Approved after the requester was identified.',reviewed_at=$3
        WHERE id=$1`,
      [ERASURE_ID, reviewer, CREATED_AT],
    );

    const underErasure = (statement: string, id: string, erasure = ERASURE_ID) =>
      withTransaction(database.client.pool, async (transaction) => {
        await transaction.query("SELECT set_config('prop_venturas.subject_erasure_id', $1, true)", [
          erasure,
        ]);
        return transaction.query(statement, [id]);
      });

    // Under the erasure setting nothing but ip / user_agent -> NULL is allowed.
    await expect(
      underErasure("UPDATE policy_acceptances SET accepted_at=now() WHERE id=$1", acceptanceId),
    ).rejects.toThrow(/POLICY_ACCEPTANCE_IMMUTABLE/);
    await expect(
      underErasure("UPDATE policy_acceptances SET version='forged' WHERE id=$1", acceptanceId),
    ).rejects.toThrow();
    await expect(
      underErasure("UPDATE policy_acceptances SET ip='198.51.100.1' WHERE id=$1", acceptanceId),
    ).rejects.toThrow(/POLICY_ACCEPTANCE_IMMUTABLE/);
    await expect(
      underErasure("UPDATE policy_acceptances SET user_agent='x' WHERE id=$1", acceptanceId),
    ).rejects.toThrow(/POLICY_ACCEPTANCE_IMMUTABLE/);
    await expect(
      underErasure("DELETE FROM policy_acceptances WHERE id=$1", acceptanceId),
    ).rejects.toThrow(/POLICY_ACCEPTANCE_IMMUTABLE/);
    // A well-formed uuid that is not an approved erasure request of this user unlocks nothing.
    await expect(
      underErasure(
        "UPDATE policy_acceptances SET ip=NULL,user_agent=NULL WHERE id=$1",
        acceptanceId,
        "018f47a4-7f2c-7b10-9f3b-00000000e002",
      ),
    ).rejects.toThrow(/POLICY_ACCEPTANCE_IMMUTABLE/);
    // A setting that is not a uuid does not unlock the table.
    await expect(
      underErasure(
        "UPDATE policy_acceptances SET ip=NULL,user_agent=NULL WHERE id=$1",
        acceptanceId,
        "not-a-uuid",
      ),
    ).rejects.toThrow(/POLICY_ACCEPTANCE_IMMUTABLE/);

    await underErasure(
      "UPDATE policy_acceptances SET ip=NULL,user_agent=NULL WHERE id=$1",
      acceptanceId,
    );
    const after = await database.client.query<{
      ip: string | null;
      user_agent: string | null;
      version: string;
    }>("SELECT ip::text AS ip,user_agent,version FROM policy_acceptances WHERE id=$1", [
      acceptanceId,
    ]);
    expect(after.rows[0]).toMatchObject({ ip: null, user_agent: null });
    expect(after.rows[0]?.version).not.toBe("forged");
  });

  describe("kyc_screening_attestations", () => {
    async function insertAttestationFixture() {
      const userId = await insertUser(database, null);
      const adminId = randomUUID();
      await database.client.query(
        `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
         VALUES($1,$2,$2,'Reviewer','SUPER_ADMIN','ACTIVE',$3,$3)`,
        [adminId, `${adminId}@policy.test`, CREATED_AT],
      );
      const caseId = randomUUID();
      await database.client.query(
        `INSERT INTO kyc_cases(id,user_id,trigger_type,source_challenge_id,status,created_at)
         VALUES($1,$2,'COMPETITION',NULL,'UNDER_REVIEW',$3)`,
        [caseId, userId, CREATED_AT],
      );
      const submissionId = randomUUID();
      await database.client.query(
        `INSERT INTO kyc_submissions(id,kyc_case_id,submission_number,first_name_encrypted,
           last_name_encrypted,date_of_birth_encrypted,residential_address_encrypted,country_code,
           phone_encrypted,submitted_at)
         VALUES($1,$2,1,'e','e','e','e','IN','e',$3)`,
        [submissionId, caseId, CREATED_AT],
      );
      return { adminId, caseId, submissionId };
    }

    function insert(
      fixture: Awaited<ReturnType<typeof insertAttestationFixture>>,
      outcome: string,
      lists: readonly string[],
      reasons: readonly string[] = [],
    ) {
      return database.client.query(
        `INSERT INTO kyc_screening_attestations(id,kyc_case_id,kyc_submission_id,admin_id,outcome,
           lists_checked,reason_codes,attested_at)
         VALUES($1,$2,$3,$4,$5,$6::text[],$7::text[],$8)`,
        [
          randomUUID(),
          fixture.caseId,
          fixture.submissionId,
          fixture.adminId,
          outcome,
          lists,
          reasons,
          CREATED_AT,
        ],
      );
    }

    it("requires a no-match attestation to cover both sanctions and PEP lists", async () => {
      const fixture = await insertAttestationFixture();
      await expect(insert(fixture, "NO_MATCH", ["SANCTIONS_OFAC"])).rejects.toMatchObject({
        constraint: "kyc_screening_attestations_no_match_coverage_check",
      });
      await expect(insert(fixture, "NO_MATCH", ["PEP"])).rejects.toMatchObject({
        constraint: "kyc_screening_attestations_no_match_coverage_check",
      });
      await insert(fixture, "NO_MATCH", ["SANCTIONS_OFAC", "SANCTIONS_UN", "PEP"], ["NO_HIT"]);
      await insert(fixture, "SANCTIONS_MATCH", ["SANCTIONS_EU"]);
    });

    it("accepts only known list codes and code-shaped reasons (no free text)", async () => {
      const fixture = await insertAttestationFixture();
      await expect(insert(fixture, "NO_MATCH", ["MY_OWN_LIST", "PEP"])).rejects.toMatchObject({
        constraint: "kyc_screening_attestations_lists_check",
      });
      await expect(
        insert(fixture, "NO_MATCH", ["SANCTIONS_UN", "PEP"], ["John Smith matched"]),
      ).rejects.toMatchObject({ constraint: "kyc_screening_attestations_reason_codes_check" });
    });

    it("is append-only", async () => {
      const fixture = await insertAttestationFixture();
      await insert(fixture, "NO_MATCH", ["SANCTIONS_UN", "PEP"]);
      await expect(
        database.client.query("UPDATE kyc_screening_attestations SET outcome='PEP_MATCH'", []),
      ).rejects.toThrow(/AUDIT_EVIDENCE_IMMUTABLE/);
      await expect(
        database.client.query("DELETE FROM kyc_screening_attestations", []),
      ).rejects.toThrow(/AUDIT_EVIDENCE_IMMUTABLE/);
    });
  });
});
