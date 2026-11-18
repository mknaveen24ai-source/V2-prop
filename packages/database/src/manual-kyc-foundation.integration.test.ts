import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  resetDatabaseTables,
} from "./test-utils/index.js";
import type { IsolatedTestDatabase } from "./test-utils/index.js";

const USER_ID = testId(1);
const CHALLENGE_ID = testId(2);
const ADMIN_ID = testId(3);
const CASE_ID = testId(4);
const SUBMISSION_ID = testId(5);
const CREATED_AT = "2026-08-30T10:00:00.000Z";
const SUBMITTED_AT = "2026-08-30T11:00:00.000Z";
const REVIEWED_AT = "2026-08-30T12:00:00.000Z";
const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));

function testId(sequence: number): string {
  return `018f47a4-7f2c-7b10-9f3b-${sequence.toString(16).padStart(12, "0")}`;
}

describe("PostgreSQL Day 11 permanent manual KYC persistence", () => {
  let testDatabase: IsolatedTestDatabase;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
  }, 30_000);

  beforeEach(async () => {
    await insertUser(USER_ID, 110001);
    await insertChallenge(CHALLENGE_ID, USER_ID, 1);
    await testDatabase.client.query(
      `INSERT INTO admin_identities (
         id, email_normalized, email_original, display_name, role, status, created_at, updated_at
       ) VALUES ($1, 'day11-owner@example.test', 'Day11-Owner@Example.test', 'Day 11 Owner',
                 'SUPER_ADMIN', 'ACTIVE', $2, $2)`,
      [ADMIN_ID, CREATED_AT],
    );
  });

  afterEach(async () => {
    if (testDatabase !== undefined) {
      await resetDatabaseTables(testDatabase);
    }
  });

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  });

  async function insertUser(id: string, displayNumber: number): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO users (
         id, display_number, email_normalized, email_original, status, created_at, updated_at
       ) VALUES ($1, $2, $3, $3, 'ACTIVE', $4, $4)`,
      [id, displayNumber, `day11-${displayNumber}@example.test`, CREATED_AT],
    );
  }

  async function insertChallenge(id: string, userId: string, sequence: number): Promise<void> {
    const productId = testId(100 + sequence);
    const orderId = testId(200 + sequence);
    await testDatabase.client.query(
      `INSERT INTO challenge_products (
         id, product_version, challenge_type, account_size, base_price, currency, status,
         created_at, updated_at
       ) VALUES ($1, 1, 'ONE_STEP', '10000.00000000', '100.00000000', 'USD', 'ACTIVE',
                 $2, $2)`,
      [productId, CREATED_AT],
    );
    const checkoutId = await insertChallengeCheckoutFixture(testDatabase, {
      userId,
      challengeProductId: productId,
      productSnapshot: { version: 1 },
      unitBaseAmount: "100.00000000",
      unitFinalAmount: "100.00000000",
      createdAt: CREATED_AT,
    });
    await testDatabase.client.query(
      `INSERT INTO challenge_orders (
         id, public_order_id, checkout_id, user_id, challenge_product_id, product_snapshot, base_amount,
         final_amount, currency, code_application_type, status, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, '{"version":1}'::jsonb, '100.00000000',
                 '100.00000000', 'USD', 'NONE', 'COMPLETED', $6, $6)`,
      [orderId, `PF-D11-${sequence}`, checkoutId, userId, productId, CREATED_AT],
    );
    await testDatabase.client.query(
      `INSERT INTO challenges (
         id, user_id, challenge_order_id, challenge_type, original_account_size,
         product_version, current_phase_number, status, created_at
       ) VALUES ($1, $2, $3, 'ONE_STEP', '10000.00000000', 1, 1, 'PASSED', $4)`,
      [id, userId, orderId, CREATED_AT],
    );
  }

  async function insertCase(options?: {
    readonly id?: string;
    readonly sourceChallengeId?: string | null;
    readonly status?: string;
    readonly triggerType?: string;
    readonly userId?: string;
  }): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO kyc_cases (
         id, user_id, trigger_type, source_challenge_id, status, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        options?.id ?? CASE_ID,
        options?.userId ?? USER_ID,
        options?.triggerType ?? "CHALLENGE",
        options?.sourceChallengeId === undefined ? CHALLENGE_ID : options.sourceChallengeId,
        options?.status ?? "REQUIRED",
        CREATED_AT,
      ],
    );
  }

  async function insertSubmission(options?: {
    readonly caseId?: string;
    readonly id?: string;
    readonly number?: number;
  }): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO kyc_submissions (
         id, kyc_case_id, submission_number, first_name_encrypted, last_name_encrypted,
         date_of_birth_encrypted, residential_address_encrypted, country_code,
         phone_encrypted, submitted_at
       ) VALUES ($1, $2, $3, 'enc:first', 'enc:last', 'enc:dob', 'enc:address', 'IN',
                 'enc:phone', $4)`,
      [
        options?.id ?? SUBMISSION_ID,
        options?.caseId ?? CASE_ID,
        options?.number ?? 1,
        SUBMITTED_AT,
      ],
    );
  }

  async function insertReview(options?: {
    readonly caseId?: string;
    readonly decision?: string;
    readonly id?: string;
    readonly submissionId?: string;
  }): Promise<void> {
    await testDatabase.client.query(
      `INSERT INTO kyc_reviews (
         id, kyc_case_id, submission_id, admin_id, decision, reason, created_at
       ) VALUES ($1, $2, $3, $4, $5, 'Internal rationale', $6)`,
      [
        options?.id ?? testId(300),
        options?.caseId ?? CASE_ID,
        options?.submissionId ?? SUBMISSION_ID,
        ADMIN_ID,
        options?.decision ?? "APPROVE",
        REVIEWED_AT,
      ],
    );
  }

  it("preserves exactly four Day 11 tables through the current migration chain", async () => {
    const tables = await testDatabase.client.query<{ table_name: string }>(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name = ANY($1::text[])
        ORDER BY table_name`,
      [["kyc_cases", "kyc_submissions", "kyc_documents", "kyc_reviews"]],
    );
    const applicationTables = await testDatabase.client.query<{ count: string }>(
      `SELECT COUNT(*) AS count
         FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_type = 'BASE TABLE'`,
      [],
    );
    const migrations = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM drizzle.__drizzle_migrations",
      [],
    );

    expect(tables.rows.map((row) => row.table_name)).toEqual([
      "kyc_cases",
      "kyc_documents",
      "kyc_reviews",
      "kyc_submissions",
    ]);
    expect(tables.rows).toHaveLength(4);
    expect(applicationTables.rows[0]?.count).toBe("180");
    expect(migrations.rows[0]?.count).toBe("71");
  });

  it("matches the exact Day 11 column types, nullability, and defaults", async () => {
    const columns = await testDatabase.client.query<{
      column_default: string | null;
      column_name: string;
      is_nullable: "NO" | "YES";
      table_name: string;
      udt_name: string;
    }>(
      `SELECT table_name, column_name, udt_name, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = ANY($1::text[])
        ORDER BY table_name, ordinal_position`,
      [["kyc_cases", "kyc_submissions", "kyc_documents", "kyc_reviews"]],
    );

    expect(
      columns.rows.map(
        (column) =>
          `${column.table_name}.${column.column_name}:${column.udt_name}:${column.is_nullable}:${column.column_default ?? "-"}`,
      ),
    ).toEqual([
      "kyc_cases.id:uuid:NO:-",
      "kyc_cases.user_id:uuid:NO:-",
      "kyc_cases.trigger_type:text:NO:-",
      "kyc_cases.source_challenge_id:uuid:YES:-",
      "kyc_cases.status:text:NO:-",
      "kyc_cases.created_at:timestamptz:NO:-",
      "kyc_cases.submitted_at:timestamptz:YES:-",
      "kyc_cases.reviewed_at:timestamptz:YES:-",
      "kyc_cases.version:int8:NO:0",
      "kyc_documents.id:uuid:NO:-",
      "kyc_documents.kyc_submission_id:uuid:NO:-",
      "kyc_documents.document_type:text:NO:-",
      "kyc_documents.storage_object_ref:text:NO:-",
      "kyc_documents.content_type:text:NO:-",
      "kyc_documents.size_bytes:int8:NO:-",
      "kyc_documents.checksum:text:YES:-",
      "kyc_documents.scan_status:text:YES:-",
      "kyc_documents.uploaded_at:timestamptz:NO:-",
      "kyc_reviews.id:uuid:NO:-",
      "kyc_reviews.kyc_case_id:uuid:NO:-",
      "kyc_reviews.submission_id:uuid:NO:-",
      "kyc_reviews.admin_id:uuid:NO:-",
      "kyc_reviews.decision:text:NO:-",
      "kyc_reviews.reason:text:NO:-",
      "kyc_reviews.customer_safe_reason:text:YES:-",
      "kyc_reviews.required_corrections:jsonb:NO:'[]'::jsonb",
      "kyc_reviews.created_at:timestamptz:NO:-",
      "kyc_submissions.id:uuid:NO:-",
      "kyc_submissions.kyc_case_id:uuid:NO:-",
      "kyc_submissions.submission_number:int4:NO:-",
      "kyc_submissions.first_name_encrypted:text:NO:-",
      "kyc_submissions.last_name_encrypted:text:NO:-",
      "kyc_submissions.date_of_birth_encrypted:text:NO:-",
      "kyc_submissions.residential_address_encrypted:text:NO:-",
      "kyc_submissions.country_code:text:NO:-",
      "kyc_submissions.phone_encrypted:text:NO:-",
      "kyc_submissions.submitted_at:timestamptz:NO:-",
    ]);

    expect(columns.rows.filter((column) => column.column_name === "id")).toHaveLength(4);
    expect(
      columns.rows
        .filter((column) => column.column_name === "id")
        .every((column) => column.column_default === null),
    ).toBe(true);
    expect(
      columns.rows
        .filter((column) =>
          ["created_at", "submitted_at", "reviewed_at", "uploaded_at"].includes(column.column_name),
        )
        .every((column) => column.column_default === null),
    ).toBe(true);
    expect(columns.rows.some((column) => column.udt_name === "bytea")).toBe(false);
  });

  it.each([
    "REQUIRED",
    "SUBMITTED",
    "UNDER_REVIEW",
    "RESUBMISSION_REQUIRED",
    "APPROVED",
    "REJECTED",
  ])("accepts the physical KYC case status %s", async (status) => {
    await expect(insertCase({ id: testId(400), status })).resolves.toBeUndefined();
  });

  it.each(["NOT_REQUIRED", "INVALID"])(
    "rejects the non-physical KYC case status %s",
    async (status) => {
      await expect(insertCase({ id: testId(401), status })).rejects.toMatchObject({
        code: "23514",
      });
    },
  );

  it("enforces trigger/source consistency while allowing multiple cases for one user", async () => {
    await insertCase();
    await expect(insertCase({ id: testId(410) })).rejects.toMatchObject({ code: "23505" });
    await expect(
      insertCase({ id: testId(411), sourceChallengeId: null, triggerType: "CHALLENGE" }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insertCase({ id: testId(412), sourceChallengeId: null, triggerType: "COMPETITION" }),
    ).resolves.toBeUndefined();
    await expect(
      insertCase({ id: testId(413), sourceChallengeId: CHALLENGE_ID, triggerType: "COMPETITION" }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insertCase({ id: testId(414), sourceChallengeId: null, triggerType: "INVALID" }),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      insertCase({ id: testId(415), sourceChallengeId: testId(999) }),
    ).rejects.toMatchObject({ code: "23503" });

    const saved = await testDatabase.client.query<{
      reviewed_at: Date | null;
      submitted_at: Date | null;
      version: string;
    }>("SELECT submitted_at, reviewed_at, version FROM kyc_cases WHERE id = $1", [CASE_ID]);
    expect(saved.rows[0]).toEqual({ submitted_at: null, reviewed_at: null, version: "0" });
  });

  it("enforces case-local finalized submission numbering and uniqueness", async () => {
    await insertCase();
    await insertSubmission();
    await expect(insertSubmission({ id: testId(420) })).rejects.toMatchObject({ code: "23505" });
    await expect(insertSubmission({ id: testId(421), number: 0 })).rejects.toMatchObject({
      code: "23514",
    });
    await expect(insertSubmission({ id: testId(422), number: -1 })).rejects.toMatchObject({
      code: "23514",
    });

    const secondCaseId = testId(423);
    await insertCase({ id: secondCaseId, sourceChallengeId: null, triggerType: "COMPETITION" });
    await expect(
      insertSubmission({ caseId: secondCaseId, id: testId(424), number: 1 }),
    ).resolves.toBeUndefined();
  });

  it("requires submission PII, country, timestamp, and parent", async () => {
    await insertCase();
    await expect(
      testDatabase.client.query(
        `INSERT INTO kyc_submissions (
           id, kyc_case_id, submission_number, last_name_encrypted, date_of_birth_encrypted,
           residential_address_encrypted, country_code, phone_encrypted, submitted_at
         ) VALUES ($1, $2, 1, 'enc:last', 'enc:dob', 'enc:address', 'IN', 'enc:phone', $3)`,
        [testId(430), CASE_ID, SUBMITTED_AT],
      ),
    ).rejects.toMatchObject({ code: "23502" });
    await expect(insertSubmission({ caseId: testId(999), id: testId(431) })).rejects.toMatchObject({
      code: "23503",
    });
  });

  it.each(["GOVERNMENT_ID", "SELFIE", "PROOF_OF_ADDRESS"])(
    "accepts the KYC document type %s",
    async (documentType) => {
      await insertCase();
      await insertSubmission();
      await expect(
        testDatabase.client.query(
          `INSERT INTO kyc_documents (
             id, kyc_submission_id, document_type, storage_object_ref, content_type,
             size_bytes, uploaded_at
           ) VALUES ($1, $2, $3, $4, 'application/octet-stream', 1, $5)`,
          [testId(440), SUBMISSION_ID, documentType, `private/${documentType}`, SUBMITTED_AT],
        ),
      ).resolves.toBeDefined();
    },
  );

  it("allows repeated document types and open nullable scan metadata but rejects invalid type and size", async () => {
    await insertCase();
    await insertSubmission();
    const insertDocument = (
      id: string,
      documentType: string,
      sizeBytes: number,
      scanStatus: string | null,
    ) =>
      testDatabase.client.query(
        `INSERT INTO kyc_documents (
           id, kyc_submission_id, document_type, storage_object_ref, content_type,
           size_bytes, checksum, scan_status, uploaded_at
         ) VALUES ($1, $2, $3, $4, 'image/jpeg', $5, NULL, $6, $7)`,
        [id, SUBMISSION_ID, documentType, `private/${id}`, sizeBytes, scanStatus, SUBMITTED_AT],
      );

    await insertDocument(testId(450), "GOVERNMENT_ID", 10, null);
    await expect(
      insertDocument(testId(451), "GOVERNMENT_ID", 20, "FUTURE_SCANNER_STATE"),
    ).resolves.toBeDefined();
    await expect(insertDocument(testId(452), "INVALID", 10, null)).rejects.toMatchObject({
      code: "23514",
    });
    await expect(insertDocument(testId(453), "SELFIE", 0, null)).rejects.toMatchObject({
      code: "23514",
    });
    await expect(insertDocument(testId(454), "SELFIE", -1, null)).rejects.toMatchObject({
      code: "23514",
    });
  });

  it.each(["APPROVE", "REJECT", "REQUEST_RESUBMISSION"])(
    "accepts the KYC review decision %s",
    async (decision) => {
      await insertCase();
      await insertSubmission();
      await expect(insertReview({ decision })).resolves.toBeUndefined();
    },
  );

  it("defaults corrections, round-trips supplied JSON, and requires internal rationale", async () => {
    await insertCase();
    await insertSubmission();
    await insertReview();
    await testDatabase.client.query(
      `INSERT INTO kyc_submissions (
         id, kyc_case_id, submission_number, first_name_encrypted, last_name_encrypted,
         date_of_birth_encrypted, residential_address_encrypted, country_code,
         phone_encrypted, submitted_at
       ) VALUES ($1, $2, 2, 'enc:first', 'enc:last', 'enc:dob', 'enc:address', 'IN',
                 'enc:phone', $3)`,
      [testId(460), CASE_ID, SUBMITTED_AT],
    );
    const corrections = [{ field: "proofOfAddress", action: "replace" }];
    await testDatabase.client.query(
      `INSERT INTO kyc_reviews (
         id, kyc_case_id, submission_id, admin_id, decision, reason,
         customer_safe_reason, required_corrections, created_at
       ) VALUES ($1, $2, $3, $4, 'REQUEST_RESUBMISSION', 'Internal rationale',
                 'Please replace the address evidence', $5::jsonb, $6)`,
      [testId(461), CASE_ID, testId(460), ADMIN_ID, JSON.stringify(corrections), REVIEWED_AT],
    );
    const rows = await testDatabase.client.query<{
      customer_safe_reason: string | null;
      required_corrections: unknown;
    }>(
      `SELECT customer_safe_reason, required_corrections
         FROM kyc_reviews
        ORDER BY id`,
      [],
    );
    expect(rows.rows).toEqual([
      { customer_safe_reason: null, required_corrections: [] },
      {
        customer_safe_reason: "Please replace the address evidence",
        required_corrections: corrections,
      },
    ]);
    await expect(
      testDatabase.client.query(
        `INSERT INTO kyc_reviews (
           id, kyc_case_id, submission_id, admin_id, decision, created_at
         ) VALUES ($1, $2, $3, $4, 'APPROVE', $5)`,
        [testId(462), CASE_ID, testId(460), ADMIN_ID, REVIEWED_AT],
      ),
    ).rejects.toMatchObject({ code: "23502" });
  });

  it("allows one authoritative review per submission and history across submissions", async () => {
    await insertCase();
    await insertSubmission();
    await insertReview({ decision: "REQUEST_RESUBMISSION" });
    await expect(insertReview({ decision: "APPROVE", id: testId(470) })).rejects.toMatchObject({
      code: "23505",
    });
    await insertSubmission({ id: testId(471), number: 2 });
    await expect(
      insertReview({ decision: "APPROVE", id: testId(472), submissionId: testId(471) }),
    ).resolves.toBeUndefined();
    await insertSubmission({ id: testId(473), number: 3 });
    await expect(
      insertReview({ decision: "HOLD", id: testId(474), submissionId: testId(473) }),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("has exactly seven Day 11 NO ACTION foreign keys with the locked parents", async () => {
    const foreignKeys = await testDatabase.client.query<{
      child_column: string;
      child_table: string;
      delete_action: string;
      parent_column: string;
      parent_table: string;
      update_action: string;
    }>(
      `SELECT child_table.relname AS child_table,
              child_column.attname AS child_column,
              parent_table.relname AS parent_table,
              parent_column.attname AS parent_column,
              constraint_row.confdeltype::text AS delete_action,
              constraint_row.confupdtype::text AS update_action
         FROM pg_constraint AS constraint_row
         JOIN pg_class AS child_table ON child_table.oid = constraint_row.conrelid
         JOIN pg_namespace AS child_namespace ON child_namespace.oid = child_table.relnamespace
         JOIN pg_class AS parent_table ON parent_table.oid = constraint_row.confrelid
         JOIN LATERAL unnest(constraint_row.conkey, constraint_row.confkey)
           WITH ORDINALITY AS key_columns(child_attnum, parent_attnum, ordinality) ON true
         JOIN pg_attribute AS child_column
           ON child_column.attrelid = child_table.oid
          AND child_column.attnum = key_columns.child_attnum
         JOIN pg_attribute AS parent_column
           ON parent_column.attrelid = parent_table.oid
          AND parent_column.attnum = key_columns.parent_attnum
        WHERE child_namespace.nspname = 'public'
          AND constraint_row.contype = 'f'
          AND child_table.relname = ANY($1::text[])
        ORDER BY child_table.relname, child_column.attname`,
      [["kyc_cases", "kyc_submissions", "kyc_documents", "kyc_reviews"]],
    );

    expect(foreignKeys.rows).toEqual([
      {
        child_table: "kyc_cases",
        child_column: "source_challenge_id",
        parent_table: "challenges",
        parent_column: "id",
        delete_action: "a",
        update_action: "a",
      },
      {
        child_table: "kyc_cases",
        child_column: "user_id",
        parent_table: "users",
        parent_column: "id",
        delete_action: "a",
        update_action: "a",
      },
      {
        child_table: "kyc_documents",
        child_column: "kyc_submission_id",
        parent_table: "kyc_submissions",
        parent_column: "id",
        delete_action: "a",
        update_action: "a",
      },
      {
        child_table: "kyc_reviews",
        child_column: "admin_id",
        parent_table: "admin_identities",
        parent_column: "id",
        delete_action: "a",
        update_action: "a",
      },
      {
        child_table: "kyc_reviews",
        child_column: "kyc_case_id",
        parent_table: "kyc_cases",
        parent_column: "id",
        delete_action: "a",
        update_action: "a",
      },
      {
        child_table: "kyc_reviews",
        child_column: "submission_id",
        parent_table: "kyc_submissions",
        parent_column: "id",
        delete_action: "a",
        update_action: "a",
      },
      {
        child_table: "kyc_submissions",
        child_column: "kyc_case_id",
        parent_table: "kyc_cases",
        parent_column: "id",
        delete_action: "a",
        update_action: "a",
      },
    ]);
  });

  it("creates exactly the ten locked Day 11 physical indexes", async () => {
    const indexes = await testDatabase.client.query<{
      attribute_count: number;
      has_expressions: boolean;
      index_name: string;
      is_unique: boolean;
      key_count: number;
      keys: Array<{ column_name: string | null; direction: "ASC" | "DESC" | "UNORDERED" }>;
      method: string;
      predicate: string | null;
      table_name: string;
    }>(
      `SELECT table_row.relname AS table_name,
              index_row.relname AS index_name,
              index_metadata.indnkeyatts::integer AS key_count,
              index_metadata.indnatts::integer AS attribute_count,
              index_metadata.indisunique AS is_unique,
              access_method.amname AS method,
              pg_get_expr(index_metadata.indpred, index_metadata.indrelid) AS predicate,
              index_metadata.indexprs IS NOT NULL AS has_expressions,
              jsonb_agg(
                jsonb_build_object(
                  'column_name', attribute_row.attname,
                  'direction',
                    CASE
                      WHEN pg_index_column_has_property(index_metadata.indexrelid, key_column.ordinality::integer, 'desc') THEN 'DESC'
                      WHEN pg_index_column_has_property(index_metadata.indexrelid, key_column.ordinality::integer, 'asc') THEN 'ASC'
                      ELSE 'UNORDERED'
                    END
                ) ORDER BY key_column.ordinality
              ) AS keys
         FROM pg_index AS index_metadata
         JOIN pg_class AS table_row ON table_row.oid = index_metadata.indrelid
         JOIN pg_namespace AS table_namespace ON table_namespace.oid = table_row.relnamespace
         JOIN pg_class AS index_row ON index_row.oid = index_metadata.indexrelid
         JOIN pg_am AS access_method ON access_method.oid = index_row.relam
        CROSS JOIN LATERAL unnest(index_metadata.indkey::smallint[])
          WITH ORDINALITY AS key_column(attribute_number, ordinality)
         LEFT JOIN pg_attribute AS attribute_row
           ON attribute_row.attrelid = table_row.oid
          AND attribute_row.attnum = key_column.attribute_number
        WHERE table_namespace.nspname = 'public'
          AND table_row.relname = ANY($1::text[])
        GROUP BY table_row.relname, index_row.relname, index_metadata.indnkeyatts,
                 index_metadata.indnatts, index_metadata.indisunique, access_method.amname,
                 index_metadata.indpred, index_metadata.indrelid, index_metadata.indexprs
        ORDER BY index_row.relname`,
      [["kyc_cases", "kyc_submissions", "kyc_documents", "kyc_reviews"]],
    );
    const expected = (
      tableName: string,
      indexName: string,
      isUnique: boolean,
      keys: Array<{ column_name: string; direction: "ASC" | "DESC" }>,
      predicate: string | null = null,
    ) => ({
      table_name: tableName,
      index_name: indexName,
      key_count: keys.length,
      attribute_count: keys.length,
      is_unique: isUnique,
      method: "btree",
      predicate,
      has_expressions: false,
      keys,
    });

    expect(indexes.rows).toHaveLength(11);
    expect(indexes.rows).toEqual([
      expected(
        "kyc_cases",
        "kyc_cases_challenge_source_unique",
        true,
        [{ column_name: "source_challenge_id", direction: "ASC" }],
        "(trigger_type = 'CHALLENGE'::text)",
      ),
      expected("kyc_cases", "kyc_cases_pkey", true, [{ column_name: "id", direction: "ASC" }]),
      expected("kyc_cases", "kyc_cases_status_submitted_idx", false, [
        { column_name: "status", direction: "ASC" },
        { column_name: "submitted_at", direction: "ASC" },
      ]),
      expected("kyc_cases", "kyc_cases_user_created_idx", false, [
        { column_name: "user_id", direction: "ASC" },
        { column_name: "created_at", direction: "DESC" },
      ]),
      expected("kyc_documents", "kyc_documents_pkey", true, [
        { column_name: "id", direction: "ASC" },
      ]),
      expected("kyc_documents", "kyc_documents_submission_idx", false, [
        { column_name: "kyc_submission_id", direction: "ASC" },
      ]),
      expected("kyc_reviews", "kyc_reviews_case_created_idx", false, [
        { column_name: "kyc_case_id", direction: "ASC" },
        { column_name: "created_at", direction: "DESC" },
      ]),
      expected("kyc_reviews", "kyc_reviews_pkey", true, [{ column_name: "id", direction: "ASC" }]),
      expected("kyc_reviews", "kyc_reviews_submission_unique", true, [
        { column_name: "submission_id", direction: "ASC" },
      ]),
      expected("kyc_submissions", "kyc_submissions_case_number_unique", true, [
        { column_name: "kyc_case_id", direction: "ASC" },
        { column_name: "submission_number", direction: "ASC" },
      ]),
      expected("kyc_submissions", "kyc_submissions_pkey", true, [
        { column_name: "id", direction: "ASC" },
      ]),
    ]);
  });
});
