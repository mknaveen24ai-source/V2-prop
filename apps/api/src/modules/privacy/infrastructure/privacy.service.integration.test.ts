import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inflateRawSync } from "node:zlib";
import { loadApiConfig, type ApiConfig } from "@propfirm/config/server";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  plantExecutions,
  plantTradingAccounts,
  plantUsers,
  queryBalanceFixture,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { recordRiskFlag } from "@propfirm/database";
import { runWithAdminAudit } from "../../../platform/audit/index.js";
import type { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import { FieldCipher } from "../../../platform/security/field-encryption.js";
import { hashPassword } from "../../auth/shared/index.js";
import { TraderAuthService } from "../../auth/trader/index.js";
import { DrizzleUniversalFundedService } from "../../funded/infrastructure/index.js";
import { activateFundedShellForTest } from "../../funded/infrastructure/funded-activation-fixture.js";
import { DrizzleUniversalPayoutService } from "../../payouts/infrastructure/drizzle-universal-payout-service.js";
import { PayoutProceedService } from "../../payouts/application/payout-proceed-service.js";
import { mapFundedAccountToLifecycle } from "../../payouts/infrastructure/payout-rolling-test-fixtures.js";
import { createPayoutReleaseGate } from "../../payouts/infrastructure/payout-release-gate.js";
import { PrivacyService } from "./privacy.service.js";

/**
 * L-02 / G-02: the export (D-46) and the erasure workflow (D-11, D-33) against a real migrated
 * database, real files and the real encryption. The payout fixture stubs only F-03 compliance.
 */

const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const SUBJECT_ID = "57000000-0000-4000-8000-000000000001";
const CONTROL_ID = "57000000-0000-4000-8000-000000000009";
const ADMIN_ID = "57000000-0000-4000-8000-000000000002";
const APPROVER_ID = "57000000-0000-4000-8000-000000000003";
const PAYER_ID = "57000000-0000-4000-8000-000000000004";
const EXECUTOR_ID = "57000000-0000-4000-8000-000000000005";
const REQUESTING_ADMIN_ID = "57000000-0000-4000-8000-000000000006";
const SUBJECT_EMAIL = "privacy.subject@example.test";
const SUBJECT_PASSWORD = "privacy-fixture-password";
const ACTIVATED_AT = new Date("2026-09-01T09:00:00.000Z");
const REQUEST_AT = new Date("2026-09-12T09:00:00.000Z");
const PAID_AT = new Date("2026-09-16T09:00:00.000Z");
const REVIEW_REASON = "Identity of the requester confirmed against the account on file.";
const DAY = 86_400_000;

const txRef = (seed: string) => createHash("sha256").update(seed).digest("hex");

/** A strict reader for the ZIPs the writer produces. */
function readZip(zip: Buffer): Map<string, string> {
  const end = zip.length - 22;
  if (zip.readUInt32LE(end) !== 0x0605_4b50) throw new Error("not a zip");
  const count = zip.readUInt16LE(end + 10);
  let cursor = zip.readUInt32LE(end + 16);
  const files = new Map<string, string>();
  for (let index = 0; index < count; index += 1) {
    const method = zip.readUInt16LE(cursor + 10);
    const compressed = zip.readUInt32LE(cursor + 20);
    const nameLength = zip.readUInt16LE(cursor + 28);
    const offset = zip.readUInt32LE(cursor + 42);
    const name = zip.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    const start = offset + 30 + zip.readUInt16LE(offset + 26) + zip.readUInt16LE(offset + 28);
    const raw = zip.subarray(start, start + compressed);
    files.set(name, (method === 8 ? inflateRawSync(raw) : raw).toString("utf8"));
    cursor += 46 + nameLength;
  }
  return files;
}

describe("L-02 / G-02 privacy service", () => {
  let database: IsolatedTestDatabase;
  let config: ApiConfig;
  let privacy: PrivacyService;
  let payouts: DrizzleUniversalPayoutService;
  let kycCipher: FieldCipher;
  let exportRoot: string;
  let kycRoot: string;
  let work: string;
  let clock = new Date();
  let fundedAccountId: string;
  let tradingAccountId: string;
  let kycDocumentRef: string;
  let controlDocumentRef: string;
  let passwordHash: string;

  beforeAll(async () => {
    process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"] = Buffer.from(
      Array.from({ length: 32 }, (_, index) => index + 101),
    ).toString("base64");
    work = await mkdtemp(path.join(tmpdir(), "prop-venturas-privacy-"));
    exportRoot = path.join(work, "exports");
    kycRoot = path.join(work, "kyc");
    await mkdir(kycRoot, { recursive: true });
    const base = loadApiConfig();
    config = {
      ...base,
      dataProtection: {
        ...base.dataProtection,
        dsarExport: { ...base.dataProtection.dsarExport, storageRoot: exportRoot },
        kyc: { ...base.dataProtection.kyc, storageRoot: kycRoot },
      },
    };
    kycCipher = new FieldCipher(config.dataProtection.kyc.keyring, "base64");
    passwordHash = await hashPassword(SUBJECT_PASSWORD, config.auth.argon2);
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    payouts = new DrizzleUniversalPayoutService(
      database.client,
      config.dataProtection.payoutDestination,
      createPayoutReleaseGate({ assertPayoutCompliant: () => Promise.resolve() }),
      { assertRequestCompliant: () => Promise.resolve() },
    );
    privacy = new PrivacyService(database.client, config, () => clock, payouts);
  }, 30_000);

  afterAll(async () => {
    delete process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"];
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
    if (work !== undefined) await rm(work, { recursive: true, force: true });
  });

  const query = <Row extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    parameters: readonly unknown[] = [],
  ) => database.client.query<Row>(text, parameters);

  /** The funded account holds 300 of profit on its 5000 start (enough for a 100 payout). */
  async function addProfit() {
    await queryBalanceFixture(
      database,
      tradingAccountId,
      `UPDATE trading_accounts SET balance='5300.00000000',equity_snapshot='5300.00000000',
              realized_pnl_snapshot='300.00000000' WHERE id=$1`,
      [tradingAccountId],
    );
  }

  /** The trader took the profit: balance back to the starting balance. */
  async function settleProfit() {
    await queryBalanceFixture(
      database,
      tradingAccountId,
      `UPDATE trading_accounts SET balance=starting_balance,equity_snapshot=starting_balance,
              realized_pnl_snapshot='0.00000000' WHERE id=$1`,
      [tradingAccountId],
    );
  }

  /** The subject: a funded trader with a paid payout, KYC with a document file, tickets, trades. */
  async function seed() {
    await resetDatabaseTables(database);
    await rm(exportRoot, { recursive: true, force: true });
    await rm(kycRoot, { recursive: true, force: true });
    await mkdir(kycRoot, { recursive: true });
    clock = new Date();
    await query(
      `INSERT INTO users(id,display_number,email_normalized,email_original,email_verified_at,status,created_at,updated_at)
       VALUES ($1,570001,$2,$2,$3,'ACTIVE',$3,$3)`,
      [SUBJECT_ID, SUBJECT_EMAIL, ACTIVATED_AT],
    );
    await query(
      `INSERT INTO trader_credentials(user_id,password_hash,password_changed_at,created_at,updated_at)
       VALUES ($1,$2,$3,$3,$3)`,
      [SUBJECT_ID, passwordHash, ACTIVATED_AT],
    );
    await query(
      `INSERT INTO trader_profiles(user_id,first_name,last_name,country_code,marketing_consent,
         terms_accepted_at,privacy_accepted_at,risk_disclosure_accepted_at,created_at,updated_at)
       VALUES ($1,'Sasha','Subjectson','IN',true,$2,$2,$2,$2,$2)`,
      [SUBJECT_ID, ACTIVATED_AT],
    );
    await plantUsers(
      database.client,
      [{ id: CONTROL_ID, email: "privacy.control@example.test" }],
      ACTIVATED_AT,
    );
    await query(
      `INSERT INTO trader_profiles(user_id,first_name,last_name,country_code,terms_accepted_at,
         privacy_accepted_at,risk_disclosure_accepted_at,created_at,updated_at)
       VALUES ($1,'Corey','Controlson','US',$2,$2,$2,$2,$2)`,
      [CONTROL_ID, ACTIVATED_AT],
    );
    await query(
      `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES ($1,'p-admin@example.test','p-admin@example.test','Admin','SUPER_ADMIN','ACTIVE',$6,$6),
              ($2,'p-approver@example.test','p-approver@example.test','Approver','SUPER_ADMIN','ACTIVE',$6,$6),
              ($3,'p-payer@example.test','p-payer@example.test','Payer','SUPER_ADMIN','ACTIVE',$6,$6),
              ($4,'p-executor@example.test','p-executor@example.test','Executor','SUPER_ADMIN','ACTIVE',$6,$6),
              ($5,'p-requester@example.test','p-requester@example.test','Requester','SUPER_ADMIN','ACTIVE',$6,$6)`,
      [ADMIN_ID, APPROVER_ID, PAYER_ID, EXECUTOR_ID, REQUESTING_ADMIN_ID, ACTIVATED_AT],
    );
    await query(
      `INSERT INTO display_id_counters(namespace,next_value,updated_at)
       VALUES ('FUNDED',5701,$1),('PAYOUT',5701,$1)
       ON CONFLICT(namespace) DO UPDATE SET next_value=EXCLUDED.next_value,updated_at=EXCLUDED.updated_at`,
      [ACTIVATED_AT],
    );
    await query(
      `INSERT INTO challenge_products(id,product_version,challenge_type,account_size,base_price,currency,status,billing_kind,created_at,updated_at)
       VALUES($1,1,'ONE_STEP',10000,9,'USD','ACTIVE','WEEKLY',$2,$2)`,
      [randomUUID(), ACTIVATED_AT],
    );
    const product = await query<{ id: string }>(
      "SELECT id FROM challenge_products WHERE account_size=10000 AND billing_kind='WEEKLY' ORDER BY id LIMIT 1",
    );
    const productId = product.rows[0]!.id;
    const checkoutId = randomUUID();
    const orderId = randomUUID();
    const challengeId = randomUUID();
    await query(
      `INSERT INTO challenge_checkouts
         (id,public_checkout_id,user_id,challenge_product_id,product_snapshot,quantity,
          unit_base_amount,unit_discount_amount,unit_final_amount,total_base_amount,
          total_discount_amount,total_final_amount,currency,code_application_type,status,
          idempotency_key,request_fingerprint,created_at,updated_at,completed_at,version)
       VALUES ($1,$2,$3,$4,'{}',1,10,0,10,10,0,10,'USD','NONE','COMPLETED',$5,$6,$7,$7,$7,0)`,
      [checkoutId, randomUUID(), SUBJECT_ID, productId, randomUUID(), randomUUID(), ACTIVATED_AT],
    );
    await query(
      `INSERT INTO challenge_orders
         (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,
          base_amount,discount_amount,final_amount,currency,code_application_type,status,
          created_at,updated_at,completed_at,version)
       VALUES ($1,$2,$3,$4,$5,'{}',10,0,10,'USD','NONE','COMPLETED',$6,$6,$6,0)`,
      [orderId, randomUUID(), checkoutId, SUBJECT_ID, productId, ACTIVATED_AT],
    );
    await query(
      `INSERT INTO challenges
         (id,user_id,challenge_order_id,challenge_type,challenge_model_id,model_rule_version_id,
          original_account_size,product_version,current_phase_number,status,created_at,completed_at,version)
       VALUES ($1,$2,$3,'ONE_STEP',NULL,NULL,'5000',1,1,'PASSED',$4,$4,1)`,
      [challengeId, SUBJECT_ID, orderId, ACTIVATED_AT],
    );
    const caseId = randomUUID();
    const submissionId = randomUUID();
    await query(
      `INSERT INTO kyc_cases(id,user_id,trigger_type,source_challenge_id,status,created_at,submitted_at,reviewed_at,version)
       VALUES ($1,$2,'CHALLENGE',$3,'APPROVED',$4,$4,$4,3)`,
      [caseId, SUBJECT_ID, challengeId, ACTIVATED_AT],
    );
    await query(
      `INSERT INTO kyc_submissions(id,kyc_case_id,submission_number,first_name_encrypted,last_name_encrypted,
         date_of_birth_encrypted,residential_address_encrypted,country_code,phone_encrypted,submitted_at)
       VALUES ($1,$2,1,$3,$4,$5,$6,'IN',$7,$8)`,
      [
        submissionId,
        caseId,
        kycCipher.encrypt("Sasha"),
        kycCipher.encrypt("Subjectson"),
        kycCipher.encrypt("1990-02-03"),
        kycCipher.encrypt("12 Privacy Lane, Pune"),
        kycCipher.encrypt("+91 555 0100"),
        ACTIVATED_AT,
      ],
    );
    await query(
      `INSERT INTO kyc_reviews(id,kyc_case_id,submission_id,admin_id,decision,reason,customer_safe_reason,required_corrections,created_at)
       VALUES ($1,$2,$3,$4,'APPROVE','Internal note: matched passport 99887766',$5,'[]'::jsonb,$6)`,
      [randomUUID(), caseId, submissionId, ADMIN_ID, "Approved, thank you", ACTIVATED_AT],
    );
    // Real document files for the subject and for the control person.
    kycDocumentRef = `${randomUUID()}.bin`;
    controlDocumentRef = `${randomUUID()}.bin`;
    await writeFile(path.join(kycRoot, kycDocumentRef), "subject document bytes");
    await writeFile(path.join(kycRoot, controlDocumentRef), "control document bytes");
    await query(
      `INSERT INTO kyc_documents(id,kyc_submission_id,document_type,storage_object_ref,content_type,size_bytes,uploaded_at)
       VALUES ($1,$2,'GOVERNMENT_ID',$3,'image/png',22,$4)`,
      [randomUUID(), submissionId, kycDocumentRef, ACTIVATED_AT],
    );
    const controlCase = randomUUID();
    const controlSubmission = randomUUID();
    await query(
      `INSERT INTO kyc_cases(id,user_id,trigger_type,status,created_at)
       VALUES ($1,$2,'COMPETITION','SUBMITTED',$3)`,
      [controlCase, CONTROL_ID, ACTIVATED_AT],
    );
    await query(
      `INSERT INTO kyc_submissions(id,kyc_case_id,submission_number,first_name_encrypted,last_name_encrypted,
         date_of_birth_encrypted,residential_address_encrypted,country_code,phone_encrypted,submitted_at)
       VALUES ($1,$2,1,$3,$3,$3,$3,'US',$3,$4)`,
      [controlSubmission, controlCase, kycCipher.encrypt("Corey-private"), ACTIVATED_AT],
    );
    await query(
      `INSERT INTO kyc_documents(id,kyc_submission_id,document_type,storage_object_ref,content_type,size_bytes,uploaded_at)
       VALUES ($1,$2,'GOVERNMENT_ID',$3,'image/png',22,$4)`,
      [randomUUID(), controlSubmission, controlDocumentRef, ACTIVATED_AT],
    );

    const funded = await new DrizzleUniversalFundedService(
      database.client,
    ).ensureForApprovedChallenge(challengeId, ACTIVATED_AT);
    fundedAccountId = funded.fundedAccountId;
    // Phase 10: the service creates the shell only; the fixture plants the ACTIVE Funded account.
    tradingAccountId = (
      await activateFundedShellForTest(database.client, fundedAccountId, ACTIVATED_AT)
    ).tradingAccountId;
    // Phase 10: payout authority needs a lifecycle-mapped, paid account.
    await mapFundedAccountToLifecycle(database, {
      userId: SUBJECT_ID,
      adminId: ADMIN_ID,
      checkoutId,
      fundedAccountId,
      tradingAccountId,
      size: "10000",
    });
    // D-55: the funded account starts settled (no unpaid profit); a payout fixture adds profit.
    await settleProfit();
    // Trades on a second account of the subject and one of the control person.
    const tradeAccount = randomUUID();
    const controlAccount = randomUUID();
    await plantTradingAccounts(
      database.client,
      [
        { id: tradeAccount, userId: SUBJECT_ID },
        { id: controlAccount, userId: CONTROL_ID },
      ],
      ACTIVATED_AT,
    );
    await plantExecutions(database.client, [
      {
        accountId: tradeAccount,
        symbol: "EURUSD",
        side: "BUY",
        volume: "1.00000000",
        executedAt: PAID_AT,
        price: "1.10234",
      },
      {
        accountId: controlAccount,
        symbol: "GBPUSD",
        side: "SELL",
        volume: "2.00000000",
        executedAt: PAID_AT,
        price: "1.30777",
      },
    ]);

    const ticketId = randomUUID();
    await query(
      `INSERT INTO support_tickets(id,public_ticket_id,user_id,category,priority,status,subject,created_at,updated_at)
       VALUES ($1,'T-PRIV-1',$2,'GENERAL','NORMAL','OPEN','Where is my payout, Sasha asks',$3,$3)`,
      [ticketId, SUBJECT_ID, ACTIVATED_AT],
    );
    await query(
      `INSERT INTO support_messages(id,ticket_id,author_type,visibility,body,created_at)
       VALUES ($1,$2,'TRADER','CUSTOMER_VISIBLE','Please call me on 555-0100',$3),
              ($4,$2,'SUPPORT','INTERNAL_NOTE','Staff-only suspicion about the customer',$3)`,
      [randomUUID(), ticketId, ACTIVATED_AT, randomUUID()],
    );
    await query(
      `INSERT INTO security_events(id,principal_type,principal_id,event_type,ip,device_id,user_agent,success,metadata,created_at)
       VALUES ($1,'TRADER',$2,'TRADER_LOGIN_SUCCEEDED','203.0.113.77','device-subject','Mozilla/5.0 Subject',true,'{}'::jsonb,$3)`,
      [randomUUID(), SUBJECT_ID, ACTIVATED_AT],
    );
    await query(
      `INSERT INTO trader_sessions(id,user_id,device_id,refresh_family_id,refresh_secret_hash,rotation_counter,token_version,
         created_ip,last_ip,user_agent,approx_country,created_at,last_active_at,expires_at,version)
       VALUES ($1,$2,'device-subject',$3,'secret-hash-never-exported',0,1,'203.0.113.77','203.0.113.78','Mozilla/5.0 Subject','IN',$4,$4,$4::timestamptz+interval '30 days',0)`,
      [randomUUID(), SUBJECT_ID, randomUUID(), ACTIVATED_AT],
    );
    const documentId = randomUUID();
    await query(
      `INSERT INTO policy_documents(id,document_type,version,title,content,content_sha256,published_at,effective_at,created_at)
       VALUES($1,'TERMS','v-privacy','Terms','Terms text. DRAFT - REQUIRES LEGAL REVIEW',
              encode(sha256(convert_to('Terms text. DRAFT - REQUIRES LEGAL REVIEW','UTF8')),'hex'),$2,$2,$2)`,
      [documentId, ACTIVATED_AT],
    );
    await query(
      `INSERT INTO policy_acceptances(id,user_id,document_id,document_type,version,content_sha256,accepted_at,ip,user_agent,context)
       SELECT $1,$2,id,document_type,version,content_sha256,$3,'203.0.113.77','Mozilla/5.0 Subject','REGISTER'
         FROM policy_documents WHERE id=$4`,
      [randomUUID(), SUBJECT_ID, ACTIVATED_AT, documentId],
    );
    await query(
      `INSERT INTO admin_audit_events(id,surface,actor_id,actor_role,action,target_type,target_id,"before","after",request_id,recorded_in_transaction)
       VALUES ($1,'ADMIN',$2,'SUPER_ADMIN','USER_SUSPEND','USER',$3,'{"status":"ACTIVE"}','{"status":"SUSPENDED","reason":"Sasha chargeback complaint"}',$4,true)`,
      [randomUUID(), ADMIN_ID, SUBJECT_ID, `req-${randomUUID()}`],
    );
    await query(
      `INSERT INTO identity_signals(id,user_id,signal_type,signal_hash,source,first_seen_at,last_seen_at)
       VALUES ($1,$2,'EMAIL',$3,'REGISTRATION',$4,$4)`,
      [randomUUID(), SUBJECT_ID, "d".repeat(64), ACTIVATED_AT],
    );
  }
  beforeEach(() => seed(), 30_000);

  /** The Admin Proceed that releases the account hold a settled payout leaves behind (Phase 8). */
  async function proceedPayout(payoutId: string) {
    const versions = (
      await query<{ payout_version: string; lifecycle_version: string }>(
        `SELECT p.version::text AS payout_version,l.version::text AS lifecycle_version
           FROM payout_requests p JOIN account_lifecycles l ON l.funded_account_id=p.funded_account_id
          WHERE p.id=$1`,
        [payoutId],
      )
    ).rows[0];
    if (versions === undefined) throw new Error("PROCEED_FIXTURE_MISSING");
    const service = new PayoutProceedService(
      database.client,
      createPayoutReleaseGate({ assertPayoutCompliant: () => Promise.resolve() }),
    );
    return runWithAdminAudit(
      {
        handler: "AdminPayoutApiController.proceed",
        surface: "ADMIN",
        action: "PAYOUT_PROCEED",
        targetType: "PAYOUT",
        routeTargetId: payoutId,
        ip: null,
        userAgent: null,
        requestId: randomUUID(),
        actor: { id: ADMIN_ID, role: "SUPER_ADMIN" },
        recorded: 0,
      },
      () =>
        service.proceed({
          payoutId,
          adminId: ADMIN_ID,
          expectedPayoutVersion: BigInt(versions.payout_version),
          expectedLifecycleVersion: BigInt(versions.lifecycle_version),
          reason: "Reviewed before the next payout",
          idempotencyKey: randomUUID(),
        }),
    );
  }

  async function paidPayout() {
    await addProfit();
    const requested = await payouts.request({
      userId: SUBJECT_ID,
      fundedAccountId,
      requestedAmount: "300.00000000",
      destination: {
        asset: "USDT",
        network: "TRC20",
        wallet: "TXprivacyFixtureWalletAddress123456",
        confirmWallet: "TXprivacyFixtureWalletAddress123456",
      },
      idempotencyKey: randomUUID(),
      passwordReentryVerified: true,
      requestedAt: REQUEST_AT,
    });
    let current = await payouts.transition({
      payoutId: requested.id,
      expectedVersion: BigInt(requested.version),
      adminId: ADMIN_ID,
      action: "START_REVIEW",
      reason: "Evidence review started",
      at: PAID_AT,
    });
    current = await payouts.transition({
      payoutId: requested.id,
      expectedVersion: BigInt(current.version),
      adminId: APPROVER_ID,
      action: "APPROVE",
      reason: "Evidence verified",
      at: PAID_AT,
    });
    current = await payouts.transition({
      payoutId: requested.id,
      expectedVersion: BigInt(current.version),
      adminId: PAYER_ID,
      action: "MARK_PROCESSING",
      reason: "Transfer accepted",
      at: PAID_AT,
    });
    return payouts.markPaid({
      payoutId: requested.id,
      expectedVersion: BigInt(current.version),
      adminId: PAYER_ID,
      provider: "MANUAL_FIRM_WALLET",
      providerReference: txRef(`privacy-${requested.id}`),
      providerIdempotencyKey: `privacy-key-${requested.id}`,
      assetQuantity: current.traderNetAmount ?? "",
      at: PAID_AT,
    });
  }

  async function exportReady(service = privacy) {
    const requested = await service.requestExport(SUBJECT_ID, {
      ip: "203.0.113.77",
      userAgent: "UA",
    });
    clock = new Date(clock.getTime() + 1_000);
    const batch = await service.processBatch();
    return { requested, batch };
  }

  describe("DSAR export (D-46)", () => {
    it("builds an encrypted ZIP with every section for the requester only, behind a 7 day link", async () => {
      const payout = await paidPayout();
      const { requested, batch } = await exportReady();
      expect(requested.status).toBe("REQUESTED");
      expect(batch).toMatchObject({ exportsBuilt: 1, exportsFailed: 0, exportsRetried: 0 });

      const listed = await privacy.listExports(SUBJECT_ID);
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({ id: requested.id, status: "READY", downloadCount: 0 });
      const readyAt = new Date(listed[0]!.readyAt!).getTime();
      expect(new Date(listed[0]!.expiresAt!).getTime() - readyAt).toBe(7 * DAY);
      // The trader-facing listing never reveals where the file is.
      expect(JSON.stringify(listed)).not.toMatch(/zip\.enc|storage/);

      // Encrypted at rest: one random-named file, not a ZIP, no plaintext inside.
      const files = await readdir(exportRoot);
      expect(files).toHaveLength(1);
      expect(files[0]).toMatch(/^[0-9a-f]{32}\.zip\.enc$/);
      const stored = await readFile(path.join(exportRoot, files[0]!));
      expect(stored.subarray(0, 2).toString("latin1")).not.toBe("PK");
      for (const secret of ["Subjectson", SUBJECT_EMAIL, "Privacy Lane", "PK\u0003\u0004"])
        expect(stored.includes(Buffer.from(secret)), secret).toBe(false);
      expect(((await stat(path.join(exportRoot, files[0]!))).mode & 0o777).toString(8)).toBe("600");
      const row = await query<{ encrypted_sha256: string; encrypted_size_bytes: string }>(
        "SELECT encrypted_sha256,encrypted_size_bytes::text FROM data_export_requests WHERE id=$1",
        [requested.id],
      );
      expect(row.rows[0]?.encrypted_sha256).toBe(createHash("sha256").update(stored).digest("hex"));
      expect(row.rows[0]?.encrypted_size_bytes).toBe(String(stored.length));

      // The owner's download decrypts back to a valid ZIP with every section.
      const download = await privacy.downloadExport(SUBJECT_ID, requested.id, {
        ip: "203.0.113.77",
        userAgent: "UA",
        sessionId: randomUUID(),
      });
      expect(download.fileName).toMatch(/^prop-venturas-data-export-\d{4}-\d{2}-\d{2}\.zip$/);
      const archive = readZip(download.bytes);
      expect([...archive.keys()]).toEqual([
        "README.txt",
        "profile.json",
        "kyc.json",
        "orders-and-payments.json",
        "accounts.json",
        "lifecycle-evidence.json",
        "trades.json",
        "payouts.json",
        "support.json",
        "policy-acceptances.json",
        "security.json",
      ]);
      for (const [name, content] of archive)
        if (name.endsWith(".json"))
          expect(() => JSON.parse(content) as unknown, name).not.toThrow();

      const profile = JSON.parse(archive.get("profile.json")!) as {
        account: { email: string; status: string }[];
        profile: { first_name: string; last_name: string }[];
      };
      expect(profile.account[0]).toMatchObject({ email: SUBJECT_EMAIL, status: "ACTIVE" });
      expect(profile.profile[0]).toMatchObject({ first_name: "Sasha", last_name: "Subjectson" });

      const kyc = JSON.parse(archive.get("kyc.json")!) as {
        submissions: Record<string, string>[];
        documents: Record<string, unknown>[];
        reviews: Record<string, unknown>[];
      };
      expect(kyc.submissions[0]).toMatchObject({
        firstName: "Sasha",
        lastName: "Subjectson",
        dateOfBirth: "1990-02-03",
        residentialAddress: "12 Privacy Lane, Pune",
        phone: "+91 555 0100",
      });
      // Document metadata yes, images and internal notes no.
      expect(kyc.documents[0]).toMatchObject({
        document_type: "GOVERNMENT_ID",
        content_type: "image/png",
      });
      expect(JSON.stringify(kyc)).not.toContain("subject document bytes");
      expect(kyc.reviews[0]).toMatchObject({
        decision: "APPROVE",
        customer_safe_reason: "Approved, thank you",
      });
      expect(archive.get("kyc.json")).not.toContain("99887766");

      // Money is exact text, the payout address is decrypted for its owner.
      const payoutsFile = JSON.parse(archive.get("payouts.json")!) as {
        payouts: Record<string, unknown>[];
        transfers: Record<string, unknown>[];
        statusHistory: Record<string, unknown>[];
        decisions: { decision: string; customer_safe_reason: string | null }[];
      };
      expect(payoutsFile.payouts).toHaveLength(1);
      expect(payoutsFile.payouts[0]).toMatchObject({
        id: payout.id,
        requested_gross_amount: "300.00000000",
        trader_net_amount: "180.00000000",
        status: "PAID",
        network: "TRON_TRC20",
        walletAddress: "TXprivacyFixtureWalletAddress123456",
      });
      expect(payoutsFile.transfers[0]).toMatchObject({ asset_quantity: "180.00000000" });
      expect(payoutsFile.statusHistory.length).toBeGreaterThan(3);
      // Review L-4: the reasons admins typed on each step are staff notes, not exported.
      for (const internal of ["Evidence review started", "Evidence verified", "Transfer accepted"])
        expect(archive.get("payouts.json"), internal).not.toContain(internal);
      expect(archive.get("README.txt")).toMatch(/payout steps/);
      expect(JSON.stringify(payoutsFile.statusHistory[0])).not.toMatch(/reason/);
      // What was written for the trader is: the approval has none, the rejection's message does.
      expect(payoutsFile.decisions.map((decision) => decision.decision)).toEqual(["APPROVE_EXACT"]);
      expect(payoutsFile.decisions[0]).toMatchObject({ customer_safe_reason: null });
      expect(archive.get("trades.json")).toContain('"execution_price": 1.10234');
      const accounts = JSON.parse(archive.get("accounts.json")!) as {
        tradingAccounts: Record<string, unknown>[];
        fundedAccounts: Record<string, unknown>[];
      };
      expect(accounts.tradingAccounts.length).toBe(2);
      expect(accounts.fundedAccounts).toHaveLength(1);
      const orders = JSON.parse(archive.get("orders-and-payments.json")!) as {
        checkouts: Record<string, unknown>[];
        orders: Record<string, unknown>[];
      };
      expect(orders.checkouts).toHaveLength(1);
      expect(orders.orders[0]).toMatchObject({ final_amount: 10 });

      const support = JSON.parse(archive.get("support.json")!) as {
        tickets: Record<string, unknown>[];
        messages: { body: string }[];
      };
      expect(support.tickets[0]).toMatchObject({ subject: "Where is my payout, Sasha asks" });
      expect(support.messages.map((message) => message.body)).toEqual([
        "Please call me on 555-0100",
      ]);
      const acceptances = JSON.parse(archive.get("policy-acceptances.json")!) as Record<
        string,
        unknown
      >[];
      expect(acceptances[0]).toMatchObject({
        document_type: "TERMS",
        version: "v-privacy",
        ip: "203.0.113.77",
      });
      const security = JSON.parse(archive.get("security.json")!) as {
        events: { event_type: string }[];
        sessions: Record<string, unknown>[];
      };
      expect(security.events.map((event) => event.event_type)).toContain("TRADER_LOGIN_SUCCEEDED");
      expect(security.sessions[0]).toMatchObject({
        created_ip: "203.0.113.77",
        approx_country: "IN",
      });

      // Nothing about anybody else, and no secrets.
      const everything = [...archive.values()].join("\n");
      for (const forbidden of [
        "Controlson",
        "Corey",
        "privacy.control@example.test",
        "GBPUSD",
        "Corey-private",
        "$argon2",
        "secret-hash-never-exported",
        "Staff-only suspicion",
        "wallet_normalized_hash",
        "password_hash",
        "d".repeat(64),
      ])
        expect(everything, forbidden).not.toContain(forbidden);

      // Requesting and fetching are on the security log (ids and network data only).
      const events = await query<{
        event_type: string;
        ip: string | null;
        metadata: Record<string, unknown>;
      }>(
        `SELECT event_type,host(ip) AS ip,metadata FROM security_events
          WHERE principal_id=$1 AND event_type LIKE 'DATA_EXPORT_%' ORDER BY event_type`,
        [SUBJECT_ID],
      );
      expect(events.rows.map((event) => event.event_type)).toEqual([
        "DATA_EXPORT_DOWNLOADED",
        "DATA_EXPORT_READY",
        "DATA_EXPORT_REQUESTED",
      ]);
      expect(events.rows.every((event) => event.metadata["exportId"] === requested.id)).toBe(true);
      expect((await privacy.listExports(SUBJECT_ID))[0]?.downloadCount).toBe(1);
    });

    it("DB-02: exports the decrypted profile names in the same profile.json fields", async () => {
      // Ciphertext that differs from the plaintext copy proves the export decrypts.
      await query(
        `UPDATE trader_profiles SET first_name_encrypted=$2,last_name_encrypted=$3 WHERE user_id=$1`,
        [SUBJECT_ID, kycCipher.encrypt("Sascha"), kycCipher.encrypt("Subjektson")],
      );
      const { requested } = await exportReady();
      const download = await privacy.downloadExport(SUBJECT_ID, requested.id, {
        ip: "203.0.113.77",
        userAgent: "UA",
        sessionId: randomUUID(),
      });
      const text = readZip(download.bytes).get("profile.json")!;
      const profile = JSON.parse(text) as { profile: Record<string, unknown>[] };
      expect(profile.profile).toHaveLength(1);
      expect(Object.keys(profile.profile[0]!).sort()).toEqual(
        [
          "country_code",
          "created_at",
          "first_name",
          "has_phone_on_file",
          "last_name",
          "marketing_consent",
          "privacy_accepted_at",
          "risk_disclosure_accepted_at",
          "terms_accepted_at",
          "updated_at",
        ].sort(),
      );
      expect(profile.profile[0]).toMatchObject({
        first_name: "Sascha",
        last_name: "Subjektson",
        country_code: "IN",
        has_phone_on_file: false,
        marketing_consent: true,
      });
      expect(text).not.toContain("v1:");
    });

    it("review L-4: exports the message written for the trader on a rejection, never the staff step notes", async () => {
      // A settled rolling payout holds the account until an Admin Proceed, so the rejected request
      // is released by Proceed before the paid one.
      await addProfit();
      const second = await payouts.request({
        userId: SUBJECT_ID,
        fundedAccountId,
        requestedAmount: "300.00000000",
        destination: {
          asset: "USDT",
          network: "TRC20",
          wallet: "TXprivacyFixtureWalletAddress123456",
          confirmWallet: "TXprivacyFixtureWalletAddress123456",
        },
        idempotencyKey: randomUUID(),
        passwordReentryVerified: true,
        requestedAt: new Date("2026-09-19T09:00:00.000Z"),
      });
      const reviewing = await payouts.transition({
        payoutId: second.id,
        expectedVersion: BigInt(second.version),
        adminId: ADMIN_ID,
        action: "START_REVIEW",
        reason: "INTERNAL: linked to another account, see the fraud ticket",
        at: new Date("2026-09-19T10:00:00.000Z"),
      });
      await payouts.transition({
        payoutId: second.id,
        expectedVersion: BigInt(reviewing.version),
        adminId: ADMIN_ID,
        action: "REJECT",
        reason: "Please resubmit with a wallet on the TRON network.",
        at: new Date("2026-09-19T11:00:00.000Z"),
      });
      await proceedPayout(second.id);
      await paidPayout();
      const { requested } = await exportReady();
      const download = await privacy.downloadExport(SUBJECT_ID, requested.id, {});
      const file = readZip(download.bytes).get("payouts.json")!;
      const parsed = JSON.parse(file) as {
        decisions: { decision: string; customer_safe_reason: string | null }[];
        statusHistory: Record<string, unknown>[];
      };
      expect(parsed.decisions.map((decision) => decision.decision).sort()).toEqual([
        "APPROVE_EXACT",
        "REJECT_KEEP",
      ]);
      expect(parsed.decisions.find((d) => d.decision === "REJECT_KEEP")?.customer_safe_reason).toBe(
        "Please resubmit with a wallet on the TRON network.",
      );
      expect(file).not.toContain("INTERNAL: linked to another account");
      expect(parsed.statusHistory.every((event) => !("reason" in event))).toBe(true);
    });

    it("keeps one export at a time and refuses another while a ready one is valid", async () => {
      const first = await privacy.requestExport(SUBJECT_ID, {});
      const again = await privacy.requestExport(SUBJECT_ID, {});
      expect(again.id).toBe(first.id);
      await privacy.processBatch();
      await expect(privacy.requestExport(SUBJECT_ID, {})).rejects.toThrow(
        "DATA_EXPORT_ALREADY_READY",
      );
      // After the link expired a new one may be requested.
      clock = new Date(clock.getTime() + 7 * DAY + 60_000);
      await privacy.processBatch();
      const fresh = await privacy.requestExport(SUBJECT_ID, {});
      expect(fresh.id).not.toBe(first.id);
    });

    it("refuses another trader, a link that is not ready, and an expired link, and removes the expired file", async () => {
      const { requested } = await exportReady();
      // Another trader is told the export does not exist.
      await expect(privacy.downloadExport(CONTROL_ID, requested.id, {})).rejects.toThrow(
        "DATA_EXPORT_NOT_FOUND",
      );
      await expect(privacy.downloadExport(SUBJECT_ID, randomUUID(), {})).rejects.toThrow(
        "DATA_EXPORT_NOT_FOUND",
      );
      expect(
        (await query("SELECT 1 FROM security_events WHERE event_type='DATA_EXPORT_DOWNLOADED'"))
          .rowCount,
      ).toBe(0);
      // Just before the expiry it still works; at the expiry it does not.
      const row = await query<{ expires_at: Date }>(
        "SELECT expires_at FROM data_export_requests WHERE id=$1",
        [requested.id],
      );
      const expiresAt = row.rows[0]!.expires_at;
      clock = new Date(expiresAt.getTime() - 1_000);
      await expect(privacy.downloadExport(SUBJECT_ID, requested.id, {})).resolves.toBeDefined();
      clock = expiresAt;
      await expect(privacy.downloadExport(SUBJECT_ID, requested.id, {})).rejects.toThrow(
        "DATA_EXPORT_EXPIRED",
      );
      expect(await readdir(exportRoot)).toHaveLength(1);
      const batch = await privacy.processBatch();
      expect(batch.exportsExpired).toBe(1);
      expect(await readdir(exportRoot)).toHaveLength(0);
      expect((await privacy.listExports(SUBJECT_ID))[0]).toMatchObject({ status: "EXPIRED" });
      await expect(privacy.downloadExport(SUBJECT_ID, requested.id, {})).rejects.toThrow(
        "DATA_EXPORT_EXPIRED",
      );

      const queued = await privacy.requestExport(SUBJECT_ID, {});
      await expect(privacy.downloadExport(SUBJECT_ID, queued.id, {})).rejects.toThrow(
        "DATA_EXPORT_NOT_READY",
      );
    });

    it("refuses a file that was changed on disk or encrypted for another request", async () => {
      const { requested } = await exportReady();
      const [name] = await readdir(exportRoot);
      const target = path.join(exportRoot, name!);
      const original = await readFile(target);
      const tampered = Buffer.from(original);
      tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 1;
      await writeFile(target, tampered);
      await expect(privacy.downloadExport(SUBJECT_ID, requested.id, {})).rejects.toThrow(
        "DATA_EXPORT_UNAVAILABLE",
      );
      await rm(target);
      await expect(privacy.downloadExport(SUBJECT_ID, requested.id, {})).rejects.toThrow(
        "DATA_EXPORT_UNAVAILABLE",
      );
    });

    it("retries a failing build and records FAILED after three attempts, leaving no partial file", async () => {
      // A storage root that is a regular file cannot hold exports.
      const blocked = path.join(work, "not-a-directory");
      await writeFile(blocked, "x");
      const broken = new PrivacyService(
        database.client,
        {
          ...config,
          dataProtection: {
            ...config.dataProtection,
            dsarExport: { ...config.dataProtection.dsarExport, storageRoot: blocked },
          },
        },
        () => clock,
      );
      const requested = await broken.requestExport(SUBJECT_ID, {});
      const outcomes: string[] = [];
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const batch = await broken.processBatch();
        outcomes.push(`${batch.exportsRetried}/${batch.exportsFailed}`);
      }
      expect(outcomes).toEqual(["1/0", "1/0", "0/1"]);
      const row = await query<{ status: string; failure_code: string; attempt_count: number }>(
        "SELECT status,failure_code,attempt_count FROM data_export_requests WHERE id=$1",
        [requested.id],
      );
      expect(row.rows[0]).toEqual({
        status: "FAILED",
        failure_code: "EXPORT_BUILD_FAILED",
        attempt_count: 3,
      });
      // A failed request does not block asking again.
      await expect(privacy.requestExport(SUBJECT_ID, {})).resolves.toMatchObject({
        status: "REQUESTED",
      });
    });

    it("recovers an export left in PROCESSING by a crashed run", async () => {
      const requested = await privacy.requestExport(SUBJECT_ID, {});
      await query(
        "UPDATE data_export_requests SET status='PROCESSING',processing_started_at=$2,attempt_count=1 WHERE id=$1",
        [requested.id, new Date(clock.getTime() - 3_600_000)],
      );
      const batch = await privacy.processBatch();
      expect(batch.exportsBuilt).toBe(1);
      expect((await privacy.listExports(SUBJECT_ID))[0]?.status).toBe("READY");
    });

    it("lets admins see status and counters, never the file", async () => {
      await exportReady();
      const listed = await privacy.listExportsForAdmin();
      expect(listed).toHaveLength(1);
      expect(listed[0]).toMatchObject({
        userId: SUBJECT_ID,
        displayNumber: "570001",
        status: "READY",
      });
      expect(JSON.stringify(listed)).not.toMatch(/zip\.enc|sha|SUBJECT/i);
    });
  });

  describe("erasure workflow (D-11, D-33)", () => {
    /** Digest of the money-bearing records that must never change. */
    async function financialDigests() {
      const tables = [
        "ledger_transactions",
        "ledger_entries",
        "balance_mutations",
        "trade_executions",
        "payout_requests",
        "payout_provider_transfers",
        "payout_status_events",
        "payout_reviews",
        "trading_accounts",
        "funded_accounts",
        "challenge_orders",
        "challenge_checkouts",
      ] as const;
      const digests: Record<string, string> = {};
      for (const table of tables) {
        const result = await query<{ digest: string; n: string }>(
          `SELECT md5(COALESCE(string_agg(t::text,',' ORDER BY t.id::text),'')) AS digest,count(*)::text AS n FROM ${table} t`,
        );
        digests[table] = `${result.rows[0]?.n}:${result.rows[0]?.digest}`;
      }
      return digests;
    }

    function asAdmin<Result>(
      adminId: string,
      action: string,
      targetId: string,
      run: () => Promise<Result>,
    ) {
      return runWithAdminAudit(
        {
          handler: "AdminPrivacyController.test",
          surface: "ADMIN",
          action,
          targetType: "DATA_ERASURE_REQUEST",
          routeTargetId: targetId,
          ip: "203.0.113.50",
          userAgent: "privacy-test",
          requestId: `req-${randomUUID()}`,
          actor: { id: adminId, role: "SUPER_ADMIN" },
          recorded: 0,
        },
        run,
      );
    }

    async function approvedRequest() {
      await settleProfit();
      const created = await privacy.requestErasure({
        userId: SUBJECT_ID,
        requestedBy: "TRADER",
        note: "Please delete everything about Sasha Subjectson",
        context: { ip: "203.0.113.77", userAgent: "UA" },
      });
      await asAdmin(APPROVER_ID, "PRIVACY_ERASURE_REVIEW", created.id, () =>
        privacy.reviewErasure({
          requestId: created.id,
          adminId: APPROVER_ID,
          decision: "APPROVE",
          reason: REVIEW_REASON,
        }),
      );
      return created.id;
    }

    it("needs an approval by an admin before anything is erased, and a reason", async () => {
      const created = await privacy.requestErasure({
        userId: SUBJECT_ID,
        requestedBy: "TRADER",
        context: { ip: "203.0.113.77" },
      });
      expect(created).toMatchObject({ status: "REQUESTED", requestedBy: "TRADER" });
      // Asking again returns the open request.
      expect(
        (await privacy.requestErasure({ userId: SUBJECT_ID, requestedBy: "TRADER", context: {} }))
          .id,
      ).toBe(created.id);
      expect(await privacy.traderErasureStatus(SUBJECT_ID)).toMatchObject({
        id: created.id,
        status: "REQUESTED",
      });
      // Not approved: execution is refused and the person is untouched.
      await expect(
        privacy.executeErasure({ requestId: created.id, adminId: EXECUTOR_ID }),
      ).rejects.toThrow("PRIVACY_ERASURE_NOT_APPROVED");
      expect(
        (await query("SELECT status FROM users WHERE id=$1", [SUBJECT_ID])).rows[0]?.["status"],
      ).toBe("ACTIVE");
      // A review needs a real reason (database check) and the decision is audited.
      await expect(
        privacy.reviewErasure({
          requestId: created.id,
          adminId: APPROVER_ID,
          decision: "APPROVE",
          reason: "ok",
        }),
      ).rejects.toMatchObject({ constraint: "data_erasure_requests_review_check" });
      await expect(
        privacy.reviewErasure({
          requestId: randomUUID(),
          adminId: APPROVER_ID,
          decision: "APPROVE",
          reason: REVIEW_REASON,
        }),
      ).rejects.toThrow("PRIVACY_ERASURE_NOT_FOUND");
      const rejected = await asAdmin(APPROVER_ID, "PRIVACY_ERASURE_REVIEW", created.id, () =>
        privacy.reviewErasure({
          requestId: created.id,
          adminId: APPROVER_ID,
          decision: "REJECT",
          reason: "Open dispute: the account must be kept for now.",
        }),
      );
      expect(rejected).toMatchObject({ status: "REJECTED", reviewedByAdminId: APPROVER_ID });
      await expect(
        privacy.reviewErasure({
          requestId: created.id,
          adminId: APPROVER_ID,
          decision: "APPROVE",
          reason: REVIEW_REASON,
        }),
      ).rejects.toThrow("PRIVACY_ERASURE_NOT_PENDING");
      const audit = await query<{ action: string; actor_id: string }>(
        `SELECT action,actor_id FROM admin_audit_events WHERE target_id=$1 ORDER BY occurred_at`,
        [created.id],
      );
      expect(audit.rows).toEqual([{ action: "PRIVACY_ERASURE_REVIEW", actor_id: APPROVER_ID }]);
    });

    it("never lets the admin who filed a request review it", async () => {
      const filed = await asAdmin(REQUESTING_ADMIN_ID, "PRIVACY_ERASURE_REQUEST", "new", () =>
        privacy.requestErasure({
          userId: SUBJECT_ID,
          requestedBy: "ADMIN",
          adminId: REQUESTING_ADMIN_ID,
          note: "Emailed request",
          context: {},
        }),
      );
      expect(filed.requestedBy).toBe("ADMIN");
      await settleProfit();
      await expect(
        privacy.reviewErasure({
          requestId: filed.id,
          adminId: REQUESTING_ADMIN_ID,
          decision: "APPROVE",
          reason: REVIEW_REASON,
        }),
      ).rejects.toThrow("PRIVACY_ERASURE_SEPARATION_OF_DUTIES");
      expect(
        (
          await asAdmin(APPROVER_ID, "PRIVACY_ERASURE_REVIEW", filed.id, () =>
            privacy.reviewErasure({
              requestId: filed.id,
              adminId: APPROVER_ID,
              decision: "APPROVE",
              reason: REVIEW_REASON,
            }),
          )
        ).status,
      ).toBe("APPROVED");
    });

    it("D-55: refuses approval and execution while an ACTIVE funded account holds unpaid profit", async () => {
      await addProfit();
      const created = await privacy.requestErasure({
        userId: SUBJECT_ID,
        requestedBy: "TRADER",
        context: {},
      });
      const approve = () =>
        asAdmin(APPROVER_ID, "PRIVACY_ERASURE_REVIEW", created.id, () =>
          privacy.reviewErasure({
            requestId: created.id,
            adminId: APPROVER_ID,
            decision: "APPROVE",
            reason: REVIEW_REASON,
          }),
        );
      const [listed] = await privacy.listErasures("REQUESTED");
      expect(listed?.blockers).toMatchObject({ unpaidProfitAccounts: 1, unverifiedAccounts: 0 });
      await expect(approve()).rejects.toThrow("PRIVACY_ERASURE_UNPAID_PROFIT");
      expect((await privacy.traderErasureStatus(SUBJECT_ID))?.status).toBe("REQUESTED");
      // Even one cent of profit counts: any positive eligible gross is unpaid profit.
      await queryBalanceFixture(
        database,
        tradingAccountId,
        `UPDATE trading_accounts SET balance='5000.01000000',equity_snapshot='5000.01000000' WHERE id=$1`,
        [tradingAccountId],
      );
      await expect(approve()).rejects.toThrow("PRIVACY_ERASURE_UNPAID_PROFIT");

      // Settled: the request can be approved...
      await settleProfit();
      expect((await approve()).status).toBe("APPROVED");
      // ...but profit that appears afterwards stops the execution, and nothing is touched.
      await addProfit();
      await expect(
        privacy.executeErasure({ requestId: created.id, adminId: EXECUTOR_ID }),
      ).rejects.toThrow("PRIVACY_ERASURE_UNPAID_PROFIT");
      expect(
        (await query("SELECT status FROM users WHERE id=$1", [SUBJECT_ID])).rows[0]?.["status"],
      ).toBe("ACTIVE");
      expect(
        (await query("SELECT status FROM data_erasure_requests WHERE id=$1", [created.id]))
          .rows[0]?.["status"],
      ).toBe("APPROVED");
      await settleProfit();
      await expect(
        privacy.executeErasure({ requestId: created.id, adminId: EXECUTOR_ID }),
      ).resolves.toMatchObject({ status: "COMPLETED" });
    });

    it("D-55: a closed funded account with profit no longer blocks, and an unevaluable account is refused, not assumed fine", async () => {
      await addProfit();
      const created = await privacy.requestErasure({
        userId: SUBJECT_ID,
        requestedBy: "TRADER",
        context: {},
      });
      const approveWith = (service: PrivacyService) =>
        service.reviewErasure({
          requestId: created.id,
          adminId: APPROVER_ID,
          decision: "APPROVE",
          reason: REVIEW_REASON,
        });
      // No eligibility source, or one that fails: fail closed with its own code.
      const unverifiable = new PrivacyService(database.client, config, () => clock);
      await expect(approveWith(unverifiable)).rejects.toThrow("PRIVACY_ERASURE_PROFIT_UNVERIFIED");
      const failing = new PrivacyService(database.client, config, () => clock, {
        eligibility: () => Promise.reject(new Error("PAYOUT_FUNDED_ACCOUNT_NOT_ACTIVE")),
      });
      await expect(approveWith(failing)).rejects.toThrow("PRIVACY_ERASURE_PROFIT_UNVERIFIED");
      // The trader closed the account: the profit sits on a CLOSED account and nothing is unpaid.
      await database.client.query("UPDATE funded_accounts SET status='CLOSED' WHERE id=$1", [
        fundedAccountId,
      ]);
      expect((await approveWith(privacy)).status).toBe("APPROVED");
    });

    it("D-54: refuses approval and execution while an OPEN risk flag names the trader, with a stable code", async () => {
      const created = await privacy.requestErasure({
        userId: SUBJECT_ID,
        requestedBy: "TRADER",
        context: {},
      });
      const approve = () =>
        privacy.reviewErasure({
          requestId: created.id,
          adminId: APPROVER_ID,
          decision: "APPROVE",
          reason: REVIEW_REASON,
        });
      const flag = await recordRiskFlag(database.client, {
        flagType: "IDENTITY_LINK",
        detector: "IDENTITY_LINKAGE",
        dedupeKey: `d54-api:${randomUUID()}`,
        subjectUserId: CONTROL_ID,
        relatedUserIds: [SUBJECT_ID],
        score: 90,
        holdsPayouts: true,
        evidence: { signalTypes: ["DEVICE"] },
        detectedAt: new Date("2026-09-20T09:00:00.000Z"),
      });
      const [listed] = await privacy.listErasures("REQUESTED");
      expect(listed?.blockers).toMatchObject({ openRiskFlags: 1 });
      await expect(approve()).rejects.toThrow("PRIVACY_ERASURE_RISK_FLAG_OPEN");
      expect((await privacy.traderErasureStatus(SUBJECT_ID))?.status).toBe("REQUESTED");
      const review = (status: "CLEARED" | "CONFIRMED") =>
        query(
          `UPDATE risk_flags SET status=$2,reviewed_by_admin_id=$3,review_reason=$4,reviewed_at=$5,version=version+1
            WHERE id=$1`,
          [flag.id, status, ADMIN_ID, REVIEW_REASON, new Date("2026-09-21T09:00:00.000Z")],
        );
      await review("CONFIRMED");
      expect((await approve()).status).toBe("APPROVED");
      // A new open flag after the approval blocks the execution (and the database refuses it too).
      await recordRiskFlag(database.client, {
        flagType: "CROSS_ACCOUNT_COPY",
        detector: "TRADE_CORRELATION",
        dedupeKey: `d54-api:${randomUUID()}`,
        subjectUserId: SUBJECT_ID,
        score: 80,
        holdsPayouts: false,
        evidence: { rule: "D-39" },
        detectedAt: new Date("2026-09-22T09:00:00.000Z"),
      });
      await expect(
        privacy.executeErasure({ requestId: created.id, adminId: EXECUTOR_ID }),
      ).rejects.toThrow("PRIVACY_ERASURE_RISK_FLAG_OPEN");
      await expect(
        query("SELECT public.erase_data_subject($1,$2,$3)", [SUBJECT_ID, created.id, EXECUTOR_ID]),
      ).rejects.toThrow(/PRIVACY_ERASURE_RISK_FLAG_OPEN/);
      expect(
        (await query("SELECT status FROM users WHERE id=$1", [SUBJECT_ID])).rows[0]?.["status"],
      ).toBe("ACTIVE");
    });

    it("refuses while a payout is open, and tells the admin what blocks it", async () => {
      // One payout is open (REQUESTED). A second request cannot exist: the account is held.
      await addProfit();
      await payouts.request({
        userId: SUBJECT_ID,
        fundedAccountId,
        requestedAmount: "300.00000000",
        destination: {
          asset: "USDT",
          network: "TRC20",
          wallet: "TXprivacyFixtureWalletAddress123456",
          confirmWallet: "TXprivacyFixtureWalletAddress123456",
        },
        idempotencyKey: randomUUID(),
        passwordReentryVerified: true,
        requestedAt: new Date("2026-09-19T09:00:00.000Z"),
      });
      const requestId = await approvedRequest();
      const [listed] = await privacy.listErasures("APPROVED");
      expect(listed).toMatchObject({ id: requestId, blockers: { openPayouts: 1 } });
      await expect(privacy.executeErasure({ requestId, adminId: EXECUTOR_ID })).rejects.toThrow(
        "PRIVACY_ERASURE_PAYOUT_OPEN",
      );
      expect(
        (await query("SELECT status FROM users WHERE id=$1", [SUBJECT_ID])).rows[0]?.["status"],
      ).toBe("ACTIVE");
      expect(
        (await query("SELECT status FROM data_erasure_requests WHERE id=$1", [requestId]))
          .rows[0]?.["status"],
      ).toBe("APPROVED");
    });

    it("anonymises the person and keeps every financial record byte-identical", async () => {
      await paidPayout();
      const requestId = await approvedRequest();
      const before = await financialDigests();
      // Nothing is empty, so a changed digest would mean a changed record.
      for (const [table, value] of Object.entries(before))
        if (
          ["ledger_transactions", "ledger_entries", "payout_requests", "trade_executions"].includes(
            table,
          )
        )
          expect(value.startsWith("0:"), table).toBe(false);

      const executed = await asAdmin(EXECUTOR_ID, "PRIVACY_ERASURE_EXECUTE", requestId, () =>
        privacy.executeErasure({ requestId, adminId: EXECUTOR_ID }),
      );

      expect(executed).toMatchObject({
        status: "COMPLETED",
        userStatus: "ERASED",
        executedByAdminId: EXECUTOR_ID,
        requestNote: null,
      });
      expect(executed.recordsAnonymised).toMatchObject({
        users: 1,
        trader_profiles: 1,
        trader_sessions: 1,
      });
      const completed = await query<{ financial: string; kyc: string; done: string }>(
        `SELECT financial_retention_until::text AS financial,kyc_retention_until::text AS kyc,
                completed_at::date::text AS done
           FROM data_erasure_requests WHERE id=$1`,
        [requestId],
      );
      const { done, financial, kyc } = completed.rows[0]!;
      expect(financial).toBe(`${Number(done.slice(0, 4)) + 7}${done.slice(4)}`);
      expect(kyc).toBe(`${Number(done.slice(0, 4)) + 5}${done.slice(4)}`);

      // The money, trades and payouts did not change by a byte.
      expect(await financialDigests()).toEqual(before);

      // The person is gone, the pseudonymous record stays.
      const user = await query<{ email_original: string; status: string; display_number: string }>(
        "SELECT email_original,status,display_number::text FROM users WHERE id=$1",
        [SUBJECT_ID],
      );
      expect(user.rows[0]).toMatchObject({
        status: "ERASED",
        display_number: "570001",
        email_original: `erased-${SUBJECT_ID.replaceAll("-", "")}@erased.invalid`,
      });
      const profile = await query(
        "SELECT first_name,last_name,country_code FROM trader_profiles WHERE user_id=$1",
        [SUBJECT_ID],
      );
      expect(profile.rows).toEqual([
        { first_name: "[erased]", last_name: "[erased]", country_code: "ZZ" },
      ]);
      for (const [table, column] of [
        ["trader_credentials", "user_id"],
        ["identity_signals", "user_id"],
        ["email_verification_tokens", "user_id"],
      ] as const)
        expect(
          (await query(`SELECT 1 FROM ${table} WHERE ${column}=$1`, [SUBJECT_ID])).rowCount,
          table,
        ).toBe(0);
      // Sessions: revoked, and no address, agent or device remains (lead note).
      const sessions = await query<Record<string, unknown>>(
        `SELECT revoked_at IS NOT NULL AS revoked,device_id,created_ip,last_ip,user_agent,approx_country
           FROM trader_sessions WHERE user_id=$1`,
        [SUBJECT_ID],
      );
      expect(sessions.rows).toEqual([
        {
          revoked: true,
          device_id: null,
          created_ip: null,
          last_ip: null,
          user_agent: null,
          approx_country: null,
        },
      ]);
      const events = await query<Record<string, unknown>>(
        `SELECT DISTINCT ip IS NULL AS no_ip,device_id IS NULL AS no_device,user_agent IS NULL AS no_agent
           FROM security_events WHERE principal_id=$1`,
        [SUBJECT_ID],
      );
      expect(events.rows).toEqual([{ no_ip: true, no_device: true, no_agent: true }]);
      expect(
        (await query("SELECT ip,user_agent FROM policy_acceptances WHERE user_id=$1", [SUBJECT_ID]))
          .rows,
      ).toEqual([{ ip: null, user_agent: null }]);
      expect(
        (await query("SELECT subject FROM support_tickets WHERE user_id=$1", [SUBJECT_ID])).rows,
      ).toEqual([{ subject: "[erased]" }]);
      expect((await query("SELECT DISTINCT body FROM support_messages")).rows).toEqual([
        { body: "[erased]" },
      ]);
      const dumped = await query<{ found: string }>(
        `SELECT 'audit' AS found FROM admin_audit_events WHERE target_id=$1 AND "after"::text ILIKE '%chargeback%'
         UNION ALL SELECT 'review' FROM kyc_reviews WHERE reason ILIKE '%99887766%'`,
        [SUBJECT_ID],
      );
      expect(dumped.rows).toEqual([]);
      // The control person is untouched.
      expect(
        (
          await query(
            "SELECT first_name,status FROM trader_profiles p JOIN users u ON u.id=p.user_id WHERE u.id=$1",
            [CONTROL_ID],
          )
        ).rows,
      ).toEqual([{ first_name: "Corey", status: "ACTIVE" }]);

      // The route-level audit row and the database function's own row both exist.
      const audit = await query<{ action: string; actor_id: string }>(
        `SELECT action,actor_id FROM admin_audit_events
          WHERE (target_id=$1 AND action='PRIVACY_ERASURE_EXECUTE')
             OR (target_id=$2 AND action='DATA_SUBJECT_ERASURE' AND "after"->>'erasureRequestId'=$1)
          ORDER BY action`,
        [requestId, SUBJECT_ID],
      );
      expect(audit.rows).toEqual([
        { action: "DATA_SUBJECT_ERASURE", actor_id: EXECUTOR_ID },
        { action: "PRIVACY_ERASURE_EXECUTE", actor_id: EXECUTOR_ID },
      ]);

      // Immutable evidence is still immutable for everybody else.
      await expect(query("UPDATE security_events SET ip=NULL")).rejects.toThrow(
        /AUDIT_EVIDENCE_IMMUTABLE/,
      );
      await expect(query("DELETE FROM kyc_reviews")).rejects.toThrow(/AUDIT_EVIDENCE_IMMUTABLE/);
      await expect(
        query("UPDATE users SET status='ACTIVE' WHERE id=$1", [SUBJECT_ID]),
      ).rejects.toThrow(/PRIVACY_USER_ERASED/);
      // A second request for an erased account is refused.
      await expect(
        privacy.requestErasure({ userId: SUBJECT_ID, requestedBy: "TRADER", context: {} }),
      ).rejects.toThrow("PRIVACY_ACCOUNT_ALREADY_ERASED");
      await expect(privacy.requestExport(SUBJECT_ID, {})).rejects.toThrow("DATA_EXPORT_NOT_FOUND");
    });

    it("refuses an erased account at sign-in and kills the sessions it had", async () => {
      const clients = {
        database: database.client,
        readinessDatabase: database.client,
        redis: undefined as never,
        connect: () => Promise.resolve(),
        onApplicationShutdown: () => Promise.resolve(),
      } satisfies RuntimeClients;
      const auth = new TraderAuthService(clients, { prepare: () => "unused-fixture" });
      const session = await auth.login({ email: SUBJECT_EMAIL, password: SUBJECT_PASSWORD });
      await expect(auth.authenticate(session.accessToken)).resolves.toMatchObject({
        subjectId: SUBJECT_ID,
      });

      const requestId = await approvedRequest();
      await privacy.executeErasure({ requestId, adminId: EXECUTOR_ID });

      // The old address no longer identifies anyone, and the old session token is dead.
      await expect(
        auth.login({ email: SUBJECT_EMAIL, password: SUBJECT_PASSWORD }),
      ).rejects.toMatchObject({
        code: "INVALID_CREDENTIALS",
      });
      await expect(auth.authenticate(session.accessToken)).rejects.toBeDefined();
      // Even with a password row put back, an ERASED account never signs in (status gate).
      const erasedEmail = `erased-${SUBJECT_ID.replaceAll("-", "")}@erased.invalid`;
      await query(
        `INSERT INTO trader_credentials(user_id,password_hash,password_changed_at,created_at,updated_at)
         VALUES ($1,$2,$3,$3,$3)`,
        [SUBJECT_ID, passwordHash, ACTIVATED_AT],
      );
      await query("UPDATE users SET email_verified_at=$2 WHERE id=$1", [SUBJECT_ID, ACTIVATED_AT]);
      await expect(
        auth.login({ email: erasedEmail, password: SUBJECT_PASSWORD }),
      ).rejects.toMatchObject({
        code: "INVALID_CREDENTIALS",
      });
      expect(
        (
          await query(
            "SELECT 1 FROM security_events WHERE principal_id=$1 AND event_type='TRADER_LOGIN_BLOCKED'",
            [SUBJECT_ID],
          )
        ).rowCount,
      ).toBe(1);
    });

    it("deletes KYC files only after their 5 year retention, and only the erased person's", async () => {
      const requestId = await approvedRequest();
      await privacy.executeErasure({ requestId, adminId: EXECUTOR_ID });
      // The files survive the erasure itself: KYC is kept 5 years after closure (D-11).
      expect((await readdir(kycRoot)).sort()).toEqual([controlDocumentRef, kycDocumentRef].sort());

      clock = new Date(Date.now() + (5 * 365 - 5) * DAY);
      expect(await privacy.processBatch()).toMatchObject({ kycPurged: 0, kycPurgeFailed: 0 });
      expect(await readdir(kycRoot)).toHaveLength(2);

      clock = new Date(Date.now() + (5 * 365 + 5) * DAY);
      expect(await privacy.processBatch()).toMatchObject({ kycPurged: 1, kycPurgeFailed: 0 });
      expect(await readdir(kycRoot)).toEqual([controlDocumentRef]);
      expect(
        (
          await query(
            "SELECT 1 FROM kyc_documents d JOIN kyc_submissions s ON s.id=d.kyc_submission_id JOIN kyc_cases c ON c.id=s.kyc_case_id WHERE c.user_id=$1",
            [SUBJECT_ID],
          )
        ).rowCount,
      ).toBe(0);
      expect(
        (
          await query(
            "SELECT 1 FROM kyc_documents d JOIN kyc_submissions s ON s.id=d.kyc_submission_id JOIN kyc_cases c ON c.id=s.kyc_case_id WHERE c.user_id=$1",
            [CONTROL_ID],
          )
        ).rowCount,
      ).toBe(1);
      // The identity fields are overwritten with a constant; the control person's are intact.
      const submissions = await query<{
        user_id: string;
        first_name_encrypted: string;
        country_code: string;
      }>(
        `SELECT c.user_id,s.first_name_encrypted,s.country_code FROM kyc_submissions s JOIN kyc_cases c ON c.id=s.kyc_case_id`,
      );
      const byUser = new Map(submissions.rows.map((row) => [row.user_id, row]));
      expect(kycCipher.decrypt(byUser.get(SUBJECT_ID)!.first_name_encrypted)).toBe("[erased]");
      expect(byUser.get(SUBJECT_ID)!.country_code).toBe("ZZ");
      expect(kycCipher.decrypt(byUser.get(CONTROL_ID)!.first_name_encrypted)).toBe("Corey-private");
      // The case and the decision stay; the job does not run twice.
      expect(
        (await query("SELECT status FROM kyc_cases WHERE user_id=$1", [SUBJECT_ID])).rows,
      ).toEqual([{ status: "APPROVED" }]);
      expect(
        (
          await query(
            "SELECT kyc_files_deleted_at IS NOT NULL AS done FROM data_erasure_requests WHERE id=$1",
            [requestId],
          )
        ).rows,
      ).toEqual([{ done: true }]);
      expect(await privacy.processBatch()).toMatchObject({ kycPurged: 0 });
    });
  });
});
