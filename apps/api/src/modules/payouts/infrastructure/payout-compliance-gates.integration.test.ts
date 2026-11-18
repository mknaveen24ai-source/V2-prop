import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadApiConfig } from "@propfirm/config/server";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  queryBalanceFixture,
  resetDatabaseTables,
  seedVerifiedCalendarFixture,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DrizzleUniversalFundedService } from "../../funded/infrastructure/index.js";
import { activateFundedShellForTest } from "../../funded/infrastructure/funded-activation-fixture.js";
import { mapFundedAccountToLifecycle } from "./payout-rolling-test-fixtures.js";
import type { GeoIpResolver } from "../../compliance/domain/index.js";
import { seedKycEvidence } from "../../compliance/infrastructure/kyc-evidence-fixture.js";
import { createPayoutComplianceCheck } from "../../compliance/infrastructure/payout-compliance-check.js";
import { DrizzleUniversalPayoutService } from "./drizzle-universal-payout-service.js";
import { createPayoutReleaseGate } from "./payout-release-gate.js";

const USER_ID = "56000000-0000-4000-8000-000000000001";
const ADMIN_ID = "56000000-0000-4000-8000-000000000002";
const APPROVER_ID = "56000000-0000-4000-8000-000000000003";
const PAYER_ID = "56000000-0000-4000-8000-000000000004";
const ACTIVATED_AT = new Date("2026-09-01T09:00:00.000Z");
const REQUESTED_AT = new Date("2026-09-12T09:00:00.000Z");
const txRef = (seed: string) => createHash("sha256").update(seed).digest("hex");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

type Adapter = "manual" | "stub";

/** F-03 (D-08, D-41, D-42, D-43): the payout request and release gates against a real database. */
describe("F-03 payout compliance gates", () => {
  let database: IsolatedTestDatabase;
  let fundedAccountId: string;
  let kycCaseId: string;
  let kycSubmissionId: string;
  const config = loadApiConfig();

  beforeAll(async () => {
    process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"] = Buffer.from(
      Array.from({ length: 32 }, (_, index) => index + 101),
    ).toString("base64");
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
  }, 30_000);

  afterAll(async () => {
    delete process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"];
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  });

  beforeEach(async () => {
    await resetDatabaseTables(database);
    await database.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,560001,'gates@example.test','gates@example.test','ACTIVE',$2,$2)`,
      [USER_ID, ACTIVATED_AT],
    );
    await database.client.query(
      `INSERT INTO trader_profiles
         (user_id,first_name,last_name,country_code,marketing_consent,terms_accepted_at,
          privacy_accepted_at,risk_disclosure_accepted_at,created_at,updated_at)
       VALUES ($1,'Gate','Trader','CH',false,$2,$2,$2,$2,$2)`,
      [USER_ID, ACTIVATED_AT],
    );
    await database.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES ($1,'gates-admin@example.test','gates-admin@example.test','Gates Admin',
               'SUPER_ADMIN','ACTIVE',$4,$4),
              ($2,'gates-approver@example.test','gates-approver@example.test','Gates Approver',
               'SUPER_ADMIN','ACTIVE',$4,$4),
              ($3,'gates-payer@example.test','gates-payer@example.test','Gates Payer',
               'SUPER_ADMIN','ACTIVE',$4,$4)`,
      [ADMIN_ID, APPROVER_ID, PAYER_ID, ACTIVATED_AT],
    );
    await database.client.query(
      `INSERT INTO display_id_counters(namespace,next_value,updated_at)
       VALUES ('FUNDED',5601,$1),('PAYOUT',5601,$1)
       ON CONFLICT(namespace) DO UPDATE SET next_value=EXCLUDED.next_value,updated_at=EXCLUDED.updated_at`,
      [ACTIVATED_AT],
    );
    await database.client.query(
      `INSERT INTO challenge_products(id,product_version,challenge_type,account_size,base_price,currency,status,billing_kind,created_at,updated_at)
       VALUES($1,1,'ONE_STEP',10000,9,'USD','ACTIVE','WEEKLY',$2,$2)`,
      [randomUUID(), ACTIVATED_AT],
    );
    const product = await database.client.query<{ id: string }>(
      "SELECT id FROM challenge_products WHERE account_size=10000 AND billing_kind='WEEKLY' ORDER BY id LIMIT 1",
      [],
    );
    const productId = product.rows[0]?.id;
    if (productId === undefined) throw new Error("Current weekly 10K fixture missing");
    const checkoutId = randomUUID();
    const orderId = randomUUID();
    const challengeId = randomUUID();
    await database.client.query(
      `INSERT INTO challenge_checkouts
         (id,public_checkout_id,user_id,challenge_product_id,product_snapshot,quantity,
          unit_base_amount,unit_discount_amount,unit_final_amount,total_base_amount,
          total_discount_amount,total_final_amount,currency,code_application_type,status,
          idempotency_key,request_fingerprint,created_at,updated_at,completed_at,version)
       VALUES ($1,$2,$3,$4,'{}',1,10,0,10,10,0,10,'USD','NONE','COMPLETED',$5,$6,$7,$7,$7,0)`,
      [checkoutId, randomUUID(), USER_ID, productId, randomUUID(), randomUUID(), ACTIVATED_AT],
    );
    await database.client.query(
      `INSERT INTO challenge_orders
         (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,
          base_amount,discount_amount,final_amount,currency,code_application_type,status,
          created_at,updated_at,completed_at,version)
       VALUES ($1,$2,$3,$4,$5,'{}',10,0,10,'USD','NONE','COMPLETED',$6,$6,$6,0)`,
      [orderId, randomUUID(), checkoutId, USER_ID, productId, ACTIVATED_AT],
    );
    await database.client.query(
      `INSERT INTO challenges
         (id,user_id,challenge_order_id,challenge_type,challenge_model_id,model_rule_version_id,
          original_account_size,product_version,current_phase_number,status,created_at,completed_at,version)
       VALUES ($1,$2,$3,'ONE_STEP',NULL,NULL,10000,1,1,'PASSED',$4,$4,1)`,
      [challengeId, USER_ID, orderId, ACTIVATED_AT],
    );
    kycCaseId = randomUUID();
    await database.client.query(
      `INSERT INTO kyc_cases
         (id,user_id,trigger_type,source_challenge_id,status,created_at,submitted_at,reviewed_at,version)
       VALUES ($1,$2,'CHALLENGE',$3,'APPROVED',$4,$4,$4,3)`,
      [kycCaseId, USER_ID, challengeId, ACTIVATED_AT],
    );
    kycSubmissionId = await seedKycEvidence(database.client, {
      kycCaseId,
      submittedAt: ACTIVATED_AT,
    });
    const shell = await new DrizzleUniversalFundedService(
      database.client,
    ).ensureForApprovedChallenge(challengeId, ACTIVATED_AT);
    fundedAccountId = shell.fundedAccountId;
    const { tradingAccountId } = await activateFundedShellForTest(
      database.client,
      fundedAccountId,
      ACTIVATED_AT,
    );
    await seedVerifiedCalendarFixture(database);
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
      `UPDATE trading_accounts SET balance='10300.00000000',equity_snapshot='10300.00000000',
              realized_pnl_snapshot='300.00000000' WHERE id=$1`,
      [tradingAccountId],
    );
  }, 30_000);

  /** A payout service wired with the F-03 gates under the given deployment settings. */
  function payoutsWith(
    options: {
      readonly geoIp?: GeoIpResolver;
      readonly requestNow?: Date;
      readonly releaseNow?: Date;
      readonly adapter?: Adapter;
      readonly appEnv?: typeof config.appEnv;
    } = {},
  ) {
    const deployment = {
      ...config,
      appEnv: options.appEnv ?? config.appEnv,
      compliance: { sanctionsScreening: { adapter: options.adapter ?? "stub" } },
    };
    const requestCompliance = createPayoutComplianceCheck(config, {
      ...(options.geoIp === undefined ? {} : { geoIp: options.geoIp }),
      ...(options.requestNow === undefined ? {} : { now: () => options.requestNow as Date }),
    });
    const releaseCompliance = createPayoutComplianceCheck(deployment, {
      ...(options.releaseNow === undefined ? {} : { now: () => options.releaseNow as Date }),
    });
    return new DrizzleUniversalPayoutService(
      database.client,
      undefined,
      createPayoutReleaseGate(releaseCompliance),
      requestCompliance,
    );
  }

  function request(service: DrizzleUniversalPayoutService, key: string, clientIp?: string) {
    return service.request({
      userId: USER_ID,
      fundedAccountId,
      requestedAmount: "300.00000000",
      destination: {
        asset: "USDT",
        network: "TRON_TRC20",
        wallet: "TFDNKt8GxaKf2g7N1U4wnU9aVTwU5Siq7K",
        confirmWallet: "TFDNKt8GxaKf2g7N1U4wnU9aVTwU5Siq7K",
      },
      idempotencyKey: key,
      passwordReentryVerified: true,
      requestedAt: REQUESTED_AT,
      clientIp,
    });
  }

  type Payout = Awaited<ReturnType<typeof request>>;
  type Action = "START_REVIEW" | "APPROVE" | "MARK_PROCESSING" | "REJECT" | "CANCEL";

  function step(service: DrizzleUniversalPayoutService, payout: Payout, action: Action) {
    const adminId =
      action === "APPROVE" ? APPROVER_ID : action === "MARK_PROCESSING" ? PAYER_ID : ADMIN_ID;
    return service.transition({
      payoutId: payout.id,
      expectedVersion: BigInt(payout.version),
      adminId,
      action,
      reason: "Compliance gate test",
      at: REQUESTED_AT,
    });
  }

  async function payoutCount(): Promise<number> {
    const result = await database.client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM payout_requests",
      [],
    );
    return result.rows[0]?.n ?? 0;
  }

  /** The covering case's evidence is the newest submission, as a re-submission would be. */
  const resubmit = (input: { countryCode?: string; dateOfBirth?: string }) =>
    seedKycEvidence(database.client, {
      kycCaseId,
      submissionNumber: 2,
      submittedAt: new Date(ACTIVATED_AT.getTime() + 60_000),
      ...input,
    });

  const setProfileCountry = (countryCode: string) =>
    database.client.query("UPDATE trader_profiles SET country_code=$1 WHERE user_id=$2", [
      countryCode,
      USER_ID,
    ]);

  const attest = (
    outcome: string,
    listsChecked: readonly string[],
    at: Date,
    options: {
      readonly reasonCodes?: readonly string[];
      readonly id?: string;
      readonly caseId?: string;
      readonly submissionId?: string;
    } = {},
  ) =>
    database.client.query(
      `INSERT INTO kyc_screening_attestations
         (id,kyc_case_id,kyc_submission_id,admin_id,outcome,lists_checked,reason_codes,attested_at)
       VALUES (COALESCE($7::uuid,gen_random_uuid()),$1,$2,$3,$4,$5::text[],$6::text[],$8)`,
      [
        options.caseId ?? kycCaseId,
        options.submissionId ?? kycSubmissionId,
        ADMIN_ID,
        outcome,
        listsChecked,
        options.reasonCodes ?? [],
        options.id ?? null,
        at,
      ],
    );
  const FALSE_POSITIVE = { reasonCodes: ["FALSE_POSITIVE_CLEARED"] } as const;

  describe("payout request", () => {
    it("accepts an allowed country and an adult, and the stub passes in test", async () => {
      const payout = await request(payoutsWith(), "gate-ok");
      expect(payout.status).toBe("REQUESTED");
    });

    it.each(["US", "CU", "IR", "KP", "SY", "MM", "RU", "BY"])(
      "refuses a KYC country of %s without creating a payout",
      async (countryCode) => {
        await resubmit({ countryCode });
        await expect(request(payoutsWith(), `gate-kyc-${countryCode}`)).rejects.toMatchObject({
          code: "JURISDICTION_RESTRICTED",
        });
        expect(await payoutCount()).toBe(0);
      },
    );

    it("refuses a restricted profile country even when the KYC country is allowed", async () => {
      await setProfileCountry("US");
      await expect(request(payoutsWith(), "gate-profile")).rejects.toMatchObject({
        code: "JURISDICTION_RESTRICTED",
      });
      expect(await payoutCount()).toBe(0);
    });

    it("keeps UA allowed (flagged for region review at KYC, not blocked)", async () => {
      await resubmit({ countryCode: "UA" });
      await setProfileCountry("UA");
      expect((await request(payoutsWith(), "gate-ua")).status).toBe("REQUESTED");
    });

    describe("IP country (D-43: the source is off until a resolver is wired)", () => {
      const geoIp: GeoIpResolver = {
        countryOf: (ip) => Promise.resolve(ip === "203.0.113.9" ? "KP" : "CH"),
      };

      it("refuses a request whose IP resolves to a restricted country", async () => {
        await expect(
          request(payoutsWith({ geoIp }), "gate-ip-blocked", "203.0.113.9"),
        ).rejects.toMatchObject({ code: "JURISDICTION_RESTRICTED" });
        expect(await payoutCount()).toBe(0);
      });

      it("allows a request whose IP resolves to an allowed country", async () => {
        const payout = await request(payoutsWith({ geoIp }), "gate-ip-ok", "198.51.100.7");
        expect(payout.status).toBe("REQUESTED");
      });

      it("cannot block when no resolver is wired (the default)", async () => {
        const payout = await request(payoutsWith(), "gate-ip-off", "203.0.113.9");
        expect(payout.status).toBe("REQUESTED");
      });
    });

    it("refuses an applicant one day short of 18 and allows exactly 18", async () => {
      const today = new Date("2026-09-12T23:59:59.000Z");
      await resubmit({ dateOfBirth: "2008-09-13" });
      await expect(
        request(payoutsWith({ requestNow: today }), "gate-age-17"),
      ).rejects.toMatchObject({ code: "KYC_UNDER_MINIMUM_AGE" });
      expect(await payoutCount()).toBe(0);
      await database.client.query("DELETE FROM kyc_submissions WHERE submission_number=2", []);
      await resubmit({ dateOfBirth: "2008-09-12" });
      expect((await request(payoutsWith({ requestNow: today }), "gate-age-18")).status).toBe(
        "REQUESTED",
      );
    });

    it("fails closed when an approved case has no identity submission", async () => {
      await database.client.query("DELETE FROM kyc_submissions WHERE kyc_case_id=$1", [kycCaseId]);
      await expect(request(payoutsWith(), "gate-no-evidence")).rejects.toMatchObject({
        code: "COMPLIANCE_KYC_EVIDENCE_MISSING",
      });
      expect(await payoutCount()).toBe(0);
    });
  });

  describe("payout release (approve, processing, paid)", () => {
    it("re-checks the country at approval after a profile or KYC change, but never blocks a rejection", async () => {
      const service = payoutsWith();
      const requested = await request(service, "release-country");
      const reviewing = await step(service, requested, "START_REVIEW");
      await setProfileCountry("IR");
      await expect(step(service, reviewing, "APPROVE")).rejects.toMatchObject({
        code: "JURISDICTION_RESTRICTED",
      });
      await setProfileCountry("CH");
      await resubmit({ countryCode: "SY" });
      await expect(step(service, reviewing, "APPROVE")).rejects.toMatchObject({
        code: "JURISDICTION_RESTRICTED",
      });
      // Review decisions that stop money leaving stay available.
      await expect(step(service, reviewing, "REJECT")).resolves.toMatchObject({
        status: "REJECTED",
      });
    });

    it("re-checks the country at processing and at payment", async () => {
      const service = payoutsWith();
      const approved = await step(
        service,
        await step(service, await request(service, "release-stages"), "START_REVIEW"),
        "APPROVE",
      );
      await setProfileCountry("RU");
      await expect(step(service, approved, "MARK_PROCESSING")).rejects.toMatchObject({
        code: "JURISDICTION_RESTRICTED",
      });
      await setProfileCountry("CH");
      const processing = await step(service, approved, "MARK_PROCESSING");
      await resubmit({ countryCode: "BY" });
      await expect(
        service.markPaid({
          payoutId: processing.id,
          expectedVersion: BigInt(processing.version),
          adminId: PAYER_ID,
          provider: "MANUAL_FIRM_WALLET",
          providerReference: txRef(`gates-${processing.id}`),
          providerIdempotencyKey: `gates-key-${processing.id}`,
          assetQuantity: processing.traderNetAmount ?? "",
          at: REQUESTED_AT,
        }),
      ).rejects.toMatchObject({ code: "JURISDICTION_RESTRICTED" });
    });

    it("re-checks the age from the decrypted date of birth at approval", async () => {
      const birthday = new Date("2026-09-12T00:00:00.000Z");
      await resubmit({ dateOfBirth: "2008-09-12" });
      const requested = await request(payoutsWith({ requestNow: birthday }), "release-age");
      const reviewing = await step(payoutsWith(), requested, "START_REVIEW");
      const eve = new Date("2026-09-11T23:59:59.000Z");
      await expect(
        step(payoutsWith({ releaseNow: eve }), reviewing, "APPROVE"),
      ).rejects.toMatchObject({ code: "KYC_UNDER_MINIMUM_AGE" });
      await expect(
        step(payoutsWith({ releaseNow: birthday }), reviewing, "APPROVE"),
      ).resolves.toMatchObject({ status: "APPROVED" });
    });

    it("requires a recorded no-match attestation in manual mode, and a later match blocks again", async () => {
      const service = payoutsWith({ adapter: "manual" });
      const reviewing = await step(
        service,
        await request(service, "release-manual"),
        "START_REVIEW",
      );
      await expect(step(service, reviewing, "APPROVE")).rejects.toMatchObject({
        code: "SANCTIONS_SCREENING_REQUIRED",
      });
      // PEP alone is not enough to attest NO_MATCH: the database requires a sanctions list too.
      await expect(
        attest("NO_MATCH", ["PEP"], new Date("2026-09-02T09:00:00.000Z")),
      ).rejects.toThrow();
      await attest("NO_MATCH", ["SANCTIONS_OFAC", "PEP"], new Date("2026-09-02T09:00:00.000Z"));
      const approved = await step(service, reviewing, "APPROVE");
      expect(approved.status).toBe("APPROVED");
      await attest(
        "POSSIBLE_MATCH",
        ["SANCTIONS_OFAC", "PEP"],
        new Date("2026-09-03T09:00:00.000Z"),
      );
      await expect(step(service, approved, "MARK_PROCESSING")).rejects.toMatchObject({
        code: "SANCTIONS_MATCH_RECORDED",
      });
      // F-04 (D-90): a later plain NO_MATCH does not clear a recorded match.
      await attest("NO_MATCH", ["SANCTIONS_UN", "PEP"], new Date("2026-09-04T09:00:00.000Z"));
      await expect(step(service, approved, "MARK_PROCESSING")).rejects.toMatchObject({
        code: "SANCTIONS_MATCH_RECORDED",
      });
      // Clearing is a new, later attestation with FALSE_POSITIVE_CLEARED (the table is append-only).
      await attest(
        "NO_MATCH",
        ["SANCTIONS_UN", "PEP"],
        new Date("2026-09-04T09:00:01.000Z"),
        FALSE_POSITIVE,
      );
      await expect(step(service, approved, "MARK_PROCESSING")).resolves.toMatchObject({
        status: "PROCESSING",
      });
    });

    /** Request, review, approve and mark processing with a clear screening recorded at 09-02. */
    async function processingPayout(service: DrizzleUniversalPayoutService, key: string) {
      await attest("NO_MATCH", ["SANCTIONS_OFAC", "PEP"], new Date("2026-09-02T09:00:00.000Z"));
      return step(
        service,
        await step(
          service,
          await step(service, await request(service, key), "START_REVIEW"),
          "APPROVE",
        ),
        "MARK_PROCESSING",
      );
    }

    function markPaid(service: DrizzleUniversalPayoutService, processing: Payout) {
      return service.markPaid({
        payoutId: processing.id,
        expectedVersion: BigInt(processing.version),
        adminId: PAYER_ID,
        provider: "MANUAL_FIRM_WALLET",
        providerReference: txRef(`f04-${processing.id}`),
        providerIdempotencyKey: `f04-key-${processing.id}`,
        assetQuantity: processing.traderNetAmount ?? "",
        at: REQUESTED_AT,
      });
    }

    it("F-04: a match recorded after a clearance needs a new clearance; a plain no-match does not do it", async () => {
      const service = payoutsWith({ adapter: "manual" });
      const processing = await processingPayout(service, "f04-reflag");
      await attest("POSSIBLE_MATCH", ["PEP"], new Date("2026-09-03T09:00:00.000Z"));
      await attest(
        "NO_MATCH",
        ["SANCTIONS_OFAC", "PEP"],
        new Date("2026-09-04T09:00:00.000Z"),
        FALSE_POSITIVE,
      );
      await attest("PEP_MATCH", ["PEP"], new Date("2026-09-05T09:00:00.000Z"));
      await attest("NO_MATCH", ["SANCTIONS_OFAC", "PEP"], new Date("2026-09-06T09:00:00.000Z"));
      await expect(markPaid(service, processing)).rejects.toMatchObject({
        code: "SANCTIONS_MATCH_RECORDED",
      });
    });

    it("F-04: a clearance with the same timestamp as the match does not clear it", async () => {
      const service = payoutsWith({ adapter: "manual" });
      const processing = await processingPayout(service, "f04-tie");
      const tie = new Date("2026-09-03T09:00:00.000Z");
      // The ids make the clearance sort last under the old "newest row wins" ordering.
      await attest("SANCTIONS_MATCH", ["SANCTIONS_OFAC"], tie, {
        id: "00000000-0000-4000-8000-000000000001",
      });
      await attest("NO_MATCH", ["SANCTIONS_OFAC", "PEP"], tie, {
        ...FALSE_POSITIVE,
        id: "ffffffff-ffff-4fff-bfff-ffffffffffff",
      });
      await expect(markPaid(service, processing)).rejects.toMatchObject({
        code: "SANCTIONS_MATCH_RECORDED",
      });
    });

    it("F-04 (D-90 per person): a match on another KYC case of the same user blocks the payout until cleared", async () => {
      const service = payoutsWith({ adapter: "manual" });
      const otherCaseId = randomUUID();
      await database.client.query(
        `INSERT INTO kyc_cases
           (id,user_id,trigger_type,source_challenge_id,status,created_at,submitted_at,reviewed_at,version)
         VALUES ($1,$2,'COMPETITION',NULL,'REJECTED',$3,$3,$3,3)`,
        [otherCaseId, USER_ID, ACTIVATED_AT],
      );
      const otherSubmissionId = await seedKycEvidence(database.client, {
        kycCaseId: otherCaseId,
        submittedAt: ACTIVATED_AT,
      });
      await attest("SANCTIONS_MATCH", ["SANCTIONS_OFAC"], new Date("2026-09-01T10:00:00.000Z"), {
        caseId: otherCaseId,
        submissionId: otherSubmissionId,
      });
      // The payout's own case has a later plain NO_MATCH.
      await attest("NO_MATCH", ["SANCTIONS_OFAC", "PEP"], new Date("2026-09-02T09:00:00.000Z"));
      const reviewing = await step(service, await request(service, "f04-person"), "START_REVIEW");
      await expect(step(service, reviewing, "APPROVE")).rejects.toMatchObject({
        code: "SANCTIONS_MATCH_RECORDED",
      });
      await attest(
        "NO_MATCH",
        ["SANCTIONS_OFAC", "PEP"],
        new Date("2026-09-03T09:00:00.000Z"),
        FALSE_POSITIVE,
      );
      await expect(step(service, reviewing, "APPROVE")).resolves.toMatchObject({
        status: "APPROVED",
      });
    });

    it("F-04 (D-90): a match recorded with CONFIRMED_HIT can never be cleared", async () => {
      const service = payoutsWith({ adapter: "manual" });
      const processing = await processingPayout(service, "f04-confirmed");
      await attest("PEP_MATCH", ["PEP"], new Date("2026-09-03T09:00:00.000Z"), {
        reasonCodes: ["CONFIRMED_HIT"],
      });
      await attest(
        "NO_MATCH",
        ["SANCTIONS_OFAC", "PEP"],
        new Date("2026-09-04T09:00:00.000Z"),
        FALSE_POSITIVE,
      );
      await expect(markPaid(service, processing)).rejects.toMatchObject({
        code: "SANCTIONS_MATCH_RECORDED",
      });
    });

    it("blocks payment (not only approval) when the latest attestation is a match", async () => {
      const service = payoutsWith({ adapter: "manual" });
      await attest("NO_MATCH", ["SANCTIONS_OFAC", "PEP"], new Date("2026-09-02T09:00:00.000Z"));
      const processing = await step(
        service,
        await step(
          service,
          await step(service, await request(service, "release-paid"), "START_REVIEW"),
          "APPROVE",
        ),
        "MARK_PROCESSING",
      );
      await attest("PEP_MATCH", ["PEP"], new Date("2026-09-05T09:00:00.000Z"));
      await expect(
        service.markPaid({
          payoutId: processing.id,
          expectedVersion: BigInt(processing.version),
          adminId: PAYER_ID,
          provider: "MANUAL_FIRM_WALLET",
          providerReference: txRef(`match-${processing.id}`),
          providerIdempotencyKey: `match-key-${processing.id}`,
          assetQuantity: processing.traderNetAmount ?? "",
          at: REQUESTED_AT,
        }),
      ).rejects.toMatchObject({ code: "SANCTIONS_MATCH_RECORDED" });
    });

    it("fails closed outside local/test when only the stub is configured, with a clear admin message", async () => {
      const reviewing = await step(
        payoutsWith(),
        await request(payoutsWith(), "release-stub"),
        "START_REVIEW",
      );
      const production = payoutsWith({ adapter: "stub", appEnv: "production" });
      await expect(step(production, reviewing, "APPROVE")).rejects.toMatchObject({
        code: "SANCTIONS_SCREENING_NOT_CONFIGURED",
        message: expect.stringContaining("payout approval is blocked") as string,
      });
      // The same payout passes where the stub is allowed (local and test).
      await expect(step(payoutsWith(), reviewing, "APPROVE")).resolves.toMatchObject({
        status: "APPROVED",
      });
    });
  });
});
