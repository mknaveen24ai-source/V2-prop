import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  adminEvaluationJourneySchema,
  adminPhaseWorkspaceSchema,
  adminReviewDetailSchema,
  adminReviewQueueSchema,
  adminTradeHistoryPageSchema,
  qualificationResolveResultSchema,
} from "@propfirm/contracts/admin-operations";
import type { ChallengePhaseAttemptId } from "@propfirm/contracts/ids";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  queryBalanceFixture,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import { AccountLifecycleReadService } from "../../account-lifecycle/account-lifecycle-read.service.js";
import {
  AdminPhaseHistoryReadService,
  type AdminHistoryAccess,
} from "../application/admin-phase-history-read.service.js";
import {
  RequestChallengeCompletionReviewUseCase,
  SubmitChallengeReviewUseCase,
} from "../application/index.js";
import { DrizzleChallengeLifecyclePersistence } from "./drizzle-challenge-lifecycle.persistence.js";
import { DrizzleChallengeReviewQueryPersistence } from "./drizzle-challenge-review-query.persistence.js";
import {
  createMappedEvaluation,
  reconcileQualificationDuty,
  recordRealizedProfit,
  type MappedEvaluation,
} from "./evaluation-lifecycle-fixtures.js";
import {
  QualificationResolveService,
  type QualificationResolveActor,
} from "./qualification-resolve.service.js";

/**
 * Phase 8 (design 4.2, 5.2): Admin journey/workspace/trade-history reads, versioned review decision
 * and the REVIEW_REQUIRED resolution, against PostgreSQL. Evaluations are built through the real
 * creation, qualification and reconciliation paths (the Phase 6 fixtures).
 */
const AT = new Date("2026-11-02T10:00:00.000Z");
const ADMIN_ID = "41000000-0000-4000-8000-0000000000a1";
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const ALL: AdminHistoryAccess = { accountOperations: true, challengeReview: true, audit: true };

describe("Phase 8 Admin history reads, versioned review and qualification resolution", () => {
  let database: IsolatedTestDatabase;
  let persistence: DrizzleChallengeLifecyclePersistence;
  let completion: RequestChallengeCompletionReviewUseCase;
  let review: SubmitChallengeReviewUseCase;
  let reads: DrizzleChallengeReviewQueryPersistence;
  let history: AdminPhaseHistoryReadService;
  let resolver: QualificationResolveService;
  let counter = 0;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    const clients = { database: database.client } as unknown as RuntimeClients;
    persistence = new DrizzleChallengeLifecyclePersistence(database.client);
    completion = new RequestChallengeCompletionReviewUseCase(persistence, { now: () => AT });
    review = new SubmitChallengeReviewUseCase(
      persistence,
      { now: () => AT },
      { generate: randomUUID },
    );
    reads = new DrizzleChallengeReviewQueryPersistence(database.client);
    history = new AdminPhaseHistoryReadService(clients, new AccountLifecycleReadService(clients));
    resolver = new QualificationResolveService(clients);
    await database.client.query(
      `INSERT INTO admin_identities (id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES ($1,'p8-admin@example.test','p8-admin@example.test','P8 Admin','SUPER_ADMIN','ACTIVE',$2,$2)`,
      [ADMIN_ID, AT],
    );
  }, 90_000);
  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  const q = async (text: string, parameters: unknown[] = []) =>
    (await database.client.query(text, parameters)).rows as Record<string, unknown>[];
  const evaluate = (attemptId: string) => completion.execute(attemptId as ChallengePhaseAttemptId);
  const noAudit: QualificationResolveActor = {
    adminId: ADMIN_ID,
    recordAudit: () => Promise.resolve(),
    recordReplay: () => Promise.resolve(),
  };

  async function twoStepInReview(label: string): Promise<MappedEvaluation> {
    counter += 1;
    const world = await createMappedEvaluation(database, {
      label: `${label}-${counter.toString()}`,
      type: "TWO_STEP",
      at: AT,
    });
    await recordRealizedProfit(database, world, {
      balance: "106000",
      totalNetProfit: "6000",
      highestProfitableDay: "2000",
      at: AT,
    });
    expect((await evaluate(world.attemptId)).type).toBe("QUALIFIED");
    await reconcileQualificationDuty(database, world, { at: AT });
    expect((await evaluate(world.attemptId)).type).toBe("REQUESTED");
    return world;
  }

  async function reviewRequiredWorld(label: string): Promise<MappedEvaluation> {
    counter += 1;
    const world = await createMappedEvaluation(database, {
      label: `${label}-${counter.toString()}`,
      type: "ONE_STEP",
      at: AT,
    });
    await recordRealizedProfit(database, world, {
      balance: "112000",
      totalNetProfit: "12000",
      highestProfitableDay: "4200",
      consistencyPct: "35",
      at: AT,
    });
    await evaluate(world.attemptId);
    await reconcileQualificationDuty(database, world, { at: AT });
    await queryBalanceFixture(
      database,
      world.tradingAccountId,
      "UPDATE trading_accounts SET balance=balance-100,equity_snapshot=equity_snapshot-100 WHERE id=$1",
      [world.tradingAccountId],
    );
    expect(await evaluate(world.attemptId)).toMatchObject({ type: "REVIEW_REQUIRED" });
    return world;
  }

  const reconciliations = async (world: MappedEvaluation) =>
    q(
      `SELECT r.sequence, r.status FROM evaluation_qualification_reconciliations r
         JOIN evaluation_qualifications x ON x.id=r.qualification_id
        WHERE x.challenge_phase_attempt_id=$1 ORDER BY r.sequence`,
      [world.attemptId],
    );
  const fences = async (world: MappedEvaluation) => {
    const row = (
      await q(
        `SELECT x.id AS qualification_id, l.version::text AS lifecycle_version,
                (SELECT max(sequence) FROM evaluation_qualification_reconciliations WHERE qualification_id=x.id) AS sequence
           FROM evaluation_qualifications x JOIN account_lifecycles l ON l.id=x.lifecycle_id
          WHERE x.challenge_phase_attempt_id=$1`,
        [world.attemptId],
      )
    )[0]!;
    return {
      qualificationId: row["qualification_id"] as string,
      expectedLifecycleVersion: row["lifecycle_version"] as string,
      expectedReconciliationSequence: Number(row["sequence"]),
    };
  };

  describe("qualification REVIEW_REQUIRED resolution (design 5.2)", () => {
    it("P8-RES-1..3 stays unresolved while the proof fails, refuses stale fences, then reconciles append-only", async () => {
      const world = await reviewRequiredWorld("res");
      const fence = await fences(world);
      const input = (over: Record<string, unknown> = {}) => ({
        ...fence,
        reason: "Evidence reviewed by operations",
        idempotencyKey: `res-${randomUUID()}`,
        ...over,
      });
      const before = await reconciliations(world);

      // The proof still cannot be reconstructed: nothing is appended and the result says so.
      const first = input();
      const unresolved = await resolver.resolve(
        world.attemptId,
        first,
        first.idempotencyKey,
        noAudit,
      );
      expect(qualificationResolveResultSchema.safeParse(unresolved).error?.issues).toBeUndefined();
      expect(unresolved).toMatchObject({
        appended: false,
        status: "REVIEW_REQUIRED",
        reasonCode: "ATTRIBUTION_INCOHERENT",
        replayed: false,
      });
      expect(unresolved.investigationPath).toMatch(/^\/traders\/.+\/attempts\//);
      expect(await reconciliations(world)).toEqual(before);

      // Stale fences and a foreign qualification are refused before any change.
      for (const [over, code] of [
        [{ expectedLifecycleVersion: "999999" }, "STATE_CONFLICT"],
        [
          { expectedReconciliationSequence: fence.expectedReconciliationSequence + 1 },
          "STATE_CONFLICT",
        ],
        [{ qualificationId: randomUUID() }, "CHALLENGE_QUALIFICATION_NOT_FOUND"],
      ] as const) {
        const body = input(over);
        await expect(
          resolver.resolve(world.attemptId, body, body.idempotencyKey, noAudit),
        ).rejects.toMatchObject({ code });
      }
      expect(await reconciliations(world)).toEqual(before);

      // Repair the durable evidence; the same proof now holds and one RECONCILED row is appended.
      await queryBalanceFixture(
        database,
        world.tradingAccountId,
        "UPDATE trading_accounts SET balance=balance+100,equity_snapshot=equity_snapshot+100 WHERE id=$1",
        [world.tradingAccountId],
      );
      const fresh = await fences(world);
      const body = input({ ...fresh });
      const resolved = await resolver.resolve(world.attemptId, body, body.idempotencyKey, noAudit);
      expect(qualificationResolveResultSchema.safeParse(resolved).error?.issues).toBeUndefined();
      expect(resolved).toMatchObject({
        appended: true,
        status: "RECONCILED",
        sequence: fresh.expectedReconciliationSequence + 1,
        investigationPath: null,
        replayed: false,
      });
      expect(resolved.preLiquidationBalance).toMatch(/^\d+\.\d{8}$/);
      const after = await reconciliations(world);
      expect(after.slice(0, before.length)).toEqual(before);
      expect(after).toHaveLength(before.length + 1);

      // Replay returns the stored result; another body under the key conflicts; a settled row refuses.
      expect(
        await resolver.resolve(world.attemptId, body, body.idempotencyKey, noAudit),
      ).toMatchObject({ replayed: true, sequence: resolved.sequence });
      await expect(
        resolver.resolve(
          world.attemptId,
          { ...body, reason: "Another reason" },
          body.idempotencyKey,
          noAudit,
        ),
      ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
      const again = input({
        expectedReconciliationSequence: resolved.sequence,
        expectedLifecycleVersion: resolved.lifecycleVersion,
      });
      await expect(
        resolver.resolve(world.attemptId, again, again.idempotencyKey, noAudit),
      ).rejects.toMatchObject({ code: "CHALLENGE_QUALIFICATION_NOT_REVIEW_REQUIRED" });
      expect(await reconciliations(world)).toHaveLength(after.length);

      // Resolution never approves, advances or grants anything: ordinary review is merely enabled.
      expect(
        (await q("SELECT status FROM challenge_phase_attempts WHERE id=$1", [world.attemptId]))[0],
      ).toEqual({ status: "ACTIVE" });
      expect((await evaluate(world.attemptId)).type).toBe("REQUESTED");
    });

    it("P8-RES-4 a failure inside the shared transaction leaves claim, audit and reconciliation unchanged", async () => {
      const world = await reviewRequiredWorld("resroll");
      const fence = await fences(world);
      const before = await reconciliations(world);
      const key = `res-${randomUUID()}`;
      const failing: QualificationResolveActor = {
        ...noAudit,
        recordAudit: () => Promise.reject(new Error("FORCED_ROLLBACK")),
      };
      await expect(
        resolver.resolve(
          world.attemptId,
          { ...fence, reason: "Evidence reviewed", idempotencyKey: key },
          key,
          failing,
        ),
      ).rejects.toThrow("FORCED_ROLLBACK");
      expect(await reconciliations(world)).toEqual(before);
      expect(
        await q(
          "SELECT 1 FROM idempotency_records WHERE scope='QUALIFICATION_RESOLVE' AND idempotency_key=$1",
          [`${ADMIN_ID}:${key}`],
        ),
      ).toHaveLength(0);
    });
  });

  describe("versioned review decision and queue (design 4.2)", () => {
    it("P8-REV-1 queue filters, new fields and the detail version evidence satisfy the contract", async () => {
      const world = await twoStepInReview("revq");
      const queue = await reads.listAdminChallengeReviews({
        status: "PENDING_ADMIN_REVIEW",
        plan: "TWO_STEP",
        phaseNumber: 1,
        challengeId: world.challengeId,
        limit: 25,
        offset: 0,
      });
      expect(adminReviewQueueSchema.safeParse(queue).error?.issues).toBeUndefined();
      expect(queue.items).toHaveLength(1);
      expect(queue.items[0]).toMatchObject({
        attemptId: world.attemptId,
        phaseNumber: 1,
        attemptNumber: 1,
        tradingAccountId: world.tradingAccountId,
        qualificationStatus: "RECONCILED",
      });
      for (const filter of [
        { phaseNumber: 2 },
        { plan: "ONE_STEP" as const },
        { traderId: randomUUID() },
        { status: "PASSED" as const },
      ])
        expect(
          (
            await reads.listAdminChallengeReviews({
              challengeId: world.challengeId,
              limit: 25,
              offset: 0,
              ...filter,
            })
          ).items,
        ).toHaveLength(0);
      const detail = await reads.getAdminChallengeReviewDetail(world.attemptId);
      expect(adminReviewDetailSchema.safeParse(detail).error?.issues).toBeUndefined();
      expect(detail.version).toMatch(/^\d+$/);
      expect(detail.lifecycleVersion).toMatch(/^\d+$/);
      expect(detail.eligibilitySnapshot["sourceVersions.challenge"]).toEqual(expect.any(String));
    });

    it("P8-REV-2..4 a stale attempt, lifecycle or phase fence is refused before any change; the key stays reusable", async () => {
      const world = await twoStepInReview("revfence");
      const detail = await reads.getAdminChallengeReviewDetail(world.attemptId);
      const key = randomUUID();
      const decide = (over: Record<string, unknown>, idempotencyKey = key, withExpected = true) =>
        review.execute({
          attemptId: world.attemptId,
          adminId: ADMIN_ID,
          decision: "APPROVE",
          reason: "Phase 1 verified",
          idempotencyKey,
          requireFenceForMapped: true,
          ...(withExpected
            ? {
                expected: {
                  attemptVersion: detail.version,
                  phaseNumber: 1,
                  lifecycleVersion: detail.lifecycleVersion!,
                  ...over,
                },
              }
            : {}),
        });
      const attempt = () =>
        q("SELECT status, version::text AS version FROM challenge_phase_attempts WHERE id=$1", [
          world.attemptId,
        ]);
      const reviews = () =>
        q("SELECT 1 FROM challenge_reviews WHERE challenge_phase_attempt_id=$1", [world.attemptId]);
      const start = (await attempt())[0];

      await expect(decide({ attemptVersion: "999999" })).rejects.toMatchObject({
        code: "STATE_CONFLICT",
      });
      await expect(decide({ lifecycleVersion: "999999" })).rejects.toMatchObject({
        code: "STATE_CONFLICT",
      });
      // A phase-1 reviewer can never advance phase 2.
      await expect(decide({ phaseNumber: 2 })).rejects.toMatchObject({ code: "STATE_CONFLICT" });
      // A lifecycle-mapped attempt refuses an unversioned HTTP decision.
      await expect(decide({}, key, false)).rejects.toMatchObject({ code: "STATE_CONFLICT" });
      expect((await attempt())[0]).toEqual(start);
      expect(await reviews()).toHaveLength(0);

      // The same key with the exact versions now succeeds, replays, and a changed fence conflicts.
      const approved = await decide({});
      expect(approved).toMatchObject({ decision: "APPROVE", replayed: false });
      expect(await reviews()).toHaveLength(1);
      expect(await decide({})).toMatchObject({ replayed: true });
      await expect(decide({ phaseNumber: 2 })).rejects.toMatchObject({
        code: "IDEMPOTENCY_CONFLICT",
      });
      expect(await reviews()).toHaveLength(1);
    });
  });

  describe("journey, workspace and trade history (design 4.2)", () => {
    async function seedTrades(world: MappedEvaluation) {
      const base = new Date("2026-11-02T10:05:00.000Z").getTime();
      const trades: {
        id: string;
        symbol: string;
        side: "BUY" | "SELL";
        reason: string;
        pnl: string | null;
        closedAt: Date;
      }[] = [];
      const defs = [
        {
          symbol: "EURUSD",
          side: "BUY" as const,
          type: "CLOSE",
          reason: "MANUAL",
          pnl: "-125.50000000",
        },
        {
          symbol: "EURUSD",
          side: "SELL" as const,
          type: "SL",
          reason: "STOP_LOSS",
          pnl: "40.25000000",
        },
        { symbol: "GBPUSD", side: "BUY" as const, type: "CLOSE", reason: "MANUAL", pnl: null },
      ];
      for (const [index, def] of defs.entries()) {
        const id = randomUUID();
        const openedAt = new Date(base + index * 60_000);
        const closedAt = new Date(openedAt.getTime() + 30_000);
        await q(
          `INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,closed_at,status,version)
           VALUES($1,$2,$3,$4,1,0,1.1,$5,$6,'CLOSED',0)`,
          [id, world.tradingAccountId, def.symbol, def.side, openedAt, closedAt],
        );
        await q(
          `INSERT INTO trade_executions(id,trading_account_id,position_id,execution_type,symbol,side,volume,execution_price,required_margin,executed_at,created_at)
           VALUES($1,$2,$3,'OPEN',$4,$5,1,1.1,1000,$6,$6)`,
          [randomUUID(), world.tradingAccountId, id, def.symbol, def.side, openedAt],
        );
        await q(
          `INSERT INTO trade_executions(id,trading_account_id,position_id,execution_type,close_reason,symbol,side,volume,spread_markup_points,slippage_points,execution_price,commission,swap,gross_realized_pnl,net_realized_pnl,executed_at,created_at)
           VALUES($1,$2,$3,$4,$5,$6,$7,1,0,0,1.2,0,0,$8,$8,$9,$9)`,
          [
            randomUUID(),
            world.tradingAccountId,
            id,
            def.type,
            def.reason,
            def.symbol,
            def.side === "BUY" ? "SELL" : "BUY",
            def.pnl,
            closedAt,
          ],
        );
        trades.push({
          id,
          symbol: def.symbol,
          side: def.side,
          reason: def.reason,
          pnl: def.pnl,
          closedAt,
        });
      }
      await q(
        `INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version)
         VALUES($1,$2,'USDJPY','BUY',1,1,150,$3,'OPEN',0)`,
        [randomUUID(), world.tradingAccountId, new Date(base + 600_000)],
      );
      return trades;
    }

    it("P8-HIST-1/2 journey and workspace are contract-valid, tuple-validated and access-gated", async () => {
      const world = await twoStepInReview("journey");
      const journey = await history.journey(world.userId, world.challengeId, ALL);
      expect(adminEvaluationJourneySchema.safeParse(journey).error?.issues).toBeUndefined();
      expect(journey).toMatchObject({ plan: "TWO_STEP", totalPhases: 2, currentPhaseNumber: 1 });
      const presentNumbers = journey.phases.map((phase) => phase.phaseNumber);
      expect([...presentNumbers, ...journey.notStartedPhaseNumbers].sort()).toEqual([1, 2]);
      const phase1 = journey.phases.find((phase) => phase.phaseNumber === 1)!;
      expect(phase1.attempts).toHaveLength(1);
      expect(phase1.attempts[0]).toMatchObject({ attemptId: world.attemptId, historical: false });
      expect(phase1.attempts[0]!.qualification).toMatchObject({ status: "RECONCILED" });

      const narrow = await history.journey(world.userId, world.challengeId, {
        accountOperations: false,
        challengeReview: false,
        audit: false,
      });
      expect(narrow.sectionAccess).toMatchObject({
        SUMMARY: "AVAILABLE",
        TRADES: "FORBIDDEN",
        REVIEW: "FORBIDDEN",
        AUDIT: "FORBIDDEN",
      });
      expect(narrow.phases[0]!.attempts[0]!.qualification).toBeNull();

      await expect(history.journey(randomUUID(), world.challengeId, ALL)).rejects.toMatchObject({
        code: "CHALLENGE_NOT_FOUND",
      });

      const tuple = {
        traderId: world.userId,
        challengeId: world.challengeId,
        phaseNumber: 1,
        attemptId: world.attemptId,
      };
      const workspace = await history.workspace(tuple, ALL);
      expect(adminPhaseWorkspaceSchema.safeParse(workspace).error?.issues).toBeUndefined();
      expect(workspace).toMatchObject({
        historical: false,
        attemptStatus: "PENDING_ADMIN_REVIEW",
        approvalConsequence: "ADVANCE_TO_NEXT_PHASE",
        header: { attemptId: world.attemptId, tradingAccountId: world.tradingAccountId },
      });
      // The lifecycle projection is API-A's: any contract-valid discriminator passes through.
      expect(workspace.lifecycle).not.toBeNull();
      expect(["ROLLING", "UNAVAILABLE"]).toContain(workspace.lifecycle?.model);
      expect(workspace.summary?.balance).toBe("106000.00000000");
      expect(workspace.review?.eligibilitySnapshot["totalNetProfit"]).toBe("6000.00000000");

      const gated = await history.workspace(tuple, {
        accountOperations: false,
        challengeReview: false,
        audit: false,
      });
      expect(gated).toMatchObject({
        summary: null,
        lifecycle: null,
        qualification: null,
        review: null,
        approvalConsequence: null,
      });
      expect(gated.sectionAccess).toMatchObject({
        TRADES: "FORBIDDEN",
        QUALIFICATION: "FORBIDDEN",
      });

      // Wrong phase, wrong attempt and another trader's tuple are all absent.
      await expect(history.workspace({ ...tuple, phaseNumber: 2 }, ALL)).rejects.toMatchObject({
        code: "CHALLENGE_ATTEMPT_NOT_FOUND",
      });
      await expect(
        history.workspace({ ...tuple, attemptId: randomUUID() }, ALL),
      ).rejects.toMatchObject({ code: "CHALLENGE_ATTEMPT_NOT_FOUND" });
      await expect(
        history.workspace({ ...tuple, traderId: randomUUID() }, ALL),
      ).rejects.toMatchObject({ code: "CHALLENGE_NOT_FOUND" });
    });

    it("P8-HIST-3 trade history pages by timestamp+ID cursor, keeps negatives and nulls, and filters", async () => {
      const world = await twoStepInReview("trades");
      const trades = await seedTrades(world);
      const page1 = await history.accountTradeHistory(world.tradingAccountId, { limit: 2 });
      expect(adminTradeHistoryPageSchema.safeParse(page1).error?.issues).toBeUndefined();
      expect(page1.pagination.hasMore).toBe(true);
      expect(page1.pagination.nextCursor).not.toBeNull();
      expect(page1.scope).toMatchObject({ kind: "ACCOUNT", accountId: world.tradingAccountId });
      expect(page1.adoption.model).toBe("ROLLING");
      // Newest first: the open USDJPY position, then the last closed trade.
      expect(page1.trades[0]).toMatchObject({
        symbol: "USDJPY",
        positionStatus: "OPEN",
        closedAt: null,
      });
      expect(page1.trades[0]!.scope).toMatchObject({
        challengeId: world.challengeId,
        phaseNumber: 1,
        attemptId: world.attemptId,
      });
      const page2 = await history.accountTradeHistory(world.tradingAccountId, {
        limit: 2,
        cursor: page1.pagination.nextCursor!,
      });
      const seen = [...page1.trades, ...page2.trades].map((trade) => trade.tradeId);
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen).toHaveLength(4);
      expect(page2.pagination).toMatchObject({ hasMore: false, nextCursor: null });

      const closed = await history.accountTradeHistory(world.tradingAccountId, {
        positionStatus: "CLOSED",
        limit: 50,
      });
      expect(closed.trades.map((trade) => trade.tradeId)).toEqual(
        [...trades].reverse().map((trade) => trade.id),
      );
      const byId = new Map(closed.trades.map((trade) => [trade.tradeId, trade]));
      expect(byId.get(trades[0]!.id)).toMatchObject({
        netRealizedPnl: "-125.50000000",
        closeReason: "MANUAL",
      });
      expect(byId.get(trades[2]!.id)).toMatchObject({
        netRealizedPnl: null,
        grossRealizedPnl: null,
      });
      expect(
        byId.get(trades[1]!.id)?.executions.map((execution) => execution.executionType),
      ).toEqual(["OPEN", "SL"]);

      const filtered = async (query: Record<string, unknown>) =>
        (
          await history.accountTradeHistory(world.tradingAccountId, { limit: 50, ...query })
        ).trades.map((trade) => trade.tradeId);
      expect(await filtered({ symbol: "GBPUSD" })).toEqual([trades[2]!.id]);
      expect(await filtered({ side: "SELL", positionStatus: "CLOSED" })).toEqual([trades[1]!.id]);
      expect(await filtered({ closeReason: "STOP_LOSS" })).toEqual([trades[1]!.id]);
      expect(await filtered({ executionType: "SL" })).toEqual([trades[1]!.id]);
      expect(
        await filtered({
          from: trades[1]!.closedAt.toISOString(),
          to: trades[1]!.closedAt.toISOString(),
        }),
      ).toEqual([trades[1]!.id]);
      expect(await filtered({ attemptId: randomUUID() })).toEqual([]);
      expect(await filtered({ phaseNumber: 2 })).toEqual([]);
      expect(await filtered({ plan: "ONE_STEP" })).toEqual([]);

      const traderPage = await history.traderTradeHistory(world.userId, {
        limit: 50,
        positionStatus: "CLOSED",
      });
      expect(traderPage.scope).toMatchObject({ kind: "TRADER", traderId: world.userId });
      expect(traderPage.trades).toHaveLength(3);
      // Another trader sees none of it; an unknown trader or account is absent.
      const other = await twoStepInReview("trades-other");
      expect((await history.traderTradeHistory(other.userId, { limit: 50 })).trades).toHaveLength(
        0,
      );
      await expect(history.traderTradeHistory(randomUUID(), { limit: 50 })).rejects.toMatchObject({
        code: "USER_NOT_FOUND",
      });
      await expect(history.accountTradeHistory(randomUUID(), { limit: 50 })).rejects.toMatchObject({
        code: "TRADING_ACCOUNT_NOT_FOUND",
      });
      await expect(
        history.accountTradeHistory(world.tradingAccountId, { cursor: "not-a-cursor" }),
      ).rejects.toMatchObject({ code: "VALIDATION_CURSOR_INVALID" });
    });
  });
});
