import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import type { ChallengePhaseAttemptId } from "@propfirm/contracts/ids";
import {
  gateLifecycleForCommand,
  lockLifecycleAuthority,
  withTransaction,
} from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  RequestChallengeCompletionReviewUseCase,
  RequestPhaseReviewUseCase,
  SubmitChallengeReviewUseCase,
} from "../application/index.js";
import { DrizzleChallengeLifecyclePersistence } from "./drizzle-challenge-lifecycle.persistence.js";
import {
  createMappedEvaluation,
  reconcileQualificationDuty,
  recordRealizedProfit,
  type MappedEvaluation,
} from "./evaluation-lifecycle-fixtures.js";

const AT = new Date("2026-11-02T10:00:00.000Z");
const ADMIN_ID = "40000000-0000-4000-8000-0000000000a1";
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

describe("Phase 6 T10/T11 Two-Step phase handoff and final pass against PostgreSQL (PH)", () => {
  let database: IsolatedTestDatabase;
  let persistence: DrizzleChallengeLifecyclePersistence;
  let completion: RequestChallengeCompletionReviewUseCase;
  let review: SubmitChallengeReviewUseCase;
  let counter = 0;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    persistence = new DrizzleChallengeLifecyclePersistence(database.client);
    completion = new RequestChallengeCompletionReviewUseCase(persistence, { now: () => AT });
    review = new SubmitChallengeReviewUseCase(
      persistence,
      { now: () => AT },
      { generate: randomUUID },
    );
    await database.client.query(
      `INSERT INTO admin_identities (id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES ($1,'ph-admin@example.test','ph-admin@example.test','PH Admin','SUPER_ADMIN','ACTIVE',$2,$2)`,
      [ADMIN_ID, AT],
    );
  }, 60_000);
  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  const q = async (text: string, parameters: unknown[] = []) =>
    (await database.client.query(text, parameters)).rows as Record<string, unknown>[];
  const evaluate = (attemptId: string) => completion.execute(attemptId as ChallengePhaseAttemptId);
  const approve = (attemptId: string, key: string) =>
    review.execute({
      attemptId: attemptId as ChallengePhaseAttemptId,
      adminId: ADMIN_ID,
      decision: "APPROVE",
      reason: "Phase 6 handoff",
      idempotencyKey: key,
    });

  /** Qualifies phase `world`, reconciles its duty and requests the Admin review. */
  async function toReview(
    world: MappedEvaluation,
    balance: string,
    total: string,
    highest: string,
  ) {
    await recordRealizedProfit(database, world, {
      balance,
      totalNetProfit: total,
      highestProfitableDay: highest,
      at: AT,
    });
    expect((await evaluate(world.attemptId)).type).toBe("QUALIFIED");
    await reconcileQualificationDuty(database, world, { at: AT });
    expect((await evaluate(world.attemptId)).type).toBe("REQUESTED");
  }
  async function twoStep(label: string) {
    counter += 1;
    const world = await createMappedEvaluation(database, {
      label: `${label}-${counter.toString()}`,
      type: "TWO_STEP",
      at: AT,
    });
    await toReview(world, "106000", "6000", "2000");
    return world;
  }
  async function phaseTwo(world: MappedEvaluation) {
    return (
      await q(
        `SELECT a.id AS attempt_id, a.trading_account_id AS account_id, a.public_account_id, a.attempt_number,
                p.profit_target_pct::text AS target, t.balance::text AS balance, t.starting_balance::text AS starting,
                t.status, t.realized_pnl_snapshot::text AS pnl
           FROM challenge_phase_attempts a JOIN challenge_phases p ON p.id=a.challenge_phase_id
           JOIN trading_accounts t ON t.id=a.trading_account_id
          WHERE p.challenge_id=$1 AND p.phase_number=2`,
        [world.challengeId],
      )
    )[0];
  }

  it("PH-1 phase 2 starts at the original principal with a fresh target, PnL, H and daily state", async () => {
    const world = await twoStep("ph1");
    await approve(world.attemptId, "ph1");
    const p2 = (await phaseTwo(world))!;
    expect(p2).toMatchObject({
      target: "6.00000000",
      balance: "100000.00000000",
      starting: "100000.00000000",
      status: "ACTIVE",
      pnl: "0.00000000",
      attempt_number: 1,
    });
    expect(String(p2["public_account_id"])).toMatch(/^2S2P\d{6}$/);
    expect(
      (
        await q(
          "SELECT highest_balance::text AS h,current_floor::text AS f FROM drawdown_states WHERE trading_account_id=$1",
          [p2["account_id"]],
        )
      )[0],
    ).toEqual({ h: "100000.00000000", f: "96000.00000000" });
    expect(
      (
        await q(
          "SELECT daily_reference::text AS r,daily_floor::text AS f FROM daily_risk_states WHERE trading_account_id=$1",
          [p2["account_id"]],
        )
      )[0],
    ).toEqual({ r: "100000.00000000", f: "98000.00000000" });
    expect(
      (
        await q("SELECT current_phase_number AS n,status FROM challenges WHERE id=$1", [
          world.challengeId,
        ])
      )[0],
    ).toEqual({ n: 2, status: "ACTIVE" });
  });

  it("PH-2 the lifecycle, subscription, paid-through and inactivity deadline are carried unchanged", async () => {
    const world = await twoStep("ph2");
    const read = () =>
      q(
        `SELECT l.id,l.state,l.version::text AS version,l.inactivity_deadline_at,s.paid_through,
                (SELECT count(*)::int FROM account_lifecycles WHERE challenge_id=$1) AS lifecycles
           FROM account_lifecycles l JOIN weekly_subscriptions s ON s.evaluation_challenge_id=l.challenge_id
          WHERE l.challenge_id=$1`,
        [world.challengeId],
      );
    const before = await read();
    await approve(world.attemptId, "ph2");
    expect(await read()).toEqual(before);
    const p2 = (await phaseTwo(world))!;
    expect(
      await q(
        "SELECT ordinal FROM account_lifecycle_accounts WHERE lifecycle_id=$1 ORDER BY ordinal",
        [world.lifecycleId],
      ),
    ).toEqual([{ ordinal: 1 }, { ordinal: 2 }]);
    expect(
      (
        await q(
          "SELECT trading_account_id FROM account_lifecycle_accounts WHERE lifecycle_id=$1 AND ordinal=2",
          [world.lifecycleId],
        )
      )[0],
    ).toEqual({ trading_account_id: p2["account_id"] });
  });

  it("PH-3 the qualification hold is released and the phase 1 account is superseded", async () => {
    const world = await twoStep("ph3");
    await approve(world.attemptId, "ph3");
    expect(
      await q("SELECT status FROM account_lifecycle_holds WHERE lifecycle_id=$1", [
        world.lifecycleId,
      ]),
    ).toEqual([{ status: "RELEASED" }]);
    const gate = await withTransaction(database.client.pool, (tx) =>
      gateLifecycleForCommand(tx, world.tradingAccountId, "ENTRY"),
    );
    expect(gate).toMatchObject({ kind: "BLOCKED", reason: "SUPERSEDED" });
    const p2 = (await phaseTwo(world))!;
    const gate2 = await withTransaction(database.client.pool, (tx) =>
      gateLifecycleForCommand(tx, String(p2["account_id"]), "ENTRY"),
    );
    expect(gate2.kind).toBe("CLEAR");
  });

  it("PH-4 an expired subscription at the transition leaves phase 2 restricted by the existing gate", async () => {
    counter += 1;
    const world = await createMappedEvaluation(database, {
      label: `ph4-${counter.toString()}`,
      type: "TWO_STEP",
      at: AT,
      paidThrough: new Date("2026-11-09T00:00:00.000Z"),
    });
    await toReview(world, "106000", "6000", "2000");
    // Coverage lapses between the qualification and the approval (a separate expiry duty and gate).
    await setDatabaseRiskClock(database, new Date("2026-11-10T09:00:00.000Z"));
    await approve(world.attemptId, "ph4");
    const p2 = (await phaseTwo(world))!;
    expect(p2["status"]).toBe("ACTIVE");
    const gate = await withTransaction(database.client.pool, (tx) =>
      gateLifecycleForCommand(tx, String(p2["account_id"]), "ENTRY"),
    );
    expect(gate).toMatchObject({ kind: "BLOCKED", reason: "EXPIRED" });
    await setDatabaseRiskClock(database, AT);
  });

  it("PH-5 a retry (same key replays; another key is refused) leaves exactly one phase 2 account", async () => {
    const world = await twoStep("ph5");
    await approve(world.attemptId, "ph5");
    expect((await approve(world.attemptId, "ph5")).replayed).toBe(true);
    await expect(approve(world.attemptId, "ph5-other")).rejects.toMatchObject({
      code: "CHALLENGE_ATTEMPT_NOT_REVIEWABLE",
    });
    expect(
      await q("SELECT 1 FROM challenge_phases WHERE challenge_id=$1 AND phase_number=2", [
        world.challengeId,
      ]),
    ).toHaveLength(1);
    expect(
      await q(
        "SELECT 1 FROM challenge_phase_attempts a JOIN challenge_phases p ON p.id=a.challenge_phase_id WHERE p.challenge_id=$1",
        [world.challengeId],
      ),
    ).toHaveLength(2);
  });

  it("PH-6 phase 1 rows stay immutable evidence", async () => {
    const world = await twoStep("ph6");
    const before = await q(
      "SELECT * FROM evaluation_qualifications WHERE challenge_phase_attempt_id=$1",
      [world.attemptId],
    );
    await approve(world.attemptId, "ph6");
    expect(
      await q("SELECT * FROM evaluation_qualifications WHERE challenge_phase_attempt_id=$1", [
        world.attemptId,
      ]),
    ).toEqual(before);
    expect(
      (await q("SELECT status FROM challenge_phase_attempts WHERE id=$1", [world.attemptId]))[0],
    ).toEqual({ status: "PASSED" });
    expect(
      (
        await q("SELECT balance::text AS b FROM trading_accounts WHERE id=$1", [
          world.tradingAccountId,
        ])
      )[0],
    ).toEqual({ b: "106000.00000000" });
  });

  it("PH-7 phase 1 approval creates no Funded case, passes no challenge and cannot approve phase 2", async () => {
    const world = await twoStep("ph7");
    await approve(world.attemptId, "ph7");
    expect(
      await q("SELECT 1 FROM kyc_cases WHERE source_challenge_id=$1", [world.challengeId]),
    ).toHaveLength(0);
    expect((await q("SELECT status FROM challenges WHERE id=$1", [world.challengeId]))[0]).toEqual({
      status: "ACTIVE",
    });
    expect(
      (await q("SELECT state FROM account_lifecycles WHERE id=$1", [world.lifecycleId]))[0],
    ).toEqual({ state: "OPEN" });
    const p2 = (await phaseTwo(world))!;
    await expect(approve(String(p2["attempt_id"]), "ph7-p2")).rejects.toMatchObject({
      code: "CHALLENGE_ATTEMPT_NOT_REVIEWABLE",
    });
  });

  it("PH-8 a review request without a RECONCILED qualification can never be approved for a rolling account", async () => {
    counter += 1;
    const world = await createMappedEvaluation(database, {
      label: `ph8-${counter.toString()}`,
      type: "TWO_STEP",
      at: AT,
    });
    await new RequestPhaseReviewUseCase(persistence, { now: () => AT }).execute({
      attemptId: world.attemptId,
      eligibilitySnapshot: { eligible: true },
    });
    await expect(approve(world.attemptId, "ph8")).rejects.toMatchObject({ code: "STATE_CONFLICT" });
    expect(
      await q("SELECT 1 FROM challenge_phases WHERE challenge_id=$1 AND phase_number=2", [
        world.challengeId,
      ]),
    ).toHaveLength(0);
  });

  it("PH-9 the final pass completes the lifecycle and creates the KYC case; resets are refused for rolling accounts", async () => {
    const world = await twoStep("ph9");
    await approve(world.attemptId, "ph9-1");
    const p2 = (await phaseTwo(world))!;
    const second: MappedEvaluation = {
      ...world,
      attemptId: String(p2["attempt_id"]) as MappedEvaluation["attemptId"],
      tradingAccountId: String(p2["account_id"]) as MappedEvaluation["tradingAccountId"],
    };
    await toReview(second, "106000", "6000", "2000");
    await approve(second.attemptId, "ph9-2");
    expect((await q("SELECT status FROM challenges WHERE id=$1", [world.challengeId]))[0]).toEqual({
      status: "PASSED",
    });
    expect(
      (
        await q(
          "SELECT state,completed_at IS NOT NULL AS done FROM account_lifecycles WHERE id=$1",
          [world.lifecycleId],
        )
      )[0],
    ).toEqual({ state: "COMPLETED", done: true });
    expect(
      await q("SELECT 1 FROM kyc_cases WHERE source_challenge_id=$1", [world.challengeId]),
    ).toHaveLength(1);
    const gate = await withTransaction(database.client.pool, (tx) =>
      gateLifecycleForCommand(tx, second.tradingAccountId, "ENTRY"),
    );
    expect(gate).toMatchObject({ kind: "BLOCKED", reason: "COMPLETED" });
  });

  it("PH-10 resets are refused for a rolling (mapped) failed attempt", async () => {
    counter += 1;
    const world = await createMappedEvaluation(database, {
      label: `ph10-${counter.toString()}`,
      type: "TWO_STEP",
      at: AT,
    });
    await database.client.query(
      "UPDATE challenge_phase_attempts SET status='FAILED',failed_at=$2 WHERE id=$1",
      [world.attemptId, AT],
    );
    await expect(
      persistence.applyAuthorizedReset({
        failedAttemptId: world.attemptId,
        authorizationId: randomUUID(),
        requestFingerprint: "fp",
        appliedAt: AT,
        resetPlan: () => {
          throw new Error("plan must not be built");
        },
      }),
    ).rejects.toMatchObject({
      code: "STATE_CONFLICT",
      message: "Evaluation resets are not available for rolling accounts",
    });
  });

  it("PH-11 terminality is committed before approval refusal and the refusal replays", async () => {
    const world = await twoStep("ph11");
    const deadline = (
      await q("SELECT inactivity_deadline_at AS deadline FROM account_lifecycles WHERE id=$1", [
        world.lifecycleId,
      ])
    )[0]!["deadline"] as Date;
    await setDatabaseRiskClock(database, deadline);
    await expect(approve(world.attemptId, "ph11")).rejects.toMatchObject({
      code: "STATE_CONFLICT",
      message: "A terminal evaluation cannot be approved",
    });
    expect(
      (await q("SELECT state FROM account_lifecycles WHERE id=$1", [world.lifecycleId]))[0],
    ).toEqual({ state: "PERMANENTLY_CLOSED" });
    await expect(approve(world.attemptId, "ph11")).rejects.toMatchObject({
      code: "STATE_CONFLICT",
      message: "A terminal evaluation cannot be approved",
    });
    expect(
      await q("SELECT 1 FROM challenge_phases WHERE challenge_id=$1 AND phase_number=2", [
        world.challengeId,
      ]),
    ).toHaveLength(0);
    await setDatabaseRiskClock(database, AT);
  });

  it("R4 duplicate phase approvals serialize on the lifecycle lock and create one phase 2 account", async () => {
    const world = await twoStep("r4");
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    const holder = withTransaction(database.client.pool, async (tx) => {
      await lockLifecycleAuthority(
        tx,
        { by: "account", tradingAccountId: world.tradingAccountId },
        { subscription: true },
      );
      locked();
      await held;
    });
    await lockTaken;
    const outcomes = [approve(world.attemptId, "r4-a"), approve(world.attemptId, "r4-b")].map((p) =>
      p.then(
        () => "ok",
        (e: { code?: string }) => e.code ?? "error",
      ),
    );
    for (let i = 0; i < 400; i += 1) {
      const n = (
        await q(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type='Lock' AND datname=current_database()",
        )
      )[0]!["n"] as number;
      if (n >= 2) break;
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(
      (
        await q(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type='Lock' AND datname=current_database()",
        )
      )[0]!["n"],
    ).toBeGreaterThanOrEqual(2);
    release();
    await holder;
    expect((await Promise.all(outcomes)).sort()).toEqual(["40001", "ok"]);
    expect(
      await q("SELECT 1 FROM challenge_phases WHERE challenge_id=$1 AND phase_number=2", [
        world.challengeId,
      ]),
    ).toHaveLength(1);
  });
});
