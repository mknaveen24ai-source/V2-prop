import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
} from "@propfirm/database/test-utils";
import type { IsolatedTestDatabase } from "@propfirm/database/test-utils";
import type { Clock } from "@propfirm/shared/time";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ActivateFundedAccountUseCase,
  CreateFundedAccountUseCase,
  SelectFundedModeUseCase,
  SubmitScalingReviewUseCase,
  type FundedIdGenerator,
} from "../application/index.js";
import type { ScalingReviewResult } from "../application/ports.js";
import { fundedStaticFloor, scalingSize, scalingTarget } from "../domain/index.js";
import { DrizzleFundedPersistence } from "./drizzle-funded-persistence.js";

const USER_ID = "60000000-0000-4000-8000-000000000001";
const OTHER_USER_ID = "60000000-0000-4000-8000-000000000002";
const ADMIN_ID = "60000000-0000-4000-8000-000000000003";
const NOW = new Date("2026-08-31T10:00:00.000Z");
const ACCOUNT_SIZE = "100000.00000000";
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

interface CountRow extends Record<string, unknown> {
  readonly count: number;
}

interface TextRow extends Record<string, unknown> {
  readonly value: string;
}

interface FundedEvidenceRow extends Record<string, unknown> {
  readonly activated_at: Date | null;
  readonly balance: string;
  readonly current_floor: string;
  readonly current_funded_size: string;
  readonly drawdown_type: string;
  readonly equity_snapshot: string;
  readonly floating_pnl_snapshot: string;
  readonly highest_balance: string | null;
  readonly instance_number: number;
  readonly instance_status: string;
  readonly mode: string;
  readonly public_account_id: string;
  readonly purpose: string;
  readonly realized_pnl_snapshot: string;
  readonly reference_balance: string;
  readonly rule_percent: string;
  readonly rule_snapshot: Record<string, unknown>;
  readonly starting_balance: string;
  readonly status: string;
  readonly trading_public_account_id: string;
  readonly trading_status: string;
  readonly used_margin_snapshot: string;
  readonly user_id: string;
}

interface ScalingEvidenceRow extends Record<string, unknown> {
  readonly baseline: string;
  readonly current_baseline: string;
  readonly current_scale_level: number;
  readonly cycle_number: number;
  readonly generation_number: number;
  readonly paid_qualifying_payout_count: number;
  readonly scale_level: number;
  readonly status: string;
  readonly target_equity: string;
  readonly target_profit_amount: string;
  readonly target_profit_pct: string;
}

class FixedClock implements Clock {
  now(): Date {
    return new Date(NOW);
  }
}

class RandomIds implements FundedIdGenerator {
  generate(): string {
    return randomUUID();
  }
}

class QueuedIds implements FundedIdGenerator {
  constructor(private readonly queued: string[]) {}

  generate(): string {
    return this.queued.shift() ?? randomUUID();
  }
}

describe("Drizzle Funded persistence against PostgreSQL", () => {
  let testDatabase: IsolatedTestDatabase;
  let persistence: DrizzleFundedPersistence;
  let seededProductId: string;
  const clock = new FixedClock();

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
    persistence = new DrizzleFundedPersistence(testDatabase.client);
  }, 30_000);

  beforeEach(async () => {
    seededProductId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO users
         (id, display_number, email_normalized, email_original, status, created_at, updated_at)
       VALUES ($1, 160001, 'day18-user@example.test', 'Day18-User@example.test', 'ACTIVE', $3, $3),
              ($2, 160002, 'day18-other@example.test', 'Day18-Other@example.test', 'ACTIVE', $3, $3)`,
      [USER_ID, OTHER_USER_ID, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO admin_identities
         (id, email_normalized, email_original, display_name, role, status, created_at, updated_at)
       VALUES ($1, 'day18-admin@example.test', 'Day18-Admin@example.test', 'Day 18 Admin',
               'SUPER_ADMIN', 'ACTIVE', $2, $2)`,
      [ADMIN_ID, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO display_id_counters (namespace, next_value, updated_at)
       VALUES ('FUNDED', 1, $1)
       ON CONFLICT (namespace) DO UPDATE
       SET next_value = EXCLUDED.next_value, updated_at = EXCLUDED.updated_at`,
      [NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_products
         (id, product_version, challenge_type, account_size, base_price, currency, status,
          created_at, updated_at)
       VALUES ($1, 1, 'ONE_STEP', $2, '100.00000000', 'USD', 'ACTIVE', $3, $3)`,
      [seededProductId, ACCOUNT_SIZE, NOW],
    );
  });

  afterEach(async () => {
    // Every committed production provisioning/replacement uses the same anchor policy.
    const incomplete = await testDatabase.client.query(
      `SELECT account.id FROM trading_accounts account
        WHERE NOT public.trading_balance_history_complete(account.id)
           OR NOT EXISTS (SELECT 1 FROM balance_mutations anchor
                           WHERE anchor.trading_account_id=account.id
                             AND anchor.source_type='INITIAL_ACCOUNT'
                             AND anchor.balance_version=0 AND anchor.before_balance=0
                             AND anchor.source_event_id=account.id)`,
      [],
    );
    expect(incomplete.rows).toEqual([]);
    await resetDatabaseTables(testDatabase);
  });

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  });

  async function count(table: string, where = "TRUE", parameters: readonly unknown[] = []) {
    const result = await testDatabase.client.query<CountRow>(
      `SELECT COUNT(*)::int AS count FROM ${table} WHERE ${where}`,
      parameters,
    );
    return result.rows[0]?.count ?? 0;
  }

  async function seedChallenge(
    options: {
      readonly status?: string;
      readonly ownerId?: string;
      readonly withKyc?: boolean;
      readonly kycStatus?: string;
      readonly kycUserId?: string;
    } = {},
  ) {
    const checkoutId = randomUUID();
    const orderId = randomUUID();
    const challengeId = randomUUID();
    const ownerId = options.ownerId ?? USER_ID;
    await testDatabase.client.query(
      `INSERT INTO challenge_checkouts
         (id, public_checkout_id, user_id, challenge_product_id, product_snapshot, quantity,
          unit_base_amount, unit_discount_amount, unit_final_amount, total_base_amount,
          total_discount_amount, total_final_amount, currency, code_application_type, status,
          idempotency_key, request_fingerprint, created_at, updated_at, completed_at, version)
       VALUES ($1, $2, $3, $4, $5::jsonb, 1, '100.00000000', 0, '100.00000000',
               '100.00000000', 0, '100.00000000', 'USD', 'NONE', 'COMPLETED', $6, $7,
               $8, $8, $8, 0)`,
      [
        checkoutId,
        randomUUID(),
        ownerId,
        seededProductId,
        JSON.stringify({ schemaVersion: 1, accountSize: ACCOUNT_SIZE }),
        `funded-fixture:${checkoutId}`,
        checkoutId.replaceAll("-", ""),
        NOW,
      ],
    );
    await testDatabase.client.query(
      `INSERT INTO challenge_orders
         (id, public_order_id, checkout_id, user_id, challenge_product_id, product_snapshot, base_amount,
          final_amount, currency, code_application_type, status, created_at, updated_at,
          completed_at)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb, '100.00000000', '100.00000000', 'USD',
               'NONE', 'COMPLETED', $7, $7, $7)`,
      [
        orderId,
        `PF-D18-${orderId}`,
        checkoutId,
        ownerId,
        seededProductId,
        JSON.stringify({ schemaVersion: 1, accountSize: ACCOUNT_SIZE }),
        NOW,
      ],
    );
    await testDatabase.client.query(
      `INSERT INTO challenges
         (id, user_id, challenge_order_id, challenge_type, original_account_size,
          product_version, current_phase_number, status, created_at, completed_at, version)
       VALUES ($1, $2, $3, 'ONE_STEP', $4, 1, 1, $5, $6, $7, 0)`,
      [
        challengeId,
        ownerId,
        orderId,
        ACCOUNT_SIZE,
        options.status ?? "PASSED",
        NOW,
        (options.status ?? "PASSED") === "PASSED" ? NOW : null,
      ],
    );
    if (options.withKyc !== false) {
      await insertKyc(challengeId, options.kycUserId ?? ownerId, options.kycStatus ?? "APPROVED");
    }
    return challengeId;
  }

  async function insertKyc(challengeId: string, userId: string, status: string) {
    await testDatabase.client.query(
      `INSERT INTO kyc_cases
         (id, user_id, trigger_type, source_challenge_id, status, created_at, reviewed_at, version)
       VALUES ($1, $2, 'CHALLENGE', $3, $4, $5, $6, 0)`,
      [randomUUID(), userId, challengeId, status, NOW, status === "APPROVED" ? NOW : null],
    );
  }

  async function insertCompetitionKyc(userId: string, status: string) {
    await testDatabase.client.query(
      `INSERT INTO kyc_cases
         (id, user_id, trigger_type, source_challenge_id, status, created_at, reviewed_at, version)
       VALUES ($1, $2, 'COMPETITION', NULL, $3, $4, $5, 0)`,
      [randomUUID(), userId, status, NOW, status === "APPROVED" ? NOW : null],
    );
  }

  async function expectRootCreationRejectedWithoutSideEffects(
    challengeId: string,
    code: "FUNDED_KYC_NOT_APPROVED" | "FUNDED_KYC_AUTHORITY_AMBIGUOUS",
  ) {
    await expect(createRoot(challengeId)).rejects.toMatchObject({ code });
    expect(await count("funded_accounts")).toBe(0);
    expect(await count("outbox_messages", "event_type = 'FundedAccountCreated'")).toBe(0);
    const counter = await testDatabase.client.query<TextRow>(
      "SELECT next_value::text AS value FROM display_id_counters WHERE namespace = 'FUNDED'",
      [],
    );
    expect(counter.rows[0]?.value).toBe("1");
  }

  async function createRoot(challengeId: string, ids: FundedIdGenerator = new RandomIds()) {
    return new CreateFundedAccountUseCase(persistence, clock, ids).execute(challengeId);
  }

  async function createSelectedRoot(mode: "NON_SCALING" | "SCALING") {
    const root = await createRoot(await seedChallenge());
    await new SelectFundedModeUseCase(persistence, clock, new RandomIds()).execute({
      fundedAccountId: root.fundedAccountId,
      selectedByUserId: USER_ID,
      mode,
    });
    return root;
  }

  async function activate(fundedAccountId: string, ids: FundedIdGenerator = new RandomIds()) {
    return new ActivateFundedAccountUseCase(persistence, clock, ids).execute({
      fundedAccountId,
      userId: USER_ID,
    });
  }

  async function prepareScalingReview(level = 0) {
    const root = await createSelectedRoot("SCALING");
    const activation = await activate(root.fundedAccountId);
    const generationResult = await testDatabase.client.query<
      { readonly id: string } & Record<string, unknown>
    >("SELECT id FROM scaling_generations WHERE funded_account_id = $1", [root.fundedAccountId]);
    const generationId = generationResult.rows[0]?.id;
    if (generationId === undefined) throw new Error("Scaling generation was not created");
    const size = scalingSize(ACCOUNT_SIZE, level);
    const target = scalingTarget(size);
    await testDatabase.client.query(
      `UPDATE funded_accounts
          SET current_funded_size = $2, status = 'SCALING_REVIEW'
        WHERE id = $1`,
      [root.fundedAccountId, size],
    );
    await testDatabase.client.query(
      `UPDATE scaling_progress
          SET current_scale_level = $2,
              current_baseline = $3,
              generation_number = 1,
              paid_qualifying_payout_count = 2
        WHERE funded_account_id = $1`,
      [root.fundedAccountId, level, size],
    );
    await testDatabase.client.query(
      `UPDATE scaling_generations
          SET scale_level = $2, generation_number = 1, baseline = $3
        WHERE id = $1`,
      [generationId, level, size],
    );
    await testDatabase.client.query(
      `UPDATE scaling_cycles
          SET baseline = $2,
              target_profit_amount = $3,
              target_equity = $4,
              status = 'COMPLETED'
        WHERE scaling_generation_id = $1`,
      [generationId, size, target.targetProfitAmount, target.targetEquity],
    );
    await testDatabase.client.query(
      `UPDATE drawdown_states
          SET reference_balance = $2, current_floor = $3
        WHERE trading_account_id = $1`,
      [activation.tradingAccountId, ACCOUNT_SIZE, fundedStaticFloor(ACCOUNT_SIZE)],
    );
    return { root, activation, generationId, size };
  }

  async function review(
    fundedAccountId: string,
    generationId: string,
    decision: "APPROVE" | "HOLD" | "REJECT_CONTINUE" | "REJECT_BREACH",
    ids: FundedIdGenerator = new RandomIds(),
  ) {
    return new SubmitScalingReviewUseCase(persistence, clock, ids).execute({
      fundedAccountId,
      expectedGenerationId: generationId,
      adminId: ADMIN_ID,
      decision,
      reason: `Day 18 ${decision}`,
      riskSnapshot: { schemaVersion: 1, evidence: "authoritative-admin-review" },
    });
  }

  describe("authoritative Funded root creation", () => {
    it("rejects a Challenge that is not PASSED", async () => {
      const challengeId = await seedChallenge({ status: "ACTIVE" });
      await expect(createRoot(challengeId)).rejects.toMatchObject({
        code: "FUNDED_SOURCE_CHALLENGE_NOT_PASSED",
      });
    });

    it("rejects when no matching KYC case exists without consuming a Funded display ID", async () => {
      const challengeId = await seedChallenge({ withKyc: false });
      await expectRootCreationRejectedWithoutSideEffects(challengeId, "FUNDED_KYC_NOT_APPROVED");
    });

    it.each(["REQUIRED", "SUBMITTED", "UNDER_REVIEW", "RESUBMISSION_REQUIRED", "REJECTED"])(
      "rejects one matching %s KYC case",
      async (kycStatus) => {
        const challengeId = await seedChallenge({ kycStatus });
        await expectRootCreationRejectedWithoutSideEffects(challengeId, "FUNDED_KYC_NOT_APPROVED");
      },
    );

    it("rejects KYC belonging to the wrong user", async () => {
      const challengeId = await seedChallenge({ kycUserId: OTHER_USER_ID });
      await expectRootCreationRejectedWithoutSideEffects(challengeId, "FUNDED_KYC_NOT_APPROVED");
    });

    it("rejects approved KYC belonging to a different source Challenge", async () => {
      const challengeId = await seedChallenge({ withKyc: false });
      await seedChallenge();
      await expectRootCreationRejectedWithoutSideEffects(challengeId, "FUNDED_KYC_NOT_APPROVED");
    });

    it("rejects approved COMPETITION KYC for the same user", async () => {
      const challengeId = await seedChallenge({ withKyc: false });
      await insertCompetitionKyc(USER_ID, "APPROVED");
      await expectRootCreationRejectedWithoutSideEffects(challengeId, "FUNDED_KYC_NOT_APPROVED");
    });

    it.each(["REJECTED", "UNDER_REVIEW", "APPROVED"])(
      "physically rejects a second %s KYC case for the same Challenge",
      async (secondStatus) => {
        const challengeId = await seedChallenge();
        await expect(insertKyc(challengeId, USER_ID, secondStatus)).rejects.toMatchObject({
          code: "23505",
          constraint: "kyc_cases_challenge_source_unique",
        });
        const root = await createRoot(challengeId);
        expect(root.sourceChallengeId).toBe(challengeId);
        expect(await count("funded_accounts")).toBe(1);
      },
    );

    it("accepts exactly one matching APPROVED KYC case", async () => {
      const challengeId = await seedChallenge();
      const root = await createRoot(challengeId);
      expect(root).toMatchObject({
        sourceChallengeId: challengeId,
        userId: USER_ID,
        status: "PENDING_MODE_SELECTION",
      });
      expect(await count("funded_accounts")).toBe(1);
      expect(await count("outbox_messages", "event_type = 'FundedAccountCreated'")).toBe(1);
    });

    it("derives owner, size, and canonical F-number and emits FundedAccountCreated once", async () => {
      const challengeId = await seedChallenge();
      const root = await createRoot(challengeId);
      expect(root).toMatchObject({
        sourceChallengeId: challengeId,
        userId: USER_ID,
        publicAccountId: "F0000001",
        publicNumber: 1n,
        mode: null,
        originalFundedSize: ACCOUNT_SIZE,
        currentFundedSize: ACCOUNT_SIZE,
        status: "PENDING_MODE_SELECTION",
      });
      expect(await count("outbox_messages", "event_type = 'FundedAccountCreated'")).toBe(1);
      expect(await count("ledger_transactions")).toBe(0);
      expect(await count("ledger_entries")).toBe(0);
      expect(await count("balance_adjustments")).toBe(0);
    });

    it("serializes concurrent creation and returns one compatible root", async () => {
      const challengeId = await seedChallenge();
      const [left, right] = await Promise.all([createRoot(challengeId), createRoot(challengeId)]);
      expect(left.fundedAccountId).toBe(right.fundedAccountId);
      expect(await count("funded_accounts", "source_challenge_id = $1", [challengeId])).toBe(1);
      expect(await count("outbox_messages", "event_type = 'FundedAccountCreated'")).toBe(1);
      const counter = await testDatabase.client.query<TextRow>(
        "SELECT next_value::text AS value FROM display_id_counters WHERE namespace = 'FUNDED'",
        [],
      );
      expect(counter.rows[0]?.value).toBe("2");
    });

    it("reads the configured Funded cap and allows one winner for the final slot", async () => {
      await testDatabase.client.query(
        "UPDATE platform_limits SET max_funded_accounts_per_user = 1 WHERE id = 1",
        [],
      );
      const [firstChallenge, secondChallenge] = await Promise.all([
        seedChallenge(),
        seedChallenge(),
      ]);
      const outcomes = await Promise.allSettled([
        createRoot(firstChallenge),
        createRoot(secondChallenge),
      ]);

      expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
      expect(outcomes.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
      expect(await count("funded_accounts")).toBe(1);
      expect(await count("outbox_messages", "event_type = 'FundedAccountCreated'")).toBe(1);
    });

    it("allows different users to create roots under independent user locks", async () => {
      await testDatabase.client.query(
        "UPDATE platform_limits SET max_funded_accounts_per_user = 1 WHERE id = 1",
        [],
      );
      const [firstChallenge, secondChallenge] = await Promise.all([
        seedChallenge(),
        seedChallenge({ ownerId: OTHER_USER_ID }),
      ]);
      const outcomes = await Promise.all([createRoot(firstChallenge), createRoot(secondChallenge)]);

      expect(new Set(outcomes.map((outcome) => outcome.userId))).toEqual(
        new Set([USER_ID, OTHER_USER_ID]),
      );
      expect(await count("funded_accounts")).toBe(2);
    });
  });

  describe("immutable mode selection", () => {
    it.each(["NON_SCALING", "SCALING"] as const)(
      "selects %s atomically and safely replays the same choice",
      async (mode) => {
        const root = await createRoot(await seedChallenge());
        const useCase = new SelectFundedModeUseCase(persistence, clock, new RandomIds());
        const selected = await useCase.execute({
          fundedAccountId: root.fundedAccountId,
          selectedByUserId: USER_ID,
          mode,
        });
        const replay = await useCase.execute({
          fundedAccountId: root.fundedAccountId,
          selectedByUserId: USER_ID,
          mode,
        });
        expect(selected).toMatchObject({ mode, status: "PENDING_ACTIVATION", version: 1n });
        expect(replay).toMatchObject({ mode, status: "PENDING_ACTIVATION", version: 1n });
        expect(await count("funded_mode_selections")).toBe(1);
        expect(await count("outbox_messages", "event_type = 'FundedModeSelected'")).toBe(1);
      },
    );

    it("rejects a different-mode replay and ownership mismatch", async () => {
      const root = await createSelectedRoot("NON_SCALING");
      const useCase = new SelectFundedModeUseCase(persistence, clock, new RandomIds());
      await expect(
        useCase.execute({
          fundedAccountId: root.fundedAccountId,
          selectedByUserId: USER_ID,
          mode: "SCALING",
        }),
      ).rejects.toMatchObject({ code: "FUNDED_MODE_IMMUTABLE" });
      await expect(
        useCase.execute({
          fundedAccountId: root.fundedAccountId,
          selectedByUserId: OTHER_USER_ID,
          mode: "NON_SCALING",
        }),
      ).rejects.toMatchObject({ code: "FUNDED_OWNERSHIP_MISMATCH" });
    });

    it("creates one history row under concurrent same-mode selection", async () => {
      const root = await createRoot(await seedChallenge());
      const select = () =>
        new SelectFundedModeUseCase(persistence, clock, new RandomIds()).execute({
          fundedAccountId: root.fundedAccountId,
          selectedByUserId: USER_ID,
          mode: "SCALING",
        });
      const results = await Promise.all([select(), select()]);
      expect(results.every((result) => result.mode === "SCALING")).toBe(true);
      expect(await count("funded_mode_selections")).toBe(1);
      expect(await count("outbox_messages", "event_type = 'FundedModeSelected'")).toBe(1);
    });

    it("allows exactly one winner under concurrent different-mode selection", async () => {
      const root = await createRoot(await seedChallenge());
      const result = await Promise.allSettled([
        new SelectFundedModeUseCase(persistence, clock, new RandomIds()).execute({
          fundedAccountId: root.fundedAccountId,
          selectedByUserId: USER_ID,
          mode: "NON_SCALING",
        }),
        new SelectFundedModeUseCase(persistence, clock, new RandomIds()).execute({
          fundedAccountId: root.fundedAccountId,
          selectedByUserId: USER_ID,
          mode: "SCALING",
        }),
      ]);
      expect(result.filter((item) => item.status === "fulfilled")).toHaveLength(1);
      expect(result.filter((item) => item.status === "rejected")).toHaveLength(1);
      expect(await count("funded_mode_selections")).toBe(1);
      expect(await count("outbox_messages", "event_type = 'FundedModeSelected'")).toBe(1);
    });
  });

  describe("initial Funded activation", () => {
    it("requires a selected mode and correct owner", async () => {
      const root = await createRoot(await seedChallenge());
      await expect(activate(root.fundedAccountId)).rejects.toMatchObject({
        code: "FUNDED_MODE_REQUIRED",
      });
      const selected = await createSelectedRoot("NON_SCALING");
      await expect(
        new ActivateFundedAccountUseCase(persistence, clock, new RandomIds()).execute({
          fundedAccountId: selected.fundedAccountId,
          userId: OTHER_USER_ID,
        }),
      ).rejects.toMatchObject({ code: "FUNDED_OWNERSHIP_MISMATCH" });
    });

    it("activates NON_SCALING with one Funded TradingAccount, one instance, STATIC risk, and no daily state", async () => {
      const root = await createSelectedRoot("NON_SCALING");
      const result = await activate(root.fundedAccountId);
      const evidence = await testDatabase.client.query<FundedEvidenceRow>(
        `SELECT f.user_id,
                f.mode,
                f.status,
                f.current_funded_size,
                f.activated_at,
                f.public_account_id,
                i.instance_number,
                i.status AS instance_status,
                t.public_account_id AS trading_public_account_id,
                t.purpose,
                t.status AS trading_status,
                t.starting_balance,
                t.balance,
                t.equity_snapshot,
                t.floating_pnl_snapshot,
                t.realized_pnl_snapshot,
                t.used_margin_snapshot,
                t.rule_snapshot,
                d.drawdown_type,
                d.highest_balance,
                d.reference_balance,
                d.current_floor,
                d.rule_percent
           FROM funded_accounts f
           JOIN funded_account_instances i ON i.funded_account_id = f.id
           JOIN trading_accounts t ON t.id = i.trading_account_id
           JOIN drawdown_states d ON d.trading_account_id = t.id
          WHERE f.id = $1`,
        [root.fundedAccountId],
      );
      expect(evidence.rows[0]).toMatchObject({
        user_id: USER_ID,
        mode: "NON_SCALING",
        status: "ACTIVE",
        current_funded_size: ACCOUNT_SIZE,
        public_account_id: "F0000001",
        instance_number: 1,
        instance_status: "ACTIVE",
        trading_public_account_id: "F0000001",
        purpose: "FUNDED",
        trading_status: "ACTIVE",
        starting_balance: ACCOUNT_SIZE,
        balance: ACCOUNT_SIZE,
        equity_snapshot: ACCOUNT_SIZE,
        floating_pnl_snapshot: "0.00000000",
        realized_pnl_snapshot: "0.00000000",
        used_margin_snapshot: "0.00000000",
        drawdown_type: "STATIC",
        highest_balance: null,
        reference_balance: ACCOUNT_SIZE,
        current_floor: "98000.00000000",
        rule_percent: "2.00000000",
      });
      expect(evidence.rows[0]?.activated_at).toEqual(NOW);
      expect(evidence.rows[0]?.rule_snapshot).toEqual(result.ruleSnapshot);
      expect(result.ruleSnapshot).toMatchObject({
        schemaVersion: 1,
        fundedMode: "NON_SCALING",
        staticDrawdownPct: "2.00000000",
        staticDrawdownReference: "ORIGINAL_FUNDED_STARTING_BALANCE",
        staticDrawdownFloor: "98000.00000000",
        profitSplitTraderPct: "100.00000000",
        profitSplitFirmPct: "0.00000000",
        minimumPayout: "50.00000000",
      });
      expect(
        await count("daily_risk_states", "trading_account_id = $1", [result.tradingAccountId]),
      ).toBe(0);
      expect(await count("scaling_progress")).toBe(0);
      expect(await count("scaling_generations")).toBe(0);
      expect(await count("scaling_cycles")).toBe(0);
      expect(await count("outbox_messages", "event_type = 'FundedAccountActivated'")).toBe(1);
    });

    it("activates SCALING with level-zero progress, generation one, and cycle one", async () => {
      const root = await createSelectedRoot("SCALING");
      const result = await activate(root.fundedAccountId);
      const evidence = await testDatabase.client.query<ScalingEvidenceRow>(
        `SELECT f.status,
                p.current_scale_level,
                p.current_baseline,
                p.generation_number,
                p.paid_qualifying_payout_count,
                g.scale_level,
                g.baseline,
                c.cycle_number,
                c.target_profit_pct,
                c.target_profit_amount,
                c.target_equity
           FROM funded_accounts f
           JOIN scaling_progress p ON p.funded_account_id = f.id
           JOIN scaling_generations g ON g.funded_account_id = f.id
           JOIN scaling_cycles c ON c.scaling_generation_id = g.id
          WHERE f.id = $1`,
        [root.fundedAccountId],
      );
      expect(evidence.rows[0]).toEqual({
        status: "ACTIVE",
        current_scale_level: 0,
        current_baseline: ACCOUNT_SIZE,
        generation_number: 1,
        paid_qualifying_payout_count: 0,
        scale_level: 0,
        baseline: ACCOUNT_SIZE,
        cycle_number: 1,
        target_profit_pct: "2.00000000",
        target_profit_amount: "2000.00000000",
        target_equity: "102000.00000000",
      });
      expect(result.ruleSnapshot).toMatchObject({
        fundedMode: "SCALING",
        currentScaleLevel: 0,
        profitSplitTraderPct: "50.00000000",
        profitSplitFirmPct: "50.00000000",
        maxApprovedDoublings: 5,
      });
      expect(
        await count("daily_risk_states", "trading_account_id = $1", [result.tradingAccountId]),
      ).toBe(0);
    });

    it("serializes concurrent activation and safely returns one complete activation", async () => {
      const root = await createSelectedRoot("SCALING");
      const [left, right] = await Promise.all([
        activate(root.fundedAccountId),
        activate(root.fundedAccountId),
      ]);
      expect(left.tradingAccountId).toBe(right.tradingAccountId);
      expect(left.instanceId).toBe(right.instanceId);
      expect(await count("trading_accounts", "purpose = 'FUNDED'")).toBe(1);
      expect(await count("funded_account_instances")).toBe(1);
      expect(await count("drawdown_states", "drawdown_type = 'STATIC'")).toBe(1);
      expect(await count("daily_risk_states")).toBe(0);
      expect(await count("scaling_progress")).toBe(1);
      expect(await count("scaling_generations")).toBe(1);
      expect(await count("scaling_cycles")).toBe(1);
      expect(await count("outbox_messages", "event_type = 'FundedAccountActivated'")).toBe(1);
    });

    it("rolls back every activation write when the final outbox insert fails", async () => {
      const root = await createSelectedRoot("SCALING");
      const ids = Array.from({ length: 5 }, () => randomUUID());
      const outboxId = ids[4];
      if (outboxId === undefined) throw new Error("Outbox test ID missing");
      await testDatabase.client.query(
        `INSERT INTO outbox_messages
           (id, event_type, aggregate_type, aggregate_id, payload, created_at, available_at,
            attempt_count)
         VALUES ($1, 'RollbackSentinel', 'FundedAccount', $2, '{}'::jsonb, $3, $3, 0)`,
        [outboxId, root.fundedAccountId, NOW],
      );
      await expect(activate(root.fundedAccountId, new QueuedIds(ids))).rejects.toMatchObject({
        code: "23505",
      });
      expect(await count("trading_accounts", "purpose = 'FUNDED'")).toBe(0);
      expect(await count("funded_account_instances")).toBe(0);
      expect(await count("drawdown_states", "drawdown_type = 'STATIC'")).toBe(0);
      expect(await count("scaling_progress")).toBe(0);
      expect(await count("scaling_generations")).toBe(0);
      expect(await count("scaling_cycles")).toBe(0);
      expect(await count("outbox_messages", "event_type = 'FundedAccountActivated'")).toBe(0);
      const status = await testDatabase.client.query<TextRow>(
        "SELECT status AS value FROM funded_accounts WHERE id = $1",
        [root.fundedAccountId],
      );
      expect(status.rows[0]?.value).toBe("PENDING_ACTIVATION");
    });

    it("fails explicitly instead of choosing one when corrupted data has two ACTIVE instances", async () => {
      const root = await createSelectedRoot("NON_SCALING");
      await activate(root.fundedAccountId);
      const corruptTradingId = randomUUID();
      await testDatabase.client.query(
        `INSERT INTO trading_accounts
           (id, user_id, public_account_id, purpose, currency, starting_balance, balance,
            equity_snapshot, floating_pnl_snapshot, realized_pnl_snapshot, status, rule_snapshot,
            rule_snapshot_version, created_at, updated_at, activated_at)
         VALUES ($1, $2, 'F-CORRUPT', 'FUNDED', 'USD', $3, $3, $3, 0, 0, 'ACTIVE',
                 '{}'::jsonb, 1, $4, $4, $4)`,
        [corruptTradingId, USER_ID, ACCOUNT_SIZE, NOW],
      );
      await testDatabase.client.query(
        `INSERT INTO funded_account_instances
           (id, funded_account_id, trading_account_id, instance_number, status, started_at)
         VALUES ($1, $2, $3, 2, 'ACTIVE', $4)`,
        [randomUUID(), root.fundedAccountId, corruptTradingId, NOW],
      );
      await expect(activate(root.fundedAccountId)).rejects.toMatchObject({
        code: "FUNDED_ACTIVE_INSTANCE_INTEGRITY_ERROR",
      });
    });
  });

  describe("transaction-bound scaling reviews", () => {
    it("scaling review waits for trading before taking funded authority during settlement", async () => {
      const prepared = await prepareScalingReview();
      const settlement = await testDatabase.client.pool.connect();
      const probe = await testDatabase.client.pool.connect();
      let pending: Promise<ScalingReviewResult> | undefined;
      try {
        await settlement.query("BEGIN");
        await settlement.query("SET LOCAL statement_timeout='8s'");
        await settlement.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [
          prepared.activation.tradingAccountId,
        ]);
        // Actual review business method versus a controlled settlement transaction.
        pending = review(prepared.root.fundedAccountId, prepared.generationId, "HOLD");
        const deadline = Date.now() + 3000;
        let blocked = false;
        while (Date.now() < deadline) {
          const locks = await probe.query<{ blocked: boolean }>(
            "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND cardinality(pg_blocking_pids(pid))>0) AS blocked",
          );
          if (locks.rows[0]?.blocked === true) {
            blocked = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        expect(blocked).toBe(true);
        // Review must not own funded while waiting for the locked trading row.
        await probe.query("BEGIN");
        await probe.query("SELECT id FROM funded_accounts WHERE id=$1 FOR UPDATE NOWAIT", [
          prepared.root.fundedAccountId,
        ]);
        await probe.query("ROLLBACK");
        // Synthetic settlement SQL retains the same connection and evidence protocol.
        await settlement.query(
          "SELECT set_config('prop_venturas.balance_mutation_source',$1,true)",
          [
            JSON.stringify({
              tradingAccountId: prepared.activation.tradingAccountId,
              sourceType: "TRADE_SETTLEMENT",
              sourceEventId: randomUUID(),
            }),
          ],
        );
        await settlement.query(
          "UPDATE trading_accounts SET balance=balance+50,equity_snapshot=equity_snapshot+50 WHERE id=$1",
          [prepared.activation.tradingAccountId],
        );
        await settlement.query("UPDATE funded_accounts SET updated_at=$2 WHERE id=$1", [
          prepared.root.fundedAccountId,
          NOW,
        ]);
        await settlement.query("COMMIT");
        expect(await pending).toMatchObject({ status: "HELD", decision: "HOLD" });
        const trading = await testDatabase.client.query(
          "SELECT balance::text,status FROM trading_accounts WHERE id=$1",
          [prepared.activation.tradingAccountId],
        );
        expect(trading.rows[0]).toEqual({ balance: "100050.00000000", status: "ACTIVE" });
        expect(await count("scaling_reviews", "decision='HOLD'")).toBe(1);
      } finally {
        await settlement.query("ROLLBACK");
        await probe.query("ROLLBACK");
        if (pending !== undefined) await pending;
        settlement.release();
        probe.release();
      }
    }, 15000);

    it.each([0, 1, 2, 3, 4])(
      "APPROVE advances level %i once, doubles commercial size/baseline, resets the counter, and preserves the STATIC floor",
      async (level) => {
        const prepared = await prepareScalingReview(level);
        const result = await review(
          prepared.root.fundedAccountId,
          prepared.generationId,
          "APPROVE",
        );
        const nextSize = scalingSize(ACCOUNT_SIZE, level + 1);
        const state = await testDatabase.client.query<
          {
            readonly current_funded_size: string;
            readonly current_scale_level: number;
            readonly current_baseline: string;
            readonly paid_qualifying_payout_count: number;
            readonly generation_number: number;
            readonly current_floor: string;
            readonly reference_balance: string;
            readonly status: string;
          } & Record<string, unknown>
        >(
          `SELECT f.current_funded_size,
                  f.status,
                  p.current_scale_level,
                  p.current_baseline,
                  p.paid_qualifying_payout_count,
                  p.generation_number,
                  d.current_floor,
                  d.reference_balance
             FROM funded_accounts f
             JOIN scaling_progress p ON p.funded_account_id = f.id
             JOIN funded_account_instances i
               ON i.funded_account_id = f.id AND i.status = 'ACTIVE'
             JOIN drawdown_states d ON d.trading_account_id = i.trading_account_id
            WHERE f.id = $1`,
          [prepared.root.fundedAccountId],
        );
        expect(result).toMatchObject({
          decision: "APPROVE",
          fromLevel: level,
          toLevel: level + 1,
          fromSize: prepared.size,
          toSize: nextSize,
          status: "ACTIVE",
          generationNumber: 1,
        });
        expect(state.rows[0]).toEqual({
          current_funded_size: nextSize,
          status: "ACTIVE",
          current_scale_level: level + 1,
          current_baseline: nextSize,
          paid_qualifying_payout_count: 0,
          generation_number: 1,
          current_floor: fundedStaticFloor("100000"),
          reference_balance: "100000.00000000",
        });
        expect(
          await count("scaling_generations", "funded_account_id = $1", [
            prepared.root.fundedAccountId,
          ]),
        ).toBe(2);
        expect(await count("scaling_cycles")).toBe(2);
        expect(await count("scaling_reviews", "decision = 'APPROVE'")).toBe(1);
        expect(await count("outbox_messages", "event_type = 'ScalingAdvanced'")).toBe(1);
        expect(await count("funded_account_instances")).toBe(1);
        expect(await count("trading_accounts", "purpose = 'FUNDED'")).toBe(1);
      },
    );

    it("rejects any attempt to advance final level five to level six", async () => {
      const prepared = await prepareScalingReview(5);
      await expect(
        review(prepared.root.fundedAccountId, prepared.generationId, "APPROVE"),
      ).rejects.toMatchObject({ code: "SCALING_MAX_LEVEL_REACHED" });
      expect(await count("scaling_reviews")).toBe(0);
      expect(await count("outbox_messages", "event_type = 'ScalingAdvanced'")).toBe(0);
    });

    it("HOLD appends immutable history and changes only the root review state", async () => {
      const prepared = await prepareScalingReview(2);
      const result = await review(prepared.root.fundedAccountId, prepared.generationId, "HOLD");
      expect(result).toMatchObject({
        decision: "HOLD",
        fromLevel: 2,
        toLevel: 2,
        fromSize: prepared.size,
        toSize: prepared.size,
        status: "HELD",
        generationNumber: 1,
      });
      const state = await testDatabase.client.query<
        {
          readonly status: string;
          readonly current_funded_size: string;
          readonly current_scale_level: number;
          readonly current_baseline: string;
          readonly paid_qualifying_payout_count: number;
          readonly generation_number: number;
        } & Record<string, unknown>
      >(
        `SELECT f.status, f.current_funded_size, p.current_scale_level, p.current_baseline,
                p.paid_qualifying_payout_count, p.generation_number
           FROM funded_accounts f
           JOIN scaling_progress p ON p.funded_account_id = f.id
          WHERE f.id = $1`,
        [prepared.root.fundedAccountId],
      );
      expect(state.rows[0]).toEqual({
        status: "HELD",
        current_funded_size: prepared.size,
        current_scale_level: 2,
        current_baseline: prepared.size,
        paid_qualifying_payout_count: 2,
        generation_number: 1,
      });
      expect(await count("scaling_generations")).toBe(1);
      expect(await count("scaling_cycles")).toBe(1);
      expect(await count("scaling_reviews", "decision = 'HOLD'")).toBe(1);
      expect(await count("outbox_messages", "event_type = 'ScalingReviewHeld'")).toBe(1);
    });

    it("allows an explicit APPROVE follow-up from HELD while preserving both decisions", async () => {
      const prepared = await prepareScalingReview(1);
      await review(prepared.root.fundedAccountId, prepared.generationId, "HOLD");
      const approved = await review(
        prepared.root.fundedAccountId,
        prepared.generationId,
        "APPROVE",
      );
      expect(approved).toMatchObject({ decision: "APPROVE", fromLevel: 1, toLevel: 2 });
      expect(await count("scaling_reviews")).toBe(2);
      expect(await count("scaling_reviews", "decision = 'HOLD'")).toBe(1);
      expect(await count("scaling_reviews", "decision = 'APPROVE'")).toBe(1);
    });

    it("REJECT_CONTINUE ends the old generation and creates one same-level generation plus Cycle 1", async () => {
      const prepared = await prepareScalingReview(2);
      const result = await review(
        prepared.root.fundedAccountId,
        prepared.generationId,
        "REJECT_CONTINUE",
      );
      expect(result).toMatchObject({
        decision: "REJECT_CONTINUE",
        fromLevel: 2,
        toLevel: 2,
        fromSize: prepared.size,
        toSize: prepared.size,
        status: "ACTIVE",
        generationNumber: 2,
      });
      const generations = await testDatabase.client.query<
        {
          readonly generation_number: number;
          readonly scale_level: number;
          readonly baseline: string;
          readonly ended_at: Date | null;
          readonly end_reason: string | null;
        } & Record<string, unknown>
      >(
        `SELECT generation_number, scale_level, baseline, ended_at, end_reason
           FROM scaling_generations
          WHERE funded_account_id = $1
          ORDER BY generation_number`,
        [prepared.root.fundedAccountId],
      );
      expect(generations.rows).toHaveLength(2);
      expect(generations.rows[0]).toMatchObject({
        generation_number: 1,
        scale_level: 2,
        baseline: prepared.size,
        end_reason: "REJECT_CONTINUE",
      });
      expect(generations.rows[0]?.ended_at).toEqual(NOW);
      expect(generations.rows[1]).toEqual({
        generation_number: 2,
        scale_level: 2,
        baseline: prepared.size,
        ended_at: null,
        end_reason: null,
      });
      const progress = await testDatabase.client.query<
        {
          readonly generation_number: number;
          readonly paid_qualifying_payout_count: number;
          readonly status: string;
        } & Record<string, unknown>
      >(
        `SELECT p.generation_number, p.paid_qualifying_payout_count, f.status
           FROM scaling_progress p
           JOIN funded_accounts f ON f.id = p.funded_account_id
          WHERE p.funded_account_id = $1`,
        [prepared.root.fundedAccountId],
      );
      expect(progress.rows[0]).toEqual({
        generation_number: 2,
        paid_qualifying_payout_count: 0,
        status: "ACTIVE",
      });
      expect(await count("scaling_cycles")).toBe(2);
      expect(await count("outbox_messages", "event_type = 'ScalingContinued'")).toBe(1);
    });

    it("REJECT_BREACH fails root, current instance, and TradingAccount without fabricating RiskBreach", async () => {
      const prepared = await prepareScalingReview(3);
      const result = await review(
        prepared.root.fundedAccountId,
        prepared.generationId,
        "REJECT_BREACH",
      );
      expect(result).toMatchObject({ decision: "REJECT_BREACH", status: "FAILED" });
      const failed = await testDatabase.client.query<
        {
          readonly funded_status: string;
          readonly instance_status: string;
          readonly trading_status: string;
          readonly failed_at: Date | null;
          readonly ended_at: Date | null;
          readonly closed_at: Date | null;
        } & Record<string, unknown>
      >(
        `SELECT f.status AS funded_status,
                f.failed_at,
                i.status AS instance_status,
                i.ended_at,
                t.status AS trading_status,
                t.closed_at
           FROM funded_accounts f
           JOIN funded_account_instances i ON i.funded_account_id = f.id
           JOIN trading_accounts t ON t.id = i.trading_account_id
          WHERE f.id = $1`,
        [prepared.root.fundedAccountId],
      );
      expect(failed.rows[0]).toEqual({
        funded_status: "FAILED",
        failed_at: NOW,
        instance_status: "FAILED",
        ended_at: NOW,
        trading_status: "FAILED",
        closed_at: NOW,
      });
      expect(await count("risk_breaches")).toBe(0);
      expect(await count("outbox_messages", "event_type = 'FundedFailed'")).toBe(1);
    });

    it("serializes concurrent APPROVE and advances one level only", async () => {
      const prepared = await prepareScalingReview(0);
      const results = await Promise.allSettled([
        review(prepared.root.fundedAccountId, prepared.generationId, "APPROVE"),
        review(prepared.root.fundedAccountId, prepared.generationId, "APPROVE"),
      ]);
      expect(results.filter((item) => item.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((item) => item.status === "rejected")).toHaveLength(1);
      const progress = await testDatabase.client.query<
        { readonly value: string } & Record<string, unknown>
      >(
        `SELECT (current_scale_level::text || ':' || current_baseline::text) AS value
           FROM scaling_progress
          WHERE funded_account_id = $1`,
        [prepared.root.fundedAccountId],
      );
      expect(progress.rows[0]?.value).toBe("1:200000.00000000");
      expect(await count("scaling_reviews", "decision = 'APPROVE'")).toBe(1);
      expect(await count("scaling_generations")).toBe(2);
      expect(await count("scaling_cycles")).toBe(2);
      expect(await count("outbox_messages", "event_type = 'ScalingAdvanced'")).toBe(1);
    });

    it("serializes concurrent REJECT_CONTINUE and creates one new generation only", async () => {
      const prepared = await prepareScalingReview(2);
      const results = await Promise.allSettled([
        review(prepared.root.fundedAccountId, prepared.generationId, "REJECT_CONTINUE"),
        review(prepared.root.fundedAccountId, prepared.generationId, "REJECT_CONTINUE"),
      ]);
      expect(results.filter((item) => item.status === "fulfilled")).toHaveLength(1);
      expect(results.filter((item) => item.status === "rejected")).toHaveLength(1);
      expect(await count("scaling_reviews", "decision = 'REJECT_CONTINUE'")).toBe(1);
      expect(await count("scaling_generations")).toBe(2);
      expect(await count("scaling_cycles")).toBe(2);
      expect(await count("outbox_messages", "event_type = 'ScalingContinued'")).toBe(1);
    });

    it("rolls back APPROVE history, progress, generation, cycle, size, floor, and event on outbox failure", async () => {
      const prepared = await prepareScalingReview(0);
      const ids = Array.from({ length: 4 }, () => randomUUID());
      const outboxId = ids[3];
      if (outboxId === undefined) throw new Error("Outbox test ID missing");
      await testDatabase.client.query(
        `INSERT INTO outbox_messages
           (id, event_type, aggregate_type, aggregate_id, payload, created_at, available_at,
            attempt_count)
         VALUES ($1, 'RollbackSentinel', 'FundedAccount', $2, '{}'::jsonb, $3, $3, 0)`,
        [outboxId, prepared.root.fundedAccountId, NOW],
      );
      await expect(
        review(prepared.root.fundedAccountId, prepared.generationId, "APPROVE", new QueuedIds(ids)),
      ).rejects.toMatchObject({ code: "23505" });
      const state = await testDatabase.client.query<
        {
          readonly current_funded_size: string;
          readonly current_scale_level: number;
          readonly current_baseline: string;
          readonly paid_qualifying_payout_count: number;
          readonly generation_number: number;
          readonly current_floor: string;
          readonly status: string;
        } & Record<string, unknown>
      >(
        `SELECT f.current_funded_size,
                f.status,
                p.current_scale_level,
                p.current_baseline,
                p.paid_qualifying_payout_count,
                p.generation_number,
                d.current_floor
           FROM funded_accounts f
           JOIN scaling_progress p ON p.funded_account_id = f.id
           JOIN funded_account_instances i ON i.funded_account_id = f.id
           JOIN drawdown_states d ON d.trading_account_id = i.trading_account_id
          WHERE f.id = $1`,
        [prepared.root.fundedAccountId],
      );
      expect(state.rows[0]).toEqual({
        current_funded_size: ACCOUNT_SIZE,
        status: "SCALING_REVIEW",
        current_scale_level: 0,
        current_baseline: ACCOUNT_SIZE,
        paid_qualifying_payout_count: 2,
        generation_number: 1,
        current_floor: "98000.00000000",
      });
      expect(await count("scaling_reviews")).toBe(0);
      expect(await count("scaling_generations")).toBe(1);
      expect(await count("scaling_cycles")).toBe(1);
      expect(await count("outbox_messages", "event_type = 'ScalingAdvanced'")).toBe(0);
    });

    it("writes no payout, ledger, balance-adjustment, or future workflow events", async () => {
      const prepared = await prepareScalingReview(0);
      await review(prepared.root.fundedAccountId, prepared.generationId, "APPROVE");
      expect(await count("payout_requests")).toBe(0);
      expect(await count("ledger_transactions")).toBe(0);
      expect(await count("ledger_entries")).toBe(0);
      expect(await count("balance_adjustments")).toBe(0);
      const forbidden = await testDatabase.client.query<TextRow>(
        `SELECT event_type AS value
           FROM outbox_messages
          WHERE event_type IN (
            'ScalingTargetReached', 'ScalingReviewRequested', 'FundedPayoutLocked',
            'FundedAccountUnlocked', 'PaymentConfirmed', 'PayoutPaid', 'InvoiceCreated',
            'ScalingOvershootAdjusted', 'FundedResetApplied'
          )`,
        [],
      );
      expect(forbidden.rows).toEqual([]);
    });
  });
});
