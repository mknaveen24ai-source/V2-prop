import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadApiConfig } from "@propfirm/config/server";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { assertNoPayoutRiskHold, type QueryResultRow } from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  plantFundedAccount,
  plantTraderSession,
  plantUsers,
  queryBalanceFixture,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { internalServiceAuthorization } from "@propfirm/shared/auth";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runWithAdminAudit } from "../../platform/audit/index.js";
import { FieldCipher } from "../../platform/security/field-encryption.js";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { authorizeAdminPermission, type AdminAuthService } from "../auth/admin/index.js";
import { DrizzleUniversalFundedService } from "../funded/infrastructure/index.js";
import { activateFundedShellForTest } from "../funded/infrastructure/funded-activation-fixture.js";
import { DrizzleUniversalPayoutService } from "../payouts/infrastructure/drizzle-universal-payout-service.js";
import { mapFundedAccountToLifecycle } from "../payouts/infrastructure/payout-rolling-test-fixtures.js";
import { createPayoutReleaseGate } from "../payouts/infrastructure/payout-release-gate.js";
import { FraudScanService } from "./fraud-scan.service.js";
import { IdentitySignalSync } from "./identity-signal-sync.js";
import { InternalFraudController } from "./internal-fraud.controller.js";
import { PayoutRiskFlagsController, RiskFlagsController } from "./risk-flags.controller.js";
import { RiskFlagsService } from "./risk-flags.service.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../packages/database/src/migrations", import.meta.url),
);

const USER_ID = "56000000-0000-4000-8000-000000000001";
const ADMIN_ID = "56000000-0000-4000-8000-000000000002";
const APPROVER_ID = "56000000-0000-4000-8000-000000000003";
const PAYER_ID = "56000000-0000-4000-8000-000000000004";
/** ADMIN role (not SUPER_ADMIN): permissions come from `admin_permissions` rows only. */
const REVIEWER_ID = "56000000-0000-4000-8000-000000000005";
const READER_ID = "56000000-0000-4000-8000-000000000006";
const NO_PERMISSION_ID = "56000000-0000-4000-8000-000000000007";
const ACTIVATED_AT = new Date("2026-09-01T09:00:00.000Z");
const REQUESTED_AT = new Date("2026-09-12T09:00:00.000Z");
const WALLET = "TCF76vaZ2BcUPMBRdPEkCKo8f5o3LZZT51";

/** The payout services' F-03 gates are not under test here: both pass. */
const compliancePasses = {
  assertPayoutCompliant: () => Promise.resolve(),
  assertRequestCompliant: () => Promise.resolve(),
};

type FlagRow = QueryResultRow & {
  readonly id: string;
  readonly flag_type: string;
  readonly holds_payouts: boolean;
  readonly status: string;
  readonly subject_user_id: string;
  readonly related_user_ids: string[];
  readonly score: number;
  readonly version: string;
  readonly evidence: unknown;
};

describe("F-01 / F-02 API: signal sync, scans, payout hold and Admin review (D-18, D-37, D-38)", () => {
  let database: IsolatedTestDatabase;
  let clients: RuntimeClients;
  let scans: FraudScanService;
  let flagsService: RiskFlagsService;
  let payouts: DrizzleUniversalPayoutService;
  let kycCipher: FieldCipher;
  let payoutCipher: FieldCipher;
  let fundedAccountId: string;

  beforeAll(async () => {
    const protection = loadApiConfig().dataProtection;
    kycCipher = new FieldCipher(protection.kyc.keyring, "base64");
    payoutCipher = new FieldCipher(protection.payoutDestination.keyring, "base64url");
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    clients = { database: database.client } as unknown as RuntimeClients;
    scans = new FraudScanService(clients, new IdentitySignalSync(protection));
    flagsService = new RiskFlagsService(clients);
    payouts = new DrizzleUniversalPayoutService(
      database.client,
      protection.payoutDestination,
      createPayoutReleaseGate(compliancePasses),
      compliancePasses,
    );
  }, 60_000);

  afterAll(async () => {
    await database?.close();
    await database?.destroy();
  });

  /** One trader with a PASSED challenge, an ACTIVE 5K funded account and one REQUESTED payout. */
  async function seed() {
    await resetDatabaseTables(database);
    const db = database.client;
    await db.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,560001,'payout-owner@example.test','payout-owner@example.test','ACTIVE',$2,$2)`,
      [USER_ID, ACTIVATED_AT],
    );
    await db.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES ($1,'fraud-admin@example.test','fraud-admin@example.test','Fraud Admin','SUPER_ADMIN','ACTIVE',$7,$7),
              ($2,'fraud-approver@example.test','fraud-approver@example.test','Fraud Approver','SUPER_ADMIN','ACTIVE',$7,$7),
              ($3,'fraud-payer@example.test','fraud-payer@example.test','Fraud Payer','SUPER_ADMIN','ACTIVE',$7,$7),
              ($4,'fraud-reviewer@example.test','fraud-reviewer@example.test','Fraud Reviewer','ADMIN','ACTIVE',$7,$7),
              ($5,'fraud-reader@example.test','fraud-reader@example.test','Fraud Reader','ADMIN','ACTIVE',$7,$7),
              ($6,'fraud-none@example.test','fraud-none@example.test','Fraud None','ADMIN','ACTIVE',$7,$7)`,
      [ADMIN_ID, APPROVER_ID, PAYER_ID, REVIEWER_ID, READER_ID, NO_PERMISSION_ID, ACTIVATED_AT],
    );
    for (const [admin, permissions] of [
      [REVIEWER_ID, ["RISK_FLAGS_READ", "RISK_FLAGS_REVIEW", "PAYOUTS_READ"]],
      [READER_ID, ["RISK_FLAGS_READ", "PAYOUTS_READ"]],
    ] as const)
      for (const permission of permissions)
        await db.query(
          `INSERT INTO admin_permissions(admin_id,permission_key,granted_at,granted_by_admin_id)
           VALUES ($1,$2,$3,$4)`,
          [admin, permission, ACTIVATED_AT, ADMIN_ID],
        );
    await db.query(
      `INSERT INTO display_id_counters(namespace,next_value,updated_at)
       VALUES ('FUNDED',5601,$1),('PAYOUT',5601,$1)
       ON CONFLICT(namespace) DO UPDATE SET next_value=EXCLUDED.next_value,updated_at=EXCLUDED.updated_at`,
      [ACTIVATED_AT],
    );
    await db.query(
      `INSERT INTO challenge_products(id,product_version,challenge_type,account_size,base_price,currency,status,billing_kind,created_at,updated_at)
       VALUES($1,1,'ONE_STEP',10000,9,'USD','ACTIVE','WEEKLY',$2,$2)`,
      [randomUUID(), ACTIVATED_AT],
    );
    const product = await db.query<{ id: string } & QueryResultRow>(
      "SELECT id FROM challenge_products WHERE account_size=10000 AND billing_kind='WEEKLY' ORDER BY id LIMIT 1",
      [],
    );
    const productId = product.rows[0]!.id;
    const [checkoutId, orderId, challengeId] = [randomUUID(), randomUUID(), randomUUID()];
    await db.query(
      `INSERT INTO challenge_checkouts
         (id,public_checkout_id,user_id,challenge_product_id,product_snapshot,quantity,
          unit_base_amount,unit_discount_amount,unit_final_amount,total_base_amount,
          total_discount_amount,total_final_amount,currency,code_application_type,status,
          idempotency_key,request_fingerprint,created_at,updated_at,completed_at,version)
       VALUES ($1,$2,$3,$4,'{}',1,10,0,10,10,0,10,'USD','NONE','COMPLETED',$5,$6,$7,$7,$7,0)`,
      [checkoutId, randomUUID(), USER_ID, productId, randomUUID(), randomUUID(), ACTIVATED_AT],
    );
    await db.query(
      `INSERT INTO challenge_orders
         (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,
          base_amount,discount_amount,final_amount,currency,code_application_type,status,
          created_at,updated_at,completed_at,version)
       VALUES ($1,$2,$3,$4,$5,'{}',10,0,10,'USD','NONE','COMPLETED',$6,$6,$6,0)`,
      [orderId, randomUUID(), checkoutId, USER_ID, productId, ACTIVATED_AT],
    );
    await db.query(
      `INSERT INTO challenges
         (id,user_id,challenge_order_id,challenge_type,challenge_model_id,model_rule_version_id,
          original_account_size,product_version,current_phase_number,status,created_at,completed_at,version)
       VALUES ($1,$2,$3,'ONE_STEP',NULL,NULL,5000,1,1,'PASSED',$4,$4,1)`,
      [challengeId, USER_ID, orderId, ACTIVATED_AT],
    );
    await db.query(
      `INSERT INTO kyc_cases
         (id,user_id,trigger_type,source_challenge_id,status,created_at,submitted_at,reviewed_at,version)
       VALUES ($1,$2,'CHALLENGE',$3,'APPROVED',$4,$4,$4,3)`,
      [randomUUID(), USER_ID, challengeId, ACTIVATED_AT],
    );
    const funded = await new DrizzleUniversalFundedService(db).ensureForApprovedChallenge(
      challengeId,
      ACTIVATED_AT,
    );
    fundedAccountId = funded.fundedAccountId;
    // Phase 10: the service creates the shell only; the fixture plants the ACTIVE Funded account.
    const { tradingAccountId } = await activateFundedShellForTest(
      db,
      fundedAccountId,
      ACTIVATED_AT,
    );
    // Phase 10: payout authority needs a lifecycle-mapped, paid account.
    await mapFundedAccountToLifecycle(database, {
      userId: USER_ID,
      adminId: ADMIN_ID,
      checkoutId,
      fundedAccountId,
      tradingAccountId,
      size: "10000",
    });
    await queryBalanceFixture(
      database,
      tradingAccountId,
      `UPDATE trading_accounts SET balance='5300.00000000',equity_snapshot='5300.00000000',
              realized_pnl_snapshot='300.00000000' WHERE id=$1`,
      [tradingAccountId],
    );
  }
  beforeEach(() => seed(), 30_000);

  const requestPayout = () =>
    payouts.request({
      userId: USER_ID,
      fundedAccountId,
      requestedAmount: "300.00000000",
      destination: {
        asset: "USDT",
        network: "TRON_TRC20",
        wallet: WALLET,
        confirmWallet: WALLET,
      },
      idempotencyKey: `fraud-${randomUUID()}`,
      passwordReentryVerified: true,
      requestedAt: REQUESTED_AT,
    });

  /** A second trader's payout request that pays out to `wallet` (stored the way the service stores it). */
  async function plantWalletPayout(userId: string, wallet: string, ciphertext?: string) {
    const funded = await plantFundedAccount(
      database.client,
      { userId, size: "5000.00000000" },
      ACTIVATED_AT,
    );
    await database.client.query(
      `INSERT INTO payout_requests
         (id,public_payout_id,idempotency_key,user_id,payout_type,funded_account_id,
          scaling_cycle_id,requested_gross_amount,eligible_gross_amount_snapshot,
          eligibility_snapshot,reserved_gross_amount,approved_gross_amount,trader_net_amount,
          firm_share,forfeited_amount,amount_currency,split_trader_pct,split_firm_pct,asset,
          network,wallet_address_encrypted,wallet_normalized_hash,status,requested_at,version)
       VALUES ($1,$2,$3,$4,'FUNDED_UNIVERSAL',$5,NULL,100,100,'{}'::jsonb,100,NULL,80,20,0,'USD',
               80,20,'USDT','TRON_TRC20',$6,$7,'REQUESTED',$8,0)`,
      [
        randomUUID(),
        `PAYOUT-${randomUUID().slice(0, 8)}`,
        randomUUID(),
        userId,
        funded,
        ciphertext ?? payoutCipher.encrypt(wallet),
        createHash("sha256").update(`${userId}|${wallet}`).digest("hex"),
        REQUESTED_AT,
      ],
    );
  }

  /** A KYC submission the way the KYC service stores it: every personal field encrypted. */
  async function plantKyc(
    userId: string,
    person: { first: string; last: string; dob: string; phone: string },
  ) {
    const caseId = randomUUID();
    await database.client.query(
      `INSERT INTO kyc_cases(id,user_id,trigger_type,source_challenge_id,status,created_at,submitted_at,version)
       VALUES ($1,$2,'COMPETITION',NULL,'SUBMITTED',$3,$3,0)`,
      [caseId, userId, ACTIVATED_AT],
    );
    await database.client.query(
      `INSERT INTO kyc_submissions
         (id,kyc_case_id,submission_number,first_name_encrypted,last_name_encrypted,
          date_of_birth_encrypted,residential_address_encrypted,country_code,phone_encrypted,submitted_at)
       VALUES ($1,$2,1,$3,$4,$5,$6,'LK',$7,$8)`,
      [
        randomUUID(),
        caseId,
        kycCipher.encrypt(person.first),
        kycCipher.encrypt(person.last),
        kycCipher.encrypt(person.dob),
        kycCipher.encrypt("1 Test Street"),
        kycCipher.encrypt(person.phone),
        ACTIVATED_AT,
      ],
    );
  }

  const newUsers = async (count: number) => {
    const ids = Array.from({ length: count }, () => randomUUID());
    await plantUsers(
      database.client,
      ids.map((id) => ({ id })),
      ACTIVATED_AT,
    );
    return ids;
  };

  async function riskFlags(filter?: { type?: string; userId?: string }) {
    const result = await database.client.query<FlagRow>(
      `SELECT id,flag_type,holds_payouts,status,subject_user_id,related_user_ids,score,
              version::text AS version,evidence
         FROM risk_flags
        WHERE ($1::text IS NULL OR flag_type=$1)
          AND ($2::uuid IS NULL OR subject_user_id=$2 OR related_user_ids @> ARRAY[$2]::uuid[])
        ORDER BY detected_at,id`,
      [filter?.type ?? null, filter?.userId ?? null],
    );
    return result.rows;
  }
  const members = (flag: FlagRow) => [flag.subject_user_id, ...flag.related_user_ids].sort();

  const reviewContext = (actorId: string) => ({
    actorId,
    actorRole: "ADMIN" as const,
    sessionId: randomUUID(),
    requestId: `req-${randomUUID()}`,
    correlationId: null,
  });

  /** The service call inside the per-request audit context the global interceptor creates. */
  const audited = <Result>(actorId: string, flagId: string, run: () => Promise<Result>) =>
    runWithAdminAudit(
      {
        handler: "RiskFlagsController.review",
        surface: "ADMIN",
        action: "RISK_FLAG_REVIEW",
        targetType: "RISK_FLAG",
        routeTargetId: flagId,
        ip: "203.0.113.30",
        userAgent: "fraud-review-test",
        requestId: `req-${randomUUID()}`,
        actor: { id: actorId, role: "ADMIN" },
        recorded: 0,
      },
      run,
    );

  describe("signal sync and identity linkage (D-37)", () => {
    it("decrypts KYC, phone and payout-wallet evidence and links each planted cluster; the clean control set raises nothing", async () => {
      // Planted clusters, one per signal type.
      const [k1, k2, p1, p2, w1, w2, e1, e2, d1, d2] = await newUsers(10);
      await plantKyc(k1!, {
        first: "Ana",
        last: "Lee",
        dob: "1990-02-28",
        phone: "+94 71 000 0001",
      });
      await plantKyc(k2!, {
        first: "ÁNA",
        last: "lee",
        dob: "1990-02-28",
        phone: "+94 71 000 0002",
      });
      await plantKyc(p1!, {
        first: "Ravi",
        last: "Perera",
        dob: "1985-05-05",
        phone: "+94 77 123 4567",
      });
      await plantKyc(p2!, {
        first: "Nimal",
        last: "Silva",
        dob: "1979-09-09",
        phone: "+94771234567",
      });
      await plantWalletPayout(w1!, "0xAbCdEf0123456789aBcDeF0123456789AbCdEf01");
      await plantWalletPayout(w2!, "0xabcdef0123456789abcdef0123456789abcdef01");
      await database.client.query(
        "UPDATE users SET email_normalized=$2,email_original=$2 WHERE id=$1",
        [e1, "j.doe+one@gmail.com"],
      );
      await database.client.query(
        "UPDATE users SET email_normalized=$2,email_original=$2 WHERE id=$1",
        [e2, "jdoe@gmail.com"],
      );
      for (const user of [d1!, d2!])
        await plantTraderSession(database.client, {
          userId: user,
          deviceId: "device-shared-0001",
          ip: "203.0.114.9",
          at: ACTIVATED_AT,
        });

      // Clean control set: look-alikes that must NOT link.
      const control = await newUsers(8);
      const [c1, c2, c3, c4, c5, c6, c7, c8] = control;
      await plantKyc(c1!, {
        first: "Omar",
        last: "Haddad",
        dob: "1991-01-01",
        phone: "+94 70 111 0001",
      });
      await plantKyc(c2!, {
        first: "Omar",
        last: "Fernando",
        dob: "1992-02-02",
        phone: "+94 70 111 0002",
      });
      await plantKyc(c5!, {
        first: "Sara",
        last: "Khan",
        dob: "1993-03-03",
        phone: "+94 70 111 0005",
      });
      await plantKyc(c6!, {
        first: "Sara",
        last: "Khan",
        dob: "1993-03-04",
        phone: "+94 70 111 0006",
      });
      await plantKyc(c7!, {
        first: "Lena",
        last: "Moore",
        dob: "1994-04-04",
        phone: "+94 70 111 0007",
      });
      await plantKyc(c8!, {
        first: "Mark",
        last: "Moore",
        dob: "1994-04-04",
        phone: "+94 70 111 0008",
      });
      // Same IP only (a household / cafe), and same device only: each too weak alone.
      await plantTraderSession(database.client, {
        userId: c1!,
        deviceId: "dev-c1",
        ip: "198.51.101.5",
        at: ACTIVATED_AT,
      });
      await plantTraderSession(database.client, {
        userId: c2!,
        deviceId: "dev-c2",
        ip: "198.51.101.5",
        at: ACTIVATED_AT,
      });
      await plantTraderSession(database.client, {
        userId: c3!,
        deviceId: "dev-shared-cafe",
        ip: "198.51.102.1",
        at: ACTIVATED_AT,
      });
      await plantTraderSession(database.client, {
        userId: c4!,
        deviceId: "dev-shared-cafe",
        ip: "198.51.103.1",
        at: ACTIVATED_AT,
      });
      await plantWalletPayout(c3!, "TControlWalletAAAAAAAAAAAAAAAAAAAAAA1");
      await plantWalletPayout(c4!, "TControlWalletBBBBBBBBBBBBBBBBBBBBBB2");

      const outcome = await scans.runIdentityScan(new Date("2026-10-20T12:00:00.000Z"));
      expect(outcome.skipped).toBe(false);
      if (outcome.skipped) return;
      expect(outcome.sync).toMatchObject({ decryptFailures: 0 });
      expect(outcome.linkage).toMatchObject({
        linkedClusters: 5,
        identityLinkFlags: 5,
        capitalFlags: 0,
      });

      const found = await riskFlags();
      expect(found.map((flag) => flag.flag_type)).toEqual(Array(5).fill("IDENTITY_LINK"));
      expect(found.every((flag) => flag.holds_payouts === false && flag.status === "OPEN")).toBe(
        true,
      );
      expect(found.map(members).sort()).toEqual(
        [
          [k1!, k2!].sort(),
          [p1!, p2!].sort(),
          [w1!, w2!].sort(),
          [e1!, e2!].sort(),
          [d1!, d2!].sort(),
        ].sort(),
      );
      // No control user appears in any flag.
      for (const user of control) expect(await riskFlags({ userId: user })).toHaveLength(0);

      // Idempotent: a second scan finds the same clusters and records nothing new.
      const again = await scans.runIdentityScan(new Date("2026-10-20T12:05:00.000Z"));
      expect(again).toMatchObject({ skipped: false, linkage: { identityLinkFlags: 0 } });
      expect(await riskFlags()).toHaveLength(5);

      // Evidence holds ids, signal types and truncated hashes only: never raw personal data.
      const evidenceText = JSON.stringify(found.map((flag) => flag.evidence)).toLowerCase();
      for (const secret of [
        "ana",
        "lee",
        "perera",
        "1990-02-28",
        "771234567",
        "abcdef0123456789",
        "gmail",
        "jdoe",
        "device-shared",
        "203.0.114",
        "fraud.test",
      ])
        expect(evidenceText).not.toContain(secret);
    });

    it("signals in the identity table are blind-indexed: no stored value is a recoverable plaintext", async () => {
      const [a] = await newUsers(1);
      await plantKyc(a!, {
        first: "Ana",
        last: "Lee",
        dob: "1990-02-28",
        phone: "+94 71 000 0001",
      });
      await plantWalletPayout(a!, WALLET);
      await scans.runIdentityScan();
      const stored = await database.client.query<{ signal_type: string; signal_hash: string }>(
        "SELECT signal_type,signal_hash FROM identity_signals WHERE user_id=$1 ORDER BY signal_type",
        [a],
      );
      expect(stored.rows.map((row) => row.signal_type)).toEqual([
        "EMAIL",
        "KYC_IDENTITY",
        "PAYOUT_WALLET",
        "PHONE",
      ]);
      for (const row of stored.rows) expect(row.signal_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(stored.rows)).not.toContain(WALLET.toLowerCase());
    });

    it("a value that cannot be decrypted is counted and the batch continues; a single-user scan fails closed", async () => {
      const [good, bad, other] = await newUsers(3);
      await plantWalletPayout(good!, "0x1111111111111111111111111111111111111111");
      await plantWalletPayout(other!, "0x1111111111111111111111111111111111111111");
      await plantWalletPayout(bad!, "ignored", "v1:k1:AAAA.BBBB.CCCC");
      const outcome = await scans.runIdentityScan();
      expect(outcome).toMatchObject({
        skipped: false,
        sync: { decryptFailures: 1, payoutWallet: 2 },
      });
      expect(await riskFlags({ type: "IDENTITY_LINK" })).toHaveLength(1);

      await expect(scans.scanUser(bad!)).rejects.toMatchObject({
        code: "RISK_FLAG_SCAN_UNAVAILABLE",
      });
      await expect(scans.scanUser(good!)).resolves.toBeDefined();
    });
  });

  describe("linked funded capital over the cap holds payouts until an Admin clears it (D-18, D-38)", () => {
    /**
     * USER_ID will share the payout wallet with a second trader. Each is under the cap alone
     * (505,000 and 1,905,000: every planted payout also carries a 5,000 funded account) and
     * 2,410,000 together. The periodic scan has already observed the second trader's signals (the
     * Worker runs it every few minutes); the payout owner's own signals are read by the
     * pre-approval scan.
     */
    async function plantLinkedCapital() {
      const [second] = await newUsers(1);
      await plantWalletPayout(second!, WALLET);
      await plantFundedAccount(
        database.client,
        { userId: second!, size: "1900000.00000000" },
        ACTIVATED_AT,
      );
      await plantFundedAccount(
        database.client,
        { userId: USER_ID, size: "500000.00000000" },
        ACTIVATED_AT,
      );
      await scans.runIdentityScan(REQUESTED_AT);
      return second!;
    }
    async function startReview(payoutId: string, version: string) {
      return payouts.transition({
        payoutId,
        expectedVersion: BigInt(version),
        adminId: ADMIN_ID,
        action: "START_REVIEW",
        reason: "Evidence review started",
        at: REQUESTED_AT,
      });
    }
    const approve = (payoutId: string, version: string) =>
      payouts.transition({
        payoutId,
        expectedVersion: BigInt(version),
        adminId: APPROVER_ID,
        action: "APPROVE",
        reason: "Evidence verified",
        at: REQUESTED_AT,
      });

    it("pre-approval scan flags the cluster; APPROVE is refused; CLEAR (audited) releases it; the re-scan does not re-hold", async () => {
      const second = await plantLinkedCapital();
      const payout = await requestPayout();
      const reviewing = await startReview(payout.id, payout.version);

      // The scan the payout controller runs before every Admin payout step.
      await scans.scanForPayout(payout.id, REQUESTED_AT);
      const capital = (await riskFlags({ type: "LINKED_CAPITAL_LIMIT" }))[0]!;
      expect(capital).toMatchObject({ holds_payouts: true, status: "OPEN", score: 100 });
      expect(members(capital)).toEqual([USER_ID, second].sort());
      expect(await riskFlags({ type: "IDENTITY_LINK" })).toHaveLength(1);
      await expect(approve(payout.id, reviewing.version)).rejects.toMatchObject({
        code: "PAYOUT_RISK_FLAG_HOLD",
      });
      // The hold is on both linked traders, not only the one asking for money.
      await expect(assertNoPayoutRiskHold(database.client, second)).rejects.toMatchObject({
        code: "PAYOUT_RISK_FLAG_HOLD",
      });

      const cleared = await audited(REVIEWER_ID, capital.id, () =>
        flagsService.review(
          capital.id,
          {
            decision: "CLEAR",
            reason: "Same household, KYC verified separately for each member",
            expectedVersion: capital.version,
          },
          reviewContext(REVIEWER_ID),
          REQUESTED_AT,
        ),
      );
      expect(cleared).toMatchObject({ status: "CLEARED", holdReleased: true });

      // Exactly one admin audit row, carrying the reviewer, target and the reason.
      const audit = await database.client.query<{
        actor_id: string;
        action: string;
        target_type: string;
        target_id: string;
        after: { reason?: string; status?: string };
        before: { status?: string };
      }>(
        `SELECT actor_id,action,target_type,target_id,after,before
           FROM admin_audit_events WHERE target_id=$1`,
        [capital.id],
      );
      expect(audit.rows).toHaveLength(1);
      expect(audit.rows[0]).toMatchObject({
        actor_id: REVIEWER_ID,
        action: "RISK_FLAG_REVIEW",
        target_type: "RISK_FLAG",
        before: { status: "OPEN" },
        after: {
          status: "CLEARED",
          reason: "Same household, KYC verified separately for each member",
        },
      });
      const stored = (await riskFlags({ type: "LINKED_CAPITAL_LIMIT" }))[0]!;
      expect(stored.status).toBe("CLEARED");
      const reviewer = await database.client.query<{ reviewed_by_admin_id: string }>(
        "SELECT reviewed_by_admin_id FROM risk_flags WHERE id=$1",
        [capital.id],
      );
      expect(reviewer.rows[0]!.reviewed_by_admin_id).toBe(REVIEWER_ID);

      // Re-detection of the same finding must not reopen a reviewed flag (dedupe key).
      await scans.scanForPayout(payout.id, REQUESTED_AT);
      expect(await riskFlags({ type: "LINKED_CAPITAL_LIMIT" })).toHaveLength(1);
      const approved = await approve(payout.id, reviewing.version);
      expect(approved.status).toBe("APPROVED");
      await expect(assertNoPayoutRiskHold(database.client, second)).resolves.toBeUndefined();
    });

    it("CONFIRM records the violation and keeps the hold", async () => {
      await plantLinkedCapital();
      const payout = await requestPayout();
      const reviewing = await startReview(payout.id, payout.version);
      await scans.scanForPayout(payout.id, REQUESTED_AT);
      const capital = (await riskFlags({ type: "LINKED_CAPITAL_LIMIT" }))[0]!;
      const confirmed = await audited(REVIEWER_ID, capital.id, () =>
        flagsService.review(
          capital.id,
          {
            decision: "CONFIRM",
            reason: "Both accounts operated by one person; limit exceeded",
            expectedVersion: capital.version,
          },
          reviewContext(REVIEWER_ID),
          REQUESTED_AT,
        ),
      );
      expect(confirmed).toMatchObject({ status: "CONFIRMED", holdReleased: false });
      await scans.scanForPayout(payout.id, REQUESTED_AT);
      await expect(approve(payout.id, reviewing.version)).rejects.toMatchObject({
        code: "PAYOUT_RISK_FLAG_HOLD",
      });
    });

    it("one trader over the cap on their own is held too (a cluster of one)", async () => {
      await plantFundedAccount(
        database.client,
        { userId: USER_ID, size: "2500000.00000000" },
        ACTIVATED_AT,
      );
      const payout = await requestPayout();
      await scans.scanForPayout(payout.id, REQUESTED_AT);
      const flags = await riskFlags({ type: "LINKED_CAPITAL_LIMIT" });
      expect(flags).toHaveLength(1);
      expect(flags[0]).toMatchObject({ holds_payouts: true, score: 90, related_user_ids: [] });
      expect(await riskFlags({ type: "IDENTITY_LINK" })).toHaveLength(0);
    });

    it("capital exactly at the cap does not hold, one cent-unit over does; a failed account does not count", async () => {
      const [other] = await newUsers(1);
      await plantWalletPayout(other!, WALLET);
      // 5,000 (USER_ID) + 5,000 (the other trader's payout account) + 1,990,000 = exactly 2,000,000.
      await plantFundedAccount(
        database.client,
        { userId: other!, size: "1990000.00000000" },
        ACTIVATED_AT,
      );
      await plantFundedAccount(
        database.client,
        { userId: other!, size: "9000000.00000000", status: "FAILED" },
        ACTIVATED_AT,
      );
      await scans.runIdentityScan(REQUESTED_AT);
      const payout = await requestPayout();
      await scans.scanForPayout(payout.id, REQUESTED_AT);
      expect(await riskFlags({ type: "LINKED_CAPITAL_LIMIT" })).toHaveLength(0);
      expect(await riskFlags({ type: "IDENTITY_LINK" })).toHaveLength(1);

      await plantFundedAccount(
        database.client,
        { userId: other!, size: "0.00000001" },
        ACTIVATED_AT,
      );
      await scans.scanForPayout(payout.id, REQUESTED_AT);
      const flags = await riskFlags({ type: "LINKED_CAPITAL_LIMIT" });
      expect(flags).toHaveLength(1);
      expect(flags[0]).toMatchObject({ holds_payouts: true, score: 100 });
    });

    it("fails closed: an unreadable linkage signal stops the step instead of approving unscanned", async () => {
      const payout = await requestPayout();
      await database.client.query(
        "UPDATE payout_requests SET wallet_address_encrypted='v1:k1:AAAA.BBBB.CCCC' WHERE id=$1",
        [payout.id],
      );
      await expect(scans.scanForPayout(payout.id, REQUESTED_AT)).rejects.toMatchObject({
        code: "RISK_FLAG_SCAN_UNAVAILABLE",
      });
      // An unknown payout falls through to the payout service's own PAYOUT_NOT_FOUND.
      await expect(scans.scanForPayout(randomUUID())).resolves.toBeUndefined();
    });
  });

  describe("Admin review boundary (RISK_FLAGS_READ / RISK_FLAGS_REVIEW)", () => {
    const config = loadApiConfig();
    const csrf = "c".repeat(32);

    /** The real permission check against `admin_permissions`; only authentication is stubbed. */
    function controllers(adminId: string) {
      const auth = {
        authenticate: () =>
          Promise.resolve({
            subjectId: adminId,
            sessionId: randomUUID(),
            surface: "ADMIN",
            role: "ADMIN",
            tokenVersion: 1n,
          }),
        authorize: (
          principal: Parameters<typeof authorizeAdminPermission>[1],
          permission: Parameters<typeof authorizeAdminPermission>[2],
        ) => authorizeAdminPermission(database.client, principal, permission),
      } as unknown as AdminAuthService;
      return {
        flags: new RiskFlagsController(flagsService, auth),
        payoutFlags: new PayoutRiskFlagsController(flagsService, auth),
      };
    }
    const request = {
      headers: {
        cookie: `pf_admin_access=token; ${config.cookies.csrfCookieName}=${csrf}`,
        origin: config.corsAllowedOrigins[0],
        "x-csrf-token": csrf,
      },
      requestId: "req-boundary",
    };

    async function openHoldingFlag() {
      await plantFundedAccount(
        database.client,
        { userId: USER_ID, size: "2500000.00000000" },
        ACTIVATED_AT,
      );
      const payout = await requestPayout();
      await scans.scanForPayout(payout.id, REQUESTED_AT);
      return { payout, flag: (await riskFlags({ type: "LINKED_CAPITAL_LIMIT" }))[0]! };
    }
    const body = (flag: FlagRow) => ({
      decision: "CLEAR" as const,
      reason: "Verified as one household with the account holder",
      expectedVersion: flag.version,
    });

    it("an admin without RISK_FLAGS_REVIEW is refused (403 ADMIN_PERMISSION_DENIED) and the flag is untouched", async () => {
      const { flag } = await openHoldingFlag();
      for (const admin of [NO_PERMISSION_ID, READER_ID]) {
        await expect(
          audited(admin, flag.id, () =>
            controllers(admin).flags.review(flag.id, body(flag), request),
          ),
        ).rejects.toMatchObject({ code: "ADMIN_PERMISSION_DENIED" });
      }
      const after = (await riskFlags({ type: "LINKED_CAPITAL_LIMIT" }))[0]!;
      expect(after).toMatchObject({ status: "OPEN", version: flag.version });
      const audit = await database.client.query(
        "SELECT 1 FROM admin_audit_events WHERE target_id=$1",
        [flag.id],
      );
      expect(audit.rowCount).toBe(0);
    });

    it("reads need RISK_FLAGS_READ; the payout screen needs PAYOUTS_READ", async () => {
      const { payout, flag } = await openHoldingFlag();
      await expect(
        controllers(NO_PERMISSION_ID).flags.list({ status: "OPEN", limit: 25 }, request),
      ).rejects.toMatchObject({
        code: "ADMIN_PERMISSION_DENIED",
      });
      await expect(
        controllers(NO_PERMISSION_ID).flags.detail(flag.id, request),
      ).rejects.toMatchObject({
        code: "ADMIN_PERMISSION_DENIED",
      });
      await expect(
        controllers(NO_PERMISSION_ID).payoutFlags.forPayout(payout.id, request),
      ).rejects.toMatchObject({
        code: "ADMIN_PERMISSION_DENIED",
      });
      const listed = await controllers(READER_ID).flags.list(
        { status: "OPEN", limit: 25 },
        request,
      );
      expect((listed.data as { items: { id: string }[] }).items.map((item) => item.id)).toContain(
        flag.id,
      );
    });

    it("a reviewer with the permission and CSRF reviews once; the review is final and version-checked", async () => {
      const { flag } = await openHoldingFlag();
      const reviewer = controllers(REVIEWER_ID);
      const csrfLess = { headers: { cookie: "pf_admin_access=token" }, requestId: "req-no-csrf" };
      await expect(reviewer.flags.review(flag.id, body(flag), csrfLess)).rejects.toBeDefined();
      expect((await riskFlags({ type: "LINKED_CAPITAL_LIMIT" }))[0]!.status).toBe("OPEN");

      await expect(
        audited(REVIEWER_ID, flag.id, () =>
          reviewer.flags.review(flag.id, { ...body(flag), expectedVersion: "99" }, request),
        ),
      ).rejects.toMatchObject({ code: "RISK_FLAG_STALE_VERSION" });
      const done = await audited(REVIEWER_ID, flag.id, () =>
        reviewer.flags.review(flag.id, body(flag), request),
      );
      expect(done.data).toMatchObject({ status: "CLEARED", holdReleased: true });
      await expect(
        audited(REVIEWER_ID, flag.id, () => reviewer.flags.review(flag.id, body(flag), request)),
      ).rejects.toMatchObject({ code: "RISK_FLAG_ALREADY_REVIEWED" });
      await expect(
        audited(REVIEWER_ID, flag.id, () =>
          reviewer.flags.review(randomUUID(), body(flag), request),
        ),
      ).rejects.toMatchObject({ code: "RISK_FLAG_NOT_FOUND" });
      // A reviewed flag stays final even for a direct write (evidence and status are trigger-guarded).
      await expect(
        database.client.query("UPDATE risk_flags SET status='OPEN' WHERE id=$1", [flag.id]),
      ).rejects.toThrow();
    });

    it("lists newest first with keyset paging and filters; the payout screen shows the holding flags with evidence", async () => {
      const { payout, flag } = await openHoldingFlag();
      const viewer = controllers(READER_ID);
      const first = (await viewer.flags.list({ status: "OPEN", limit: 1 }, request)).data as {
        items: { id: string }[];
        nextCursor: string | null;
      };
      expect(first.items).toHaveLength(1);
      expect(first.nextCursor).toBeNull();

      // Plant a second, older flag for paging and filter checks.
      await database.client.query(
        `INSERT INTO risk_flags(id,flag_type,detector,dedupe_key,subject_user_id,related_user_ids,
           trading_account_ids,score,holds_payouts,evidence,evidence_sha256,status,detected_at,version)
         VALUES ($1,'IDENTITY_LINK','IDENTITY_LINKAGE','page-test',$2,'{}','{}',70,false,
           '{"rule":"x"}'::jsonb,encode(sha256(convert_to('{"rule": "x"}','UTF8')),'hex'),'OPEN',$3,0)`,
        [randomUUID(), USER_ID, new Date(REQUESTED_AT.getTime() - 86_400_000)],
      );
      const page1 = (await viewer.flags.list({ status: "OPEN", limit: 1 }, request)).data as {
        items: { id: string; flagType: string }[];
        nextCursor: string | null;
      };
      expect(page1.items[0]!.id).toBe(flag.id);
      expect(page1.nextCursor).not.toBeNull();
      const page2 = (
        await viewer.flags.list({ status: "OPEN", limit: 1, cursor: page1.nextCursor! }, request)
      ).data as { items: { flagType: string }[]; nextCursor: string | null };
      expect(page2.items.map((item) => item.flagType)).toEqual(["IDENTITY_LINK"]);
      expect(page2.nextCursor).toBeNull();
      await expect(
        viewer.flags.list({ status: "OPEN", limit: 1, cursor: "not-a-cursor" }, request),
      ).rejects.toMatchObject({ code: "RISK_FLAG_CURSOR_INVALID" });
      const holding = (
        await viewer.flags.list({ status: "OPEN", limit: 25, holdsPayouts: true }, request)
      ).data as { items: { id: string }[] };
      expect(holding.items.map((item) => item.id)).toEqual([flag.id]);

      const screen = (await controllers(READER_ID).payoutFlags.forPayout(payout.id, request))
        .data as {
        userId: string;
        holdsPayout: boolean;
        flags: {
          id: string;
          flagType: string;
          currentlyHoldingPayouts: boolean;
          evidence: unknown;
        }[];
      };
      expect(screen).toMatchObject({ userId: USER_ID, holdsPayout: true });
      const shown = screen.flags.find((item) => item.id === flag.id)!;
      expect(shown).toMatchObject({
        flagType: "LINKED_CAPITAL_LIMIT",
        currentlyHoldingPayouts: true,
      });
      expect(shown.evidence).toMatchObject({ capUsd: "2000000", rule: "D-18/D-38" });
      const detail = (await viewer.flags.detail(flag.id, request)).data as { id: string };
      expect(detail.id).toBe(flag.id);
      await expect(viewer.flags.detail(randomUUID(), request)).rejects.toMatchObject({
        code: "RISK_FLAG_NOT_FOUND",
      });
    });
  });

  describe("internal identity-scan route", () => {
    const secret = loadApiConfig().internal.authSecret;
    const controller = () => new InternalFraudController(scans);

    it("requires the shared service secret and refuses browser requests", async () => {
      await expect(controller().identityScan(undefined, undefined)).rejects.toMatchObject({
        code: "INTERNAL_AUTHENTICATION_FAILED",
      });
      await expect(
        controller().identityScan("Bearer not-the-secret", undefined),
      ).rejects.toMatchObject({ code: "INTERNAL_AUTHENTICATION_FAILED" });
      await expect(
        controller().identityScan(internalServiceAuthorization(secret), "http://evil.example"),
      ).rejects.toMatchObject({ code: "INTERNAL_AUTHENTICATION_FAILED" });
    });

    it("runs the scan for the Worker", async () => {
      const [a, b] = await newUsers(2);
      await plantWalletPayout(a!, "0x2222222222222222222222222222222222222222");
      await plantWalletPayout(b!, "0x2222222222222222222222222222222222222222");
      const result = await controller().identityScan(
        internalServiceAuthorization(secret),
        undefined,
      );
      expect(result.data).toMatchObject({ skipped: false, linkage: { identityLinkFlags: 1 } });
    });
  });
});
