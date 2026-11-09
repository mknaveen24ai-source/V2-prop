import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  setAuthorityStateForTest,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMappedEvaluation } from "../../challenges/infrastructure/evaluation-lifecycle-fixtures.js";
import { DrizzleUniversalFundedService } from "../../funded/infrastructure/index.js";
import { DrizzleKycService } from "./drizzle-kyc-service.js";
import { seedKycEvidence } from "./kyc-evidence-fixture.js";

/**
 * PV-ROLLING-MODEL-002 Phase 9 review finding H2, regression test. After the rolling cutover is
 * LIVE, approving KYC for a PASSED legacy challenge that never joined a lifecycle (and pressing
 * Admin activate on the resulting shell) must never create an ACTIVE Funded account: no trading
 * account, no instance, no legacy 30 day deadline, no subscription carry and no lifecycle. The only
 * activation is `activateFundedForPaidSubscription` for a lifecycle-mapped journey (Phase 10 U3).
 */
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const ADMIN_ID = "84000000-0000-4000-8000-000000000001";
const AT = new Date("2026-11-10T12:00:00.000Z");

describe("KYC approval of an unmapped legacy challenge after LIVE", () => {
  let database: IsolatedTestDatabase;
  let storageRoot: string;
  let challengeId: string;
  let userId: string;
  let caseId: string;

  beforeAll(async () => {
    storageRoot = await mkdtemp(path.join(tmpdir(), "prop-venturas-kyc-h2-"));
    process.env["KYC_PRIVATE_STORAGE_ROOT"] = storageRoot;
    process.env["KYC_DATA_ENCRYPTION_KEY_BASE64"] = Buffer.from(
      Array.from({ length: 32 }, (_, index) => index + 1),
    ).toString("base64");
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    await database.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES ($1,'h2-admin@example.test','h2-admin@example.test','H2 Admin','SUPER_ADMIN','ACTIVE',$2,$2)`,
      [ADMIN_ID, AT],
    );
    await database.client.query(
      `INSERT INTO display_id_counters(namespace,next_value,updated_at)
         VALUES ('FUNDED',8401,$1) ON CONFLICT(namespace) DO NOTHING`,
      [AT],
    );
    // A legacy (unmapped) evaluation that has passed: real challenge and trading account, no
    // lifecycle, no subscription.
    const legacy = await createMappedEvaluation(database, {
      label: "h2-unmapped",
      type: "ONE_STEP",
      at: AT,
      mapped: false,
    });
    challengeId = legacy.challengeId;
    userId = legacy.userId;
    await database.client.query(
      `UPDATE challenges SET status='PASSED',completed_at=$2 WHERE id=$1`,
      [challengeId, AT],
    );
    caseId = randomUUID();
    await database.client.query(
      `INSERT INTO kyc_cases
         (id,user_id,trigger_type,source_challenge_id,status,created_at,submitted_at,version)
       VALUES ($1,$2,'CHALLENGE',$3,'UNDER_REVIEW',$4,$4,2)`,
      [caseId, userId, challengeId, AT],
    );
    await seedKycEvidence(database.client, { kycCaseId: caseId, submittedAt: AT });
    await setAuthorityStateForTest(database, "LIVE");
  }, 120_000);

  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
    if (storageRoot !== undefined) await rm(storageRoot, { recursive: true, force: true });
  }, 30_000);

  const fundedFootprint = async () =>
    (
      await database.client.query<{
        funded_trading_accounts: number;
        instances: number;
        lifecycles: number;
        subscriptions_linked: number;
        deadlines: number;
        active_funded: number;
      }>(
        `SELECT
           (SELECT count(*)::int FROM trading_accounts WHERE purpose='FUNDED') AS funded_trading_accounts,
           (SELECT count(*)::int FROM funded_account_instances) AS instances,
           (SELECT count(*)::int FROM account_lifecycles WHERE scope='FUNDED') AS lifecycles,
           (SELECT count(*)::int FROM weekly_subscriptions WHERE funded_account_id IS NOT NULL) AS subscriptions_linked,
           (SELECT count(*)::int FROM funded_accounts WHERE inactivity_deadline_at IS NOT NULL) AS deadlines,
           (SELECT count(*)::int FROM funded_accounts WHERE status='ACTIVE') AS active_funded`,
        [],
      )
    ).rows[0];

  it("approval creates the shell only and never an ACTIVE unmapped Funded account", async () => {
    const mapped = await database.client.query(
      `SELECT 1 FROM account_lifecycle_accounts m
         JOIN challenge_phase_attempts a ON a.trading_account_id=m.trading_account_id
         JOIN challenge_phases p ON p.id=a.challenge_phase_id WHERE p.challenge_id=$1`,
      [challengeId],
    );
    expect(mapped.rowCount).toBe(0); // the precondition: an unmapped legacy journey

    const decision = await new DrizzleKycService(database.client).decide({
      caseId,
      expectedVersion: "2",
      adminId: ADMIN_ID,
      action: "APPROVE",
      internalReason: "Identity evidence verified",
      customerSafeReason: null,
      requiredCorrections: [],
      decidedAt: AT,
      screening: {
        outcome: "NO_MATCH",
        listsChecked: ["SANCTIONS_OFAC", "SANCTIONS_UN", "PEP"],
        reasonCodes: ["NO_HIT"],
      },
    });
    expect(decision).toMatchObject({ status: "APPROVED" });
    const funded = (decision as { funded?: Record<string, unknown> | null }).funded;
    expect(funded).toMatchObject({
      sourceChallengeId: challengeId,
      tradingAccountId: null,
      activatedAt: null,
      inactivityDeadlineAt: null,
    });
    expect(["PENDING_ACTIVATION", "FUNDED_ACTIVATION_PENDING"]).toContain(funded?.["status"]);
    expect(await fundedFootprint()).toEqual({
      funded_trading_accounts: 0,
      instances: 0,
      lifecycles: 0,
      subscriptions_linked: 0,
      deadlines: 0,
      active_funded: 0,
    });
  });

  it("repeating the approval hook is idempotent and still never activates", async () => {
    const service = new DrizzleUniversalFundedService(database.client);
    const first = await service.ensureForApprovedChallenge(challengeId, AT);
    const second = await service.ensureForApprovedChallenge(challengeId, AT);
    expect(second.fundedAccountId).toBe(first.fundedAccountId);
    expect(second.tradingAccountId).toBeNull();
    expect((await fundedFootprint())?.active_funded).toBe(0);
    expect(
      (await database.client.query("SELECT count(*)::int AS n FROM funded_accounts", [])).rows[0],
    ).toEqual({ n: 1 });
  });

  it("Admin activate refuses the shell in both pending states and writes nothing", async () => {
    const service = new DrizzleUniversalFundedService(database.client);
    const shell = (
      await database.client.query<{ id: string }>("SELECT id FROM funded_accounts", [])
    ).rows[0]?.id;
    if (shell === undefined) throw new Error("H2 fixture shell missing");
    for (const status of ["PENDING_ACTIVATION", "FUNDED_ACTIVATION_PENDING"]) {
      await database.client.query("UPDATE funded_accounts SET status=$2 WHERE id=$1", [
        shell,
        status,
      ]);
      await expect(
        service.activatePending(shell, AT, { adminId: ADMIN_ID, reason: "Admin pressed activate" }),
      ).rejects.toMatchObject({ code: "FUNDED_ACTIVATION_NOT_ALLOWED" });
      const state = await database.client.query<{ status: string }>(
        "SELECT status FROM funded_accounts WHERE id=$1",
        [shell],
      );
      expect(state.rows[0]?.status).toBe(status);
      expect(await fundedFootprint()).toMatchObject({
        funded_trading_accounts: 0,
        instances: 0,
        lifecycles: 0,
        deadlines: 0,
        active_funded: 0,
      });
    }
    // The legacy source stays a PASSED, unmapped challenge.
    const challenge = await database.client.query<{ status: string }>(
      "SELECT status FROM challenges WHERE id=$1",
      [challengeId],
    );
    expect(challenge.rows[0]?.status).toBe("PASSED");
  });
});
