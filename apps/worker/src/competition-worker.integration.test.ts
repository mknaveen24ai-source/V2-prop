import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CompetitionWorker } from "./competition-worker.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../packages/database/src/migrations", import.meta.url),
);
const NOW = new Date("2026-09-24T12:00:00.000Z");

describe("Competition worker integration", () => {
  let database: IsolatedTestDatabase;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
  }, 30_000);

  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  it("leaves an active claim alone, then reclaims and fulfills a stale award once", async () => {
    const adminId = randomUUID();
    const userId = randomUUID();
    const competitionId = randomUUID();
    const accountId = randomUUID();
    const entryId = randomUUID();
    const definitionId = randomUUID();
    const cashDefinitionId = randomUUID();
    const awardId = randomUUID();
    const cashAwardId = randomUUID();
    const originalClaimId = randomUUID();
    await database.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,token_version,
          two_factor_enabled,created_at,updated_at,version)
       VALUES ($1,$2,$2,'Reward Admin','SUPER_ADMIN','ACTIVE',1,true,$3,$3,0)`,
      [adminId, `${adminId}@admin.example.test`, NOW],
    );
    await database.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,email_verified_at,status,
          token_version,created_at,updated_at,version)
       VALUES ($1,501,$2,$2,$3,'ACTIVE',1,$3,$3,0)`,
      [userId, `${userId}@example.test`, NOW],
    );
    await database.client.query(
      `INSERT INTO competitions
         (id,public_competition_id,slug,title,description,status,visibility,start_mode,
          registration_opens_at,registration_closes_at,scheduled_start_at,participant_threshold,
          duration_seconds,max_real_participants,real_participant_count,real_entries_per_user,
          eligibility_config,current_rule_version,rank_version,final_rank_validated,
          created_by_admin_id,created_at,updated_at,version)
       VALUES ($1,'PZ-COMP-TEST-501','reward-recovery-test','Reward recovery',
               'Isolated reward claim recovery test','DRAFT','PUBLIC','FIXED_SCHEDULE',
               $2,$3,$4,NULL,3600,10,1,1,'{}'::jsonb,1,1,true,$5,$4,$4,0)`,
      [
        competitionId,
        new Date(NOW.getTime() - 10 * 86_400_000),
        new Date(NOW.getTime() - 9 * 86_400_000),
        new Date(NOW.getTime() - 8 * 86_400_000),
        adminId,
      ],
    );
    await database.client.query(
      `INSERT INTO trading_accounts
         (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
          floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,lock_reason,
          rule_snapshot,rule_snapshot_version,created_at,updated_at,version)
       VALUES ($1,$2,'PZ-CA-TEST-501','COMPETITION','USD',100000,105000,105000,
               0,5000,0,'CLOSED',NULL,'{}'::jsonb,1,$3,$3,0)`,
      [accountId, userId, NOW],
    );
    await database.client.query(
      `INSERT INTO competition_entries
         (id,public_entry_id,competition_id,user_id,trading_account_id,participant_type,status,
          registration_sequence,public_alias,rule_version,registered_at,final_balance,final_equity,
          maximum_drawdown_percent,created_at,updated_at,version)
       VALUES ($1,'PZ-CE-TEST-501',$2,$3,$4,'REAL','ENDED',1,'Reward Tester',1,$5,
               105000,105000,2,$5,$5,0)`,
      [entryId, competitionId, userId, accountId, NOW],
    );
    await database.client.query(
      `INSERT INTO competition_rank_projections
         (competition_id,entry_id,participant_type,rank,prize_rank,score,profit_percent,
          net_pnl,maximum_drawdown_percent,prize_eligible,is_final,rank_version,calculated_at)
       VALUES ($1,$2,'REAL',1,1,5,5,5000,2,true,true,1,$3)`,
      [competitionId, entryId, NOW],
    );
    await database.client.query(
      `INSERT INTO competition_reward_definitions
         (id,competition_id,placement_from,placement_to,reward_type,reward_config,
          config_version,created_by_admin_id,created_at)
       VALUES ($1,$2,1,1,'CERTIFICATE',$3::jsonb,1,$4,$5)`,
      [definitionId, competitionId, JSON.stringify({ title: "First place" }), adminId, NOW],
    );
    await database.client.query(
      `INSERT INTO competition_reward_definitions
         (id,competition_id,placement_from,placement_to,reward_type,reward_config,
          config_version,created_by_admin_id,created_at)
       VALUES ($1,$2,1,1,'CASH',$3::jsonb,1,$4,$5)`,
      [
        cashDefinitionId,
        competitionId,
        JSON.stringify({ currency: "USD", amount: "100.00" }),
        adminId,
        NOW,
      ],
    );
    await database.client.query(`UPDATE competitions SET status='COMPLETED' WHERE id=$1`, [
      competitionId,
    ]);
    await database.client.query(
      `INSERT INTO competition_prize_awards
         (id,competition_id,entry_id,reward_definition_id,user_id,participant_type,
          placement,reward_type,configured_value,source_config_version,status,
          fulfillment_claim_id,fulfillment_started_at,created_at,version)
       VALUES ($1,$2,$3,$4,$5,'REAL',1,'CERTIFICATE',$6::jsonb,1,'FULFILLING',$7,$8,$8,0)`,
      [
        awardId,
        competitionId,
        entryId,
        definitionId,
        userId,
        JSON.stringify({ title: "First place" }),
        originalClaimId,
        new Date(NOW.getTime() - 60_000),
      ],
    );
    await database.client.query(
      `INSERT INTO competition_prize_awards
         (id,competition_id,entry_id,reward_definition_id,user_id,participant_type,
          placement,reward_type,configured_value,source_config_version,status,created_at,version)
       VALUES ($1,$2,$3,$4,$5,'REAL',1,'CASH',$6::jsonb,1,'KYC_REQUIRED',$7,0)`,
      [
        cashAwardId,
        competitionId,
        entryId,
        cashDefinitionId,
        userId,
        JSON.stringify({ currency: "USD", amount: "100.00" }),
        NOW,
      ],
    );
    const worker = new CompetitionWorker(database.client, {
      fulfillFreeChallenge: () =>
        Promise.reject(new Error("Unexpected free challenge fulfillment")),
    });

    expect(await worker.runOnce(NOW)).toBe(0);
    const recoveredAt = new Date(NOW.getTime() + 6 * 60_000);
    expect(await worker.runOnce(recoveredAt)).toBe(1);
    const awards = await database.client.query<{
      status: string;
      fulfillment_claim_id: string;
      fulfilled_at: Date | null;
    }>(
      `SELECT status,fulfillment_claim_id,fulfilled_at
         FROM competition_prize_awards WHERE id=$1`,
      [awardId],
    );
    expect(awards.rows[0]?.status).toBe("FULFILLED");
    expect(awards.rows[0]?.fulfillment_claim_id).not.toBe(originalClaimId);
    expect(awards.rows[0]?.fulfilled_at).toEqual(recoveredAt);
    const effects = await database.client.query<{ certificates: number; events: number }>(
      `SELECT (SELECT count(*)::integer FROM competition_certificates WHERE award_id=$1) AS certificates,
              (SELECT count(*)::integer FROM outbox_messages
                WHERE aggregate_id=$2 AND event_type='CompetitionPrizeFulfilled') AS events`,
      [awardId, competitionId],
    );
    expect(effects.rows[0]).toEqual({ certificates: 1, events: 1 });
    const certificate = await database.client.query<{ public_certificate_id: string }>(
      `SELECT public_certificate_id FROM competition_certificates WHERE award_id=$1`,
      [awardId],
    );
    expect(certificate.rows[0]?.public_certificate_id).toMatch(/^PV-CERT-[0-9A-F]{20}$/);
    await database.client.query(
      `INSERT INTO kyc_cases (id,user_id,trigger_type,source_challenge_id,status,created_at,version)
       VALUES ($1,$2,'COMPETITION',NULL,'APPROVED',$3,0)`,
      [randomUUID(), userId, recoveredAt],
    );
    expect(await worker.runOnce(new Date(recoveredAt.getTime() + 60_000))).toBe(1);
    const cash = await database.client.query<{ status: string }>(
      `SELECT status FROM competition_prize_awards WHERE id=$1`,
      [cashAwardId],
    );
    expect(cash.rows[0]?.status).toBe("READY");
    expect(await worker.runOnce(new Date(recoveredAt.getTime() + 120_000))).toBe(0);
  });

  it("rebuilds live rankings in a batch and preserves the first score-reached time", async () => {
    const adminId = randomUUID();
    const competitionId = randomUUID();
    await database.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,token_version,
          two_factor_enabled,created_at,updated_at,version)
       VALUES ($1,$2,$2,'Ranking Admin','SUPER_ADMIN','ACTIVE',1,true,$3,$3,0)`,
      [adminId, `${adminId}@admin.example.test`, NOW],
    );
    await database.client.query(
      `INSERT INTO competitions
         (id,public_competition_id,slug,title,description,status,visibility,start_mode,
          registration_opens_at,registration_closes_at,scheduled_start_at,participant_threshold,
          duration_seconds,max_real_participants,real_participant_count,real_entries_per_user,
          eligibility_config,current_rule_version,rank_version,final_rank_validated,
          created_by_admin_id,created_at,updated_at,version)
       VALUES ($1,$2,$3,'Ranking batch','Isolated ranking batch test','DRAFT','PUBLIC',
               'FIXED_SCHEDULE',$4,$5,$6,NULL,3600,10,3,1,'{}'::jsonb,1,0,false,$7,$6,$6,0)`,
      [
        competitionId,
        `PZ-COMP-${competitionId.slice(0, 8)}`,
        `rank-${competitionId}`,
        new Date(NOW.getTime() - 3 * 86_400_000),
        new Date(NOW.getTime() - 2 * 86_400_000),
        new Date(NOW.getTime() - 86_400_000),
        adminId,
      ],
    );
    const rules = {
      schema: "PROP_VENTURAS_COMPETITION_RULES",
      version: 1,
      startingBalance: "100000",
      currency: "USD",
      leverageByAssetClass: { FOREX: "30", METAL: "10", INDEX: "10" },
      allowedSymbols: ["EURUSD"],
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
    };
    await database.client.query(
      `INSERT INTO competition_rule_versions
         (id,competition_id,version,rule_snapshot,change_summary,created_by_admin_id,created_at)
       VALUES ($1,$2,1,$3::jsonb,'Initial ranking rules',$4,$5)`,
      [randomUUID(), competitionId, JSON.stringify(rules), adminId, NOW],
    );
    for (const [index, balance] of ["101000", "103000", "102000"].entries()) {
      const userId = randomUUID();
      const accountId = randomUUID();
      await database.client.query(
        `INSERT INTO users
           (id,display_number,email_normalized,email_original,email_verified_at,status,
            token_version,created_at,updated_at,version)
         VALUES ($1,$2,$3,$3,$4,'ACTIVE',1,$4,$4,0)`,
        [userId, index + 601, `${userId}@example.test`, NOW],
      );
      await database.client.query(
        `INSERT INTO trading_accounts
           (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
            floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,lock_reason,
            rule_snapshot,rule_snapshot_version,created_at,updated_at,version)
         VALUES ($1,$2,$3,'COMPETITION','USD',100000,$4,$4,0,0,0,'ACTIVE',NULL,$5::jsonb,1,$6,$6,0)`,
        [accountId, userId, `PZ-CA-RANK-${index}`, balance, JSON.stringify(rules), NOW],
      );
      await database.client.query(
        `INSERT INTO competition_entries
           (id,public_entry_id,competition_id,user_id,trading_account_id,participant_type,status,
            registration_sequence,public_alias,rule_version,registered_at,maximum_drawdown_percent,
            created_at,updated_at,version)
         VALUES ($1,$2,$3,$4,$5,'REAL','ACTIVE',$6,$7,1,$8,0,$8,$8,0)`,
        [
          randomUUID(),
          `PZ-CE-RANK-${index}`,
          competitionId,
          userId,
          accountId,
          index + 1,
          `Rank Trader ${index}`,
          NOW,
        ],
      );
    }
    await database.client.query(
      `UPDATE competitions SET status='ACTIVE',starts_at=$2,ends_at=$3 WHERE id=$1`,
      [competitionId, NOW, new Date(NOW.getTime() + 3_600_000)],
    );
    const worker = new CompetitionWorker(database.client, {
      fulfillFreeChallenge: () =>
        Promise.reject(new Error("Unexpected free challenge fulfillment")),
    });
    expect(await worker.runOnce(NOW)).toBe(1);
    const first = await database.client.query<{
      public_entry_id: string;
      rank: number;
      rank_version: string;
      score_reached_at: Date;
    }>(
      `SELECT entry.public_entry_id,projection.rank,projection.rank_version,entry.score_reached_at
         FROM competition_rank_projections projection
         JOIN competition_entries entry ON entry.id=projection.entry_id
        WHERE projection.competition_id=$1 ORDER BY projection.rank`,
      [competitionId],
    );
    expect(first.rows.map((row) => row.public_entry_id)).toEqual([
      "PZ-CE-RANK-1",
      "PZ-CE-RANK-2",
      "PZ-CE-RANK-0",
    ]);
    expect(first.rows.every((row) => row.score_reached_at.getTime() === NOW.getTime())).toBe(true);
    expect(await worker.runOnce(new Date(NOW.getTime() + 5_000))).toBe(1);
    const second = await database.client.query<{ rank_version: string; score_reached_at: Date }>(
      `SELECT projection.rank_version,entry.score_reached_at
         FROM competition_rank_projections projection
         JOIN competition_entries entry ON entry.id=projection.entry_id
        WHERE projection.competition_id=$1 ORDER BY projection.rank`,
      [competitionId],
    );
    expect(second.rows).toHaveLength(3);
    expect(
      second.rows.every(
        (row) => row.rank_version === "2" && row.score_reached_at.getTime() === NOW.getTime(),
      ),
    ).toBe(true);
  });

  it("holds finalization for unsettled accounts, then reconciles awards and fulfillment", async () => {
    const adminId = randomUUID();
    const userId = randomUUID();
    const competitionId = randomUUID();
    const accountId = randomUUID();
    const entryId = randomUUID();
    const rewardId = randomUUID();
    const operationId = randomUUID();
    const rules = {
      schema: "PROP_VENTURAS_COMPETITION_RULES",
      version: 1,
      startingBalance: "100000",
      currency: "USD",
      leverageByAssetClass: { FOREX: "30", METAL: "10", INDEX: "10" },
      allowedSymbols: ["EURUSD"],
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
    };
    await database.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,token_version,
          two_factor_enabled,created_at,updated_at,version)
       VALUES ($1,$2,$2,'Finalization Admin','SUPER_ADMIN','ACTIVE',1,true,$3,$3,0)`,
      [adminId, `${adminId}@admin.example.test`, NOW],
    );
    await database.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,email_verified_at,status,
          token_version,created_at,updated_at,version)
       VALUES ($1,701,$2,$2,$3,'ACTIVE',1,$3,$3,0)`,
      [userId, `${userId}@example.test`, NOW],
    );
    await database.client.query(
      `INSERT INTO competitions
         (id,public_competition_id,slug,title,description,status,visibility,start_mode,
          registration_opens_at,registration_closes_at,scheduled_start_at,participant_threshold,
          duration_seconds,max_real_participants,real_participant_count,real_entries_per_user,
          eligibility_config,current_rule_version,rank_version,final_rank_validated,
          created_by_admin_id,created_at,updated_at,version)
       VALUES ($1,$2,$3,'Finalization recovery','Isolated finalization reconciliation test',
               'DRAFT','PUBLIC','FIXED_SCHEDULE',$4,$5,$6,NULL,3600,10,1,1,
               '{}'::jsonb,1,0,false,$7,$6,$6,0)`,
      [
        competitionId,
        `PZ-COMP-${competitionId.slice(0, 8)}`,
        `finalization-${competitionId}`,
        new Date(NOW.getTime() - 3 * 86_400_000),
        new Date(NOW.getTime() - 2 * 86_400_000),
        new Date(NOW.getTime() - 86_400_000),
        adminId,
      ],
    );
    await database.client.query(
      `INSERT INTO competition_rule_versions
         (id,competition_id,version,rule_snapshot,change_summary,created_by_admin_id,created_at)
       VALUES ($1,$2,1,$3::jsonb,'Finalization rules',$4,$5)`,
      [randomUUID(), competitionId, JSON.stringify(rules), adminId, NOW],
    );
    await database.client.query(
      `INSERT INTO trading_accounts
         (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
          floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,lock_reason,
          rule_snapshot,rule_snapshot_version,created_at,updated_at,version)
       VALUES ($1,$2,$3,'COMPETITION','USD',100000,105000,105000,0,5000,0,
               'ACTIVE',NULL,$4::jsonb,1,$5,$5,0)`,
      [accountId, userId, `PZ-CA-${accountId.slice(0, 8)}`, JSON.stringify(rules), NOW],
    );
    await database.client.query(
      `INSERT INTO competition_entries
         (id,public_entry_id,competition_id,user_id,trading_account_id,participant_type,status,
          registration_sequence,public_alias,rule_version,registered_at,final_balance,final_equity,
          maximum_drawdown_percent,created_at,updated_at,version)
       VALUES ($1,$2,$3,$4,$5,'REAL','ENDED',1,'Finalization Trader',1,$6,
               105000,105000,2,$6,$6,0)`,
      [entryId, `PZ-CE-${entryId.slice(0, 8)}`, competitionId, userId, accountId, NOW],
    );
    await database.client.query(
      `INSERT INTO competition_reward_definitions
         (id,competition_id,placement_from,placement_to,reward_type,reward_config,
          config_version,created_by_admin_id,created_at)
       VALUES ($1,$2,1,1,'CERTIFICATE',$3::jsonb,1,$4,$5)`,
      [rewardId, competitionId, JSON.stringify({ title: "Finalist" }), adminId, NOW],
    );
    await database.client.query(
      `UPDATE competitions SET status='ENDED',starts_at=$2,ends_at=$3,ended_at=$3 WHERE id=$1`,
      [competitionId, new Date(NOW.getTime() - 2 * 3_600_000), new Date(NOW.getTime() - 3_600_000)],
    );
    await database.client.query(
      `INSERT INTO competition_operations
         (id,competition_id,operation_type,deduplication_key,status,attempt_count,available_at,created_at)
       VALUES ($1,$2,'FINALIZE',$3,'PENDING',0,$4,$4)`,
      [
        operationId,
        competitionId,
        `FINALIZE:TEST:${competitionId}`,
        new Date(NOW.getTime() - 60_000),
      ],
    );
    const worker = new CompetitionWorker(database.client, {
      fulfillFreeChallenge: () =>
        Promise.reject(new Error("Unexpected free challenge fulfillment")),
    });

    expect(await worker.runOnce(NOW, 1)).toBe(1);
    const held = await database.client.query<{
      status: string;
      final_rank_validated: boolean;
      operation_status: string;
      issue_count: number;
      award_count: number;
    }>(
      `SELECT competition.status,competition.final_rank_validated,
              operation.status AS operation_status,
              (SELECT count(*)::integer FROM competition_reconciliation_issues issue
                WHERE issue.competition_id=competition.id AND issue.status='OPEN'
                  AND issue.issue_code='ENTRY_NOT_SETTLED') AS issue_count,
              (SELECT count(*)::integer FROM competition_prize_awards award
                WHERE award.competition_id=competition.id) AS award_count
         FROM competitions competition
         JOIN competition_operations operation ON operation.id=$2
        WHERE competition.id=$1`,
      [competitionId, operationId],
    );
    expect(held.rows[0]).toMatchObject({
      status: "FINALIZING",
      final_rank_validated: false,
      operation_status: "RETRYABLE_FAILURE",
      issue_count: 1,
      award_count: 0,
    });

    const recoveredAt = new Date(NOW.getTime() + 5_000);
    await database.client.query(
      `UPDATE trading_accounts SET status='CLOSED',closed_at=$2,updated_at=$2 WHERE id=$1`,
      [accountId, new Date(NOW.getTime() + 1_000)],
    );
    expect(await worker.runOnce(recoveredAt)).toBeGreaterThan(0);
    const finalized = await database.client.query<{
      status: string;
      final_rank_validated: boolean;
      award_id: string;
      award_status: string;
      prize_rank: number;
    }>(
      `SELECT competition.status,competition.final_rank_validated,award.id AS award_id,
              award.status AS award_status,rank.prize_rank
         FROM competitions competition
         JOIN competition_prize_awards award ON award.competition_id=competition.id
         JOIN competition_rank_projections rank ON rank.entry_id=award.entry_id
        WHERE competition.id=$1`,
      [competitionId],
    );
    expect(finalized.rows).toHaveLength(1);
    expect(finalized.rows[0]).toMatchObject({
      status: "COMPLETED",
      final_rank_validated: true,
      award_status: "FULFILLED",
      prize_rank: 1,
    });
    const awardId = finalized.rows[0]?.award_id;
    if (awardId === undefined) throw new Error("Missing finalized award");
    const events = await database.client.query<{ event_type: string; count: number }>(
      `SELECT event_type,count(*)::integer AS count FROM outbox_messages
        WHERE aggregate_id=$1 AND event_type IN
          ('CompetitionFinalized','CompetitionPrizeAwarded','CompetitionPrizeFulfilled')
        GROUP BY event_type ORDER BY event_type`,
      [competitionId],
    );
    expect(events.rows).toEqual([
      { event_type: "CompetitionFinalized", count: 1 },
      { event_type: "CompetitionPrizeAwarded", count: 1 },
      { event_type: "CompetitionPrizeFulfilled", count: 1 },
    ]);
    await database.client.query(
      `INSERT INTO competition_operations
         (id,competition_id,operation_type,deduplication_key,status,attempt_count,available_at,created_at)
       VALUES ($1,$2,'FINALIZE',$3,'PENDING',0,$4,$4)`,
      [
        randomUUID(),
        competitionId,
        `FINALIZE:REPLAY:${competitionId}`,
        new Date(NOW.getTime() + 6_000),
      ],
    );
    expect(await worker.runOnce(new Date(NOW.getTime() + 7_000))).toBeGreaterThan(0);
    const replayCounts = await database.client.query<{ awards: number; finalizations: number }>(
      `SELECT (SELECT count(*)::integer FROM competition_prize_awards WHERE competition_id=$1) AS awards,
              (SELECT count(*)::integer FROM outbox_messages
                WHERE aggregate_id=$1 AND event_type='CompetitionFinalized') AS finalizations`,
      [competitionId],
    );
    expect(replayCounts.rows[0]).toEqual({ awards: 1, finalizations: 1 });

    await database.client.query(`DELETE FROM competition_certificates WHERE award_id=$1`, [
      awardId,
    ]);
    await database.client.query(
      `INSERT INTO competition_operations
         (id,competition_id,operation_type,deduplication_key,status,attempt_count,available_at,created_at)
       VALUES ($1,$2,'RECONCILE',$3,'PENDING',0,$4,$4)`,
      [
        randomUUID(),
        competitionId,
        `RECONCILE:ARTIFACT:${competitionId}`,
        new Date(NOW.getTime() + 6_000),
      ],
    );
    expect(await worker.runOnce(new Date(NOW.getTime() + 10_000))).toBeGreaterThan(0);
    const missingArtifact = await database.client.query<{ issue_code: string; evidence: unknown }>(
      `SELECT issue_code,evidence FROM competition_reconciliation_issues
        WHERE competition_id=$1 AND status='OPEN' AND issue_code='PRIZE_FULFILLMENT_MISMATCH'`,
      [competitionId],
    );
    expect(missingArtifact.rows).toEqual([
      { issue_code: "PRIZE_FULFILLMENT_MISMATCH", evidence: { missingFulfillment: 1 } },
    ]);
    await database.client.query(`DELETE FROM competition_prize_awards WHERE id=$1`, [awardId]);
    await database.client.query(
      `INSERT INTO competition_operations
         (id,competition_id,operation_type,deduplication_key,status,attempt_count,available_at,created_at)
       VALUES ($1,$2,'RECONCILE',$3,'PENDING',0,$4,$4)`,
      [
        randomUUID(),
        competitionId,
        `RECONCILE:AWARD:${competitionId}`,
        new Date(NOW.getTime() + 11_000),
      ],
    );
    expect(await worker.runOnce(new Date(NOW.getTime() + 15_000))).toBeGreaterThan(0);
    const missingAward = await database.client.query<{
      issue_code: string;
      status: string;
      evidence: unknown;
    }>(
      `SELECT issue_code,status,evidence FROM competition_reconciliation_issues
        WHERE competition_id=$1 AND issue_code IN
          ('PRIZE_AWARD_MISMATCH','PRIZE_FULFILLMENT_MISMATCH') ORDER BY issue_code`,
      [competitionId],
    );
    expect(missingAward.rows).toEqual([
      {
        issue_code: "PRIZE_AWARD_MISMATCH",
        status: "OPEN",
        evidence: { missingAwards: 1, invalidAwards: 0 },
      },
      {
        issue_code: "PRIZE_FULFILLMENT_MISMATCH",
        status: "RESOLVED",
        evidence: { missingFulfillment: 1 },
      },
    ]);
  });
  it("schedules start and end once when two Worker instances race", async () => {
    const ids = [randomUUID(), randomUUID()];
    for (const [index, id] of ids.entries())
      await database.client.query(
        `INSERT INTO competitions
      (id,public_competition_id,slug,title,description,status,visibility,start_mode,registration_opens_at,registration_closes_at,scheduled_start_at,participant_threshold,duration_seconds,max_real_participants,real_participant_count,real_entries_per_user,eligibility_config,current_rule_version,rank_version,final_rank_validated,created_by_admin_id,created_at,updated_at,version)
      SELECT $1,$2,$2,'Scheduled fixture','Concurrent schedule test','DRAFT','PUBLIC','FIXED_SCHEDULE',$3::timestamptz-interval '2 hours',$3::timestamptz-interval '1 hour',$3,NULL,3600,10,0,1,'{}',1,0,false,created_by_admin_id,$3,$3,0 FROM competitions ORDER BY created_at LIMIT 1`,
        [id, `PZ-SCHEDULE-${index}`, NOW],
      );
    await database.client.query("UPDATE competitions SET status='REGISTRATION_OPEN' WHERE id=$1", [
      ids[0],
    ]);
    await database.client.query(
      "UPDATE competitions SET status='ACTIVE',starts_at=$2::timestamptz-interval '1 hour',ends_at=$2 WHERE id=$1",
      [ids[1], NOW],
    );
    const port = {
      fulfillFreeChallenge: () => Promise.reject(new Error("No reward work expected")),
    };
    const first = new CompetitionWorker(database.client, port);
    const second = new CompetitionWorker(database.client, port);
    await Promise.all([first.runOnce(NOW, 0), second.runOnce(NOW, 0)]);
    await first.runOnce(NOW, 0);
    const operations = await database.client.query(
      "SELECT competition_id,operation_type,count(*)::integer AS count FROM competition_operations WHERE competition_id=ANY($1::uuid[]) AND operation_type IN ('START','END') GROUP BY competition_id,operation_type",
      [ids],
    );
    expect(operations.rows).toEqual(
      expect.arrayContaining([
        { competition_id: ids[0], operation_type: "START", count: 1 },
        { competition_id: ids[1], operation_type: "END", count: 1 },
      ]),
    );
    expect(operations.rows).toHaveLength(2);
  });
});
