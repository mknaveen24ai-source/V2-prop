import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterEach, afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { deployRollingCatalog } from "../commerce/testing/payment-test-database.js";
import { createCompetitionSchema } from "./competition.schemas.js";
import { CompetitionFreeChallengeService } from "./competition-free-challenge.service.js";
import { CompetitionService } from "./competition.service.js";
import type { CompetitionServiceError } from "./competition.service.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../packages/database/src/migrations", import.meta.url),
);
const NOW = new Date("2026-09-24T12:00:00.000Z");

describe("Competition registration authority", () => {
  let database: IsolatedTestDatabase;
  let service: CompetitionService;
  let adminId: string;
  let scopedAdminId: string;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
    // The deployed catalog (P0-7): production never sells or awards from the pre-flip 9..99 rows.
    await deployRollingCatalog(database);
    service = new CompetitionService({ database: database.client } as RuntimeClients);
    adminId = randomUUID();
    scopedAdminId = randomUUID();
    await database.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,token_version,
          two_factor_enabled,created_at,updated_at,version)
       VALUES ($1,$2,$2,'Competition Admin','SUPER_ADMIN','ACTIVE',1,true,$4,$4,0),
              ($3,$5,$5,'Scoped Competition Admin','ADMIN','ACTIVE',1,true,$4,$4,0)`,
      [
        adminId,
        `${adminId}@admin.example.test`,
        scopedAdminId,
        NOW,
        `${scopedAdminId}@admin.example.test`,
      ],
    );
  }, 30_000);

  afterEach(async () => {
    // Every committed production provisioning/replacement uses the same anchor policy.
    const incomplete = await database.client.query(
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
  });

  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
    }
  }, 30_000);

  async function user(number: number): Promise<string> {
    const id = randomUUID();
    const email = `competition-${number}@example.test`;
    const created = new Date(NOW.getTime() - 7 * 86_400_000);
    await database.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,email_verified_at,status,
          token_version,created_at,updated_at,version)
       VALUES ($1,$2,$3,$3,$4,'ACTIVE',1,$4,$4,0)`,
      [id, number, email, created],
    );
    await database.client.query(
      `INSERT INTO trader_profiles
         (user_id,first_name,last_name,country_code,marketing_consent,terms_accepted_at,
          privacy_accepted_at,risk_disclosure_accepted_at,created_at,updated_at)
       VALUES ($1,'Competition','Tester','GB',false,$2,$2,$2,$2,$2)`,
      [id, created],
    );
    return id;
  }

  function adminContext(requestId: string) {
    return Object.freeze({
      adminId,
      actorRole: "SUPER_ADMIN" as const,
      requestId,
      correlationId: null,
    });
  }

  function scopedAdminContext(requestId: string) {
    return Object.freeze({
      adminId: scopedAdminId,
      actorRole: "ADMIN" as const,
      requestId,
      correlationId: null,
    });
  }

  function createInput() {
    return createCompetitionSchema.parse({
      slug: `capacity-${randomUUID()}`,
      title: "Capacity race competition",
      description: "An isolated competition registration and capacity test.",
      startMode: "FIXED_SCHEDULE",
      registrationOpensAt: new Date(NOW.getTime() - 60_000),
      registrationClosesAt: new Date(NOW.getTime() + 3_600_000),
      scheduledStartAt: new Date(NOW.getTime() + 7_200_000),
      participantThreshold: null,
      durationSeconds: 3_600,
      maxRealParticipants: 2,
      eligibility: {
        excludedCountries: [],
        minimumAccountAgeDays: 0,
        requireKycAtEntry: false,
      },
      ruleSnapshot: {
        schema: "PROP_VENTURAS_COMPETITION_RULES",
        version: 1,
        startingBalance: "100000",
        currency: "USD",
        leverageByAssetClass: { FOREX: "30", METAL: "10", INDEX: "10" },
        allowedSymbols: ["EURUSD", "XAUUSD"],
        maxOpenPositions: 5,
        maxLotSize: "2",
        hedgingAllowed: false,
        ranking: {
          method: "PROFIT_PERCENT",
          version: 1,
          liveBasis: "EQUITY",
          finalBasis: "SETTLED_BALANCE",
          tieBreakers: [
            "LOWER_MAX_DRAWDOWN",
            "EARLIER_SCORE_REACHED",
            "EARLIER_REGISTRATION",
            "ENTRY_PUBLIC_ID",
          ],
        },
        risk: {
          maxDailyLossPercent: "5",
          maxDrawdownPercent: "10",
          dailyReference: "BROKER_DAY_START_BALANCE",
          maximumDrawdownReference: "STARTING_BALANCE",
          consequence: "DISQUALIFY",
        },
        endPolicy: { positionHandling: "FORCE_CLOSE", stalePricePolicy: "HOLD_FINALIZATION" },
      },
      rewards: [],
    });
  }

  it("serializes the last slot, replays registration, and isolates simulated accounts", async () => {
    const first = await user(101);
    const second = await user(102);
    const third = await user(103);
    const input = createInput();
    const competition = await service.create(input, adminContext("competition-capacity-test"), NOW);
    await service.openRegistration(
      competition.id,
      {
        reason: "Open test registration",
        confirmation: "OPEN REGISTRATION",
        idempotencyKey: randomUUID(),
      },
      scopedAdminContext("competition-open-test"),
      NOW,
    );
    const competitionId = competition.id;
    const openingAudit = await database.client.query<{
      actor_type: string;
      actor_id: string;
    }>(
      `SELECT actor_type,actor_id FROM competition_audit_events
        WHERE competition_id=$1 AND event_type='REGISTRATION_OPENED'`,
      [competitionId],
    );
    expect(openingAudit.rows).toEqual([{ actor_type: "ADMIN", actor_id: scopedAdminId }]);
    await expect(
      service.update(
        competitionId,
        { title: "Forbidden scoped edit", changeSummary: "Attempt post-open scoped edit" },
        scopedAdminContext("competition-scoped-edit"),
        NOW,
      ),
    ).rejects.toMatchObject({ code: "COMPETITION_CONFIGURATION_LOCKED" });
    const key = randomUUID();
    const firstEntry = await service.join(first, competitionId, key, NOW);
    const replay = await service.join(first, competitionId, key, NOW);
    expect(replay["id"]).toBe(firstEntry["id"]);
    await expect(service.join(first, competitionId, randomUUID(), NOW)).rejects.toMatchObject({
      code: "COMPETITION_ALREADY_JOINED",
    } satisfies Partial<CompetitionServiceError>);

    const race = await Promise.allSettled([
      service.join(second, competitionId, randomUUID(), NOW),
      service.join(third, competitionId, randomUUID(), NOW),
    ]);
    expect(race.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(race.filter((result) => result.status === "rejected")).toHaveLength(1);
    const rejected = race.find((result) => result.status === "rejected");
    expect(rejected?.status === "rejected" ? rejected.reason : null).toMatchObject({
      code: "COMPETITION_CAPACITY_REACHED",
    });
    const authority = await database.client.query<{
      real_count: number;
      account_count: number;
      wrong_purpose: number;
      wrong_balance: number;
      challenge_count: number;
      funded_count: number;
    }>(
      `SELECT c.real_participant_count AS real_count,
              (SELECT count(*)::integer FROM competition_entries e
                WHERE e.competition_id=c.id AND e.participant_type='REAL') AS account_count,
              (SELECT count(*)::integer FROM competition_entries e
                JOIN trading_accounts a ON a.id=e.trading_account_id
                WHERE e.competition_id=c.id AND a.purpose<>'COMPETITION') AS wrong_purpose,
              (SELECT count(*)::integer FROM competition_entries e
                JOIN trading_accounts a ON a.id=e.trading_account_id
                WHERE e.competition_id=c.id
                  AND (a.balance<>100000 OR a.equity_snapshot<>100000 OR a.status<>'PENDING')) AS wrong_balance,
              (SELECT count(*)::integer FROM challenges) AS challenge_count,
              (SELECT count(*)::integer FROM funded_accounts) AS funded_count
         FROM competitions c WHERE c.id=$1`,
      [competitionId],
    );
    expect(authority.rows[0]).toEqual({
      real_count: 2,
      account_count: 2,
      wrong_purpose: 0,
      wrong_balance: 0,
      challenge_count: 0,
      funded_count: 0,
    });

    const testEntry = await service.createTestParticipant(
      competitionId,
      {
        userId: first,
        participantType: "TEST",
        publicAlias: "Capacity test bot",
        reason: "Verify non-real participant isolation",
        confirmation: "CREATE TEST PARTICIPANT",
        idempotencyKey: randomUUID(),
      },
      adminContext("competition-test-participant"),
      NOW,
    );
    expect(testEntry["participantType"]).toBe("TEST");
    const isolation = await database.client.query<{
      real_count: number;
      test_count: number;
      test_rank_count: number;
    }>(
      `SELECT c.real_participant_count AS real_count,
              (SELECT count(*)::integer FROM competition_entries e
                WHERE e.competition_id=c.id AND e.participant_type='TEST') AS test_count,
              (SELECT count(*)::integer FROM competition_rank_projections rank
                JOIN competition_entries e ON e.id=rank.entry_id
                WHERE e.competition_id=c.id AND e.participant_type='TEST') AS test_rank_count
         FROM competitions c WHERE c.id=$1`,
      [competitionId],
    );
    expect(isolation.rows[0]).toEqual({ real_count: 2, test_count: 1, test_rank_count: 0 });

    const realEntries = await database.client.query<{ id: string }>(
      `SELECT id FROM competition_entries
        WHERE competition_id=$1 AND participant_type='REAL'
        ORDER BY registration_sequence`,
      [competitionId],
    );
    expect(realEntries.rows).toHaveLength(2);
    for (const [index, ranked] of realEntries.rows.entries()) {
      if (ranked === undefined) throw new Error("Missing ranked entry");
      await database.client.query(
        `INSERT INTO competition_rank_projections
           (competition_id,entry_id,participant_type,rank,prize_rank,score,profit_percent,
            net_pnl,maximum_drawdown_percent,prize_eligible,is_final,rank_version,calculated_at)
         VALUES ($1,$2,'REAL',$3,$3,0,0,0,0,true,false,1,$4)`,
        [competitionId, ranked.id, index + 1, NOW],
      );
    }
    await database.client.query(`UPDATE competitions SET rank_version=1 WHERE id=$1`, [
      competitionId,
    ]);
    const firstPage = await service.leaderboard(competitionId, { limit: 1, afterRank: 0 });
    const secondPage = await service.leaderboard(competitionId, { limit: 1, afterRank: 1 });
    expect(firstPage.entries).toHaveLength(1);
    expect(secondPage.entries).toHaveLength(1);
    expect(firstPage.entries[0]?.publicEntryId).not.toBe(secondPage.entries[0]?.publicEntryId);
    expect(firstPage.final).toBe(false);
    const aroundMe = await service.leaderboardAroundMe(competitionId, first);
    expect(aroundMe.ownRank).toBe(1);
    expect(aroundMe.entries).toHaveLength(2);
    expect(
      aroundMe.entries.every((item) => item.publicEntryId !== testEntry["publicEntryId"]),
    ).toBe(true);
    const health = await service.operationsHealth(competitionId, new Date(NOW.getTime() + 10_000));
    expect(health.rankLagSeconds).toBe(10);
    expect(health.unsettledRealEntries).toBe(2);
    expect(health.openCriticalIssues).toBe(0);
    expect(health.unpublishedEvents).toBeGreaterThan(0);

    await service.update(
      competitionId,
      {
        ruleSnapshot: { ...input.ruleSnapshot, version: 2, maxOpenPositions: 4 },
        changeSummary: "Reduce maximum open positions before start",
      },
      adminContext("competition-rule-version"),
      NOW,
    );
    const versioning = await database.client.query<{
      historical_versions: number;
      current_accounts: number;
      current_entries: number;
    }>(
      `SELECT
         (SELECT count(*)::integer FROM competition_rule_versions
           WHERE competition_id=$1) AS historical_versions,
         (SELECT count(*)::integer FROM trading_accounts account
           JOIN competition_entries entry ON entry.trading_account_id=account.id
           WHERE entry.competition_id=$1 AND account.rule_snapshot_version=2) AS current_accounts,
         (SELECT count(*)::integer FROM competition_entries
           WHERE competition_id=$1 AND rule_version=2) AS current_entries`,
      [competitionId],
    );
    expect(versioning.rows[0]).toEqual({
      historical_versions: 2,
      current_accounts: 3,
      current_entries: 3,
    });
    await database.client.query(
      `UPDATE competitions SET status='ACTIVE',starts_at=$2,ends_at=$3 WHERE id=$1`,
      [competitionId, NOW, new Date(NOW.getTime() + 3_600_000)],
    );
    await expect(
      service.update(
        competitionId,
        { title: "Forbidden active edit", changeSummary: "Attempt active edit" },
        adminContext("competition-active-edit"),
        NOW,
      ),
    ).rejects.toMatchObject({ code: "COMPETITION_CONFIGURATION_LOCKED" });

    const unlimited = await service.create(
      { ...input, slug: `unlimited-${randomUUID()}`, maxRealParticipants: null },
      adminContext("competition-unlimited-test"),
      NOW,
    );
    await service.openRegistration(
      unlimited.id,
      {
        reason: "Open unlimited registration",
        confirmation: "OPEN REGISTRATION",
        idempotencyKey: randomUUID(),
      },
      adminContext("competition-unlimited-open"),
      NOW,
    );
    await service.join(await user(104), unlimited.id, randomUUID(), NOW);
    await service.join(await user(105), unlimited.id, randomUUID(), NOW);
    const unlimitedDetail = await service.detail(unlimited.id);
    expect(unlimitedDetail.capacity).toEqual({ maximum: null, registered: 2, remaining: null });
  });
  it("enforces lifecycle guards and deduplicates disqualification, correction and operation requests", async () => {
    const competition = await service.create(
      { ...createInput(), slug: `governance-${randomUUID()}` },
      adminContext("governance-create"),
      NOW,
    );
    for (const action of [
      "START",
      "END",
      "FINALIZE",
      "REBUILD_RANKING",
      "FULFILL_REWARDS",
      "RECONCILE",
    ] as const) {
      const confirmations = {
        START: "START COMPETITION",
        END: "END COMPETITION",
        FINALIZE: "FINALIZE COMPETITION",
        REBUILD_RANKING: "REBUILD RANKING",
        FULFILL_REWARDS: "FULFILL REWARDS",
        RECONCILE: "RECONCILE COMPETITION",
      };
      await expect(
        service.enqueueAction(
          competition.id,
          action,
          {
            reason: "Verify lifecycle guards",
            confirmation: confirmations[action],
            idempotencyKey: randomUUID(),
          },
          adminContext("state-guard"),
          NOW,
        ),
      ).rejects.toMatchObject({ code: "COMPETITION_STATE_CONFLICT" });
    }
    await service.openRegistration(
      competition.id,
      {
        reason: "Open governance fixture",
        confirmation: "OPEN REGISTRATION",
        idempotencyKey: randomUUID(),
      },
      adminContext("open"),
      NOW,
    );
    const participant = await user(106);
    await service.join(participant, competition.id, randomUUID(), NOW);
    const entries = await service.participants(competition.id);
    expect(entries).toHaveLength(1);
    const entryId = entries[0]?.["id"];
    if (typeof entryId !== "string") throw new Error("Missing participant");
    await database.client.query(
      "UPDATE competitions SET status='ACTIVE',starts_at=$2,ends_at=$3 WHERE id=$1",
      [competition.id, NOW, new Date(NOW.getTime() + 3600000)],
    );
    const dq = {
      reason: "Corroborated policy evidence",
      ruleCode: "RISK_POLICY",
      evidence: { reference: "reviewed-evidence" },
      confirmation: "DISQUALIFY ENTRY" as const,
      idempotencyKey: randomUUID(),
    };
    const results = await Promise.all([
      service.disqualify(competition.id, entryId, dq, adminContext("dq"), NOW),
      service.disqualify(competition.id, entryId, dq, adminContext("dq"), NOW),
    ]);
    expect(results[0]).toEqual(results[1]);
    expect(results[0]).toMatchObject({ status: "DISQUALIFIED" });
    expect(
      (
        await database.client.query(
          "SELECT id FROM competition_disqualifications WHERE entry_id=$1",
          [entryId],
        )
      ).rows,
    ).toHaveLength(1);
    const correction = {
      correctionType: "DQ_REVERSAL" as const,
      correctedBalance: "100000.00000000",
      correctedEquity: "100000.00000000",
      correctedMaximumDrawdownPercent: "0.00000000",
      reason: "Evidence review cleared trader",
      impactAssessment: "Ranking must be rebuilt",
      confirmation: "APPLY RANK CORRECTION" as const,
      idempotencyKey: randomUUID(),
    };
    await expect(
      service.correct(competition.id, entryId, correction, adminContext("correct"), NOW),
    ).rejects.toMatchObject({ code: "COMPETITION_CORRECTION_WINDOW_CLOSED" });
    await database.client.query("UPDATE competitions SET status='ENDED' WHERE id=$1", [
      competition.id,
    ]);
    const corrected = await service.correct(
      competition.id,
      entryId,
      correction,
      adminContext("correct"),
      NOW,
    );
    await service.correct(competition.id, entryId, correction, adminContext("correct"), NOW);
    expect(corrected).toMatchObject({ status: "ENDED" });
    expect(
      (
        await database.client.query("SELECT id FROM competition_corrections WHERE entry_id=$1", [
          entryId,
        ])
      ).rows,
    ).toHaveLength(1);
    const action = {
      reason: "Finalize reviewed ranking",
      confirmation: "FINALIZE COMPETITION",
      idempotencyKey: randomUUID(),
    };
    const operations = await Promise.all([
      service.enqueueAction(competition.id, "FINALIZE", action, adminContext("finalize"), NOW),
      service.enqueueAction(competition.id, "FINALIZE", action, adminContext("finalize"), NOW),
    ]);
    expect(operations[0]?.operationId).toEqual(operations[1]?.operationId);
    await database.client.query("UPDATE competitions SET status='COMPLETED' WHERE id=$1", [
      competition.id,
    ]);
    await expect(
      service.correct(
        competition.id,
        entryId,
        { ...correction, idempotencyKey: randomUUID() },
        adminContext("late-correction"),
        NOW,
      ),
    ).rejects.toMatchObject({ code: "COMPETITION_CORRECTION_WINDOW_CLOSED" });
  });
  it("provisions and replays a free competition award using the canonical current weekly product", async () => {
    const current = (
      await database.client.query<{ id: string }>(
        "SELECT id FROM challenge_products WHERE billing_kind='WEEKLY' AND challenge_type='ONE_STEP' AND status='ACTIVE' AND account_size=10000",
        [],
      )
    ).rows[0]!;
    const competition = await service.create(
      {
        ...createInput(),
        slug: `weekly-award-${randomUUID()}`,
        rewards: [
          {
            placementFrom: 1,
            placementTo: 1,
            rewardType: "FREE_CHALLENGE",
            config: { challengeProductId: current.id },
          },
        ],
      },
      adminContext("weekly-award-create"),
      NOW,
    );
    await service.openRegistration(
      competition.id,
      {
        reason: "Open synthetic award competition",
        confirmation: "OPEN REGISTRATION",
        idempotencyKey: randomUUID(),
      },
      adminContext("weekly-award-open"),
      NOW,
    );
    const winner = await user(111);
    const entry = await service.join(winner, competition.id, randomUUID(), NOW);
    await database.client.query(
      "UPDATE competitions SET status='COMPLETED',final_rank_validated=true WHERE id=$1",
      [competition.id],
    );
    const reward = (
      await database.client.query<{ id: string }>(
        "SELECT id FROM competition_reward_definitions WHERE competition_id=$1",
        [competition.id],
      )
    ).rows[0]!;
    await database.client.query(
      `INSERT INTO competition_rank_projections(competition_id,entry_id,participant_type,rank,prize_rank,score,profit_percent,net_pnl,maximum_drawdown_percent,prize_eligible,is_final,rank_version,calculated_at) VALUES($1,$2,'REAL',1,1,0,0,0,0,true,true,1,$3)`,
      [competition.id, entry["id"], NOW],
    );
    const awardId = randomUUID();
    await database.client.query(
      `INSERT INTO competition_prize_awards(id,competition_id,entry_id,reward_definition_id,user_id,participant_type,placement,reward_type,configured_value,source_config_version,status,created_at) VALUES($1,$2,$3,$4,$5,'REAL',1,'FREE_CHALLENGE',$6::jsonb,1,'READY',$7)`,
      [
        awardId,
        competition.id,
        entry["id"],
        reward.id,
        winner,
        JSON.stringify({ challengeProductId: current.id }),
        NOW,
      ],
    );
    await database.client.query(
      "INSERT INTO display_id_counters(namespace,next_value,updated_at) VALUES('CHALLENGE_1S',930000,$1) ON CONFLICT(namespace) DO NOTHING",
      [NOW],
    );
    const awards = new CompetitionFreeChallengeService({
      database: database.client,
    } as RuntimeClients);
    const created = await awards.fulfill(awardId);
    expect(await awards.fulfill(awardId)).toEqual(created);
    const facts = (
      await database.client.query<{
        orders: string;
        accounts: string;
        snapshot: Record<string, unknown>;
      }>(
        `SELECT (SELECT COUNT(*)::text FROM challenge_orders WHERE competition_prize_award_id=$1) AS orders,(SELECT COUNT(*)::text FROM trading_accounts WHERE id=$2) AS accounts,(SELECT product_snapshot FROM challenge_orders WHERE id=$3) AS snapshot`,
        [awardId, created.tradingAccountId, created.orderId],
      )
    ).rows[0]!;
    expect(facts.orders).toBe("1");
    expect(facts.accounts).toBe("1");
    expect(facts.snapshot).toMatchObject({
      schemaVersion: 2,
      modelId: "PROP_VENTURAS_ONE_STEP",
      challengeType: "ONE_STEP",
      accountSize: "10000.00000000",
      basePrice: "14.99000000",
    });
    expect(
      (await database.client.query("SELECT id FROM payments WHERE user_id=$1", [winner])).rows,
    ).toEqual([]);
  });
});
