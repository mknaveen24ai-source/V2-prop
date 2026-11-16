import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  assertCompetitionAccountMembership,
  lockCompetitionTradingAccounts,
  withTransaction,
} from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CompetitionExecutionWorker } from "./competition-execution-worker.js";
import { PostgresUtcRiskBoundary } from "../risk/infrastructure/postgres-utc-risk-boundary.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../packages/database/src/migrations", import.meta.url),
);
const NOW = new Date("2026-09-24T12:00:00.000Z");

describe("Competition Engine lifecycle replay against PostgreSQL", () => {
  let database: IsolatedTestDatabase;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
  }, 30_000);

  beforeEach(async () => {
    await resetDatabaseTables(database);
    await setDatabaseRiskClock(database, NOW);
  });

  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  it.each(["104950.00000000", "105000.00000000"])(
    "journals only a changed competition breach settlement to %s and replays without duplication",
    async (settledBalance) => {
      const admin = randomUUID(),
        user = randomUUID(),
        competition = randomUUID(),
        accountId = randomUUID(),
        entry = randomUUID(),
        breach = randomUUID();
      await database.client.query(
        "INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at) VALUES($1,$2,$2,'Recovery fixture','SUPER_ADMIN','ACTIVE',$3,$3)",
        [admin, `${admin}@test.example`, NOW],
      );
      await database.client.query(
        "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,$2,$3,$3,'ACTIVE',$4,$4)",
        [user, settledBalance === "104950.00000000" ? 803 : 804, `${user}@test.example`, NOW],
      );
      await database.client.query(
        `INSERT INTO competitions
          (id,public_competition_id,slug,title,description,status,visibility,start_mode,
           registration_opens_at,registration_closes_at,scheduled_start_at,duration_seconds,
           real_participant_count,real_entries_per_user,eligibility_config,current_rule_version,
           rank_version,final_rank_validated,created_by_admin_id,created_at,updated_at,version)
         VALUES($1,$2,$3,'Recovery fixture','Isolated processing-breach fixture','DRAFT','PUBLIC',
                'FIXED_SCHEDULE',$4,$5,$6,3600,1,1,'{}',1,0,false,$7,$6,$6,0)`,
        [
          competition,
          `PZ-COMP-${competition}`,
          `recovery-${competition}`,
          new Date(NOW.getTime() - 2 * 86_400_000),
          new Date(NOW.getTime() - 86_400_000),
          NOW,
          admin,
        ],
      );
      await database.client.query(
        `INSERT INTO trading_accounts
          (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
           floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,version)
         VALUES($1,$2,$3,'COMPETITION','USD',100000,105000,105000,0,5000,'BREACH_PROCESSING','{}',1,$4,$4,1)`,
        [accountId, user, `PZ-CA-${accountId}`, NOW],
      );
      await database.client.query(
        `INSERT INTO competition_entries
          (id,public_entry_id,competition_id,user_id,trading_account_id,participant_type,status,
           registration_sequence,public_alias,rule_version,registered_at,maximum_drawdown_percent,created_at,updated_at)
         VALUES($1,$2,$3,$4,$5,'REAL','DISQUALIFIED',1,'Recovery fixture',1,$6,0,$6,$6)`,
        [entry, `PZ-CE-${entry}`, competition, user, accountId, NOW],
      );
      await database.client.query(
        "INSERT INTO risk_breaches(id,trading_account_id,lifecycle_version,breach_key,profile_type,rule_type,observed_balance,observed_equity,evidence,status,detected_at,created_at) VALUES($1,$2,1,$3,'COMPETITION','COMPETITION_MAXIMUM_DRAWDOWN',105000,90000,'{}','PROCESSING',$4,$4)",
        [breach, accountId, `competition-recovery:${breach}`, NOW],
      );
      // The actual recovery method uses real SQL; hot state represents an already-flat
      // settlement fixture. This does not certify provider execution or the full claim path.
      const account = {
        id: accountId,
        balance: settledBalance,
        equitySnapshot: settledBalance,
        positions: [],
      };
      const runtime = {
        status: () => ({ ready: true }),
        hotState: {
          getAccount: () => account,
          requireAccount: () => account,
          removeAccount: () => undefined,
        },
        synchronizeMarketDataRequirements: () => undefined,
      } as unknown as ConstructorParameters<typeof CompetitionExecutionWorker>[1];
      const worker = new CompetitionExecutionWorker(
        database.client,
        runtime,
        {} as ConstructorParameters<typeof CompetitionExecutionWorker>[2],
        { cancelOutstandingForTerminalBreach: () => Promise.resolve([]) },
        {} as ConstructorParameters<typeof CompetitionExecutionWorker>[4],
        { brokerTradingDay: () => "2026-09-24" },
        { now: () => NOW },
        "balance-evidence-recovery",
      );
      expect(await worker.runOnce()).toMatchObject({ breachesAttempted: 1, breachesFinalized: 1 });
      expect(await worker.runOnce()).toMatchObject({ breachesAttempted: 0, breachesFinalized: 0 });
      const rows = (
        await database.client.query(
          "SELECT before_balance::text,delta::text,after_balance::text,source_event_id FROM balance_mutations WHERE trading_account_id=$1 AND source_type='COMPETITION_BREACH_FINALIZATION'",
          [accountId],
        )
      ).rows;
      expect(rows).toEqual(
        settledBalance === "105000.00000000"
          ? []
          : [
              {
                before_balance: "105000.00000000",
                delta: "-50.00000000",
                after_balance: settledBalance,
                source_event_id: breach,
              },
            ],
      );
      expect(
        (
          await database.client.query(
            "SELECT balance_version::text,public.trading_balance_history_complete(id) AS complete FROM trading_accounts WHERE id=$1",
            [accountId],
          )
        ).rows,
      ).toEqual([
        { balance_version: settledBalance === "105000.00000000" ? "0" : "1", complete: true },
      ]);
    },
  );

  let recoveryUserNumber = 810000;
  async function seedRecovery(settledBalance = "104950.00000000") {
    const admin = randomUUID(),
      user = randomUUID(),
      competition = randomUUID(),
      accountId = randomUUID(),
      entry = randomUUID(),
      breach = randomUUID();
    await database.client.query(
      "INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at) VALUES($1,$2,$2,'Recovery fixture','SUPER_ADMIN','ACTIVE',$3,$3)",
      [admin, `${admin}@test.example`, NOW],
    );
    await database.client.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,$2,$3,$3,'ACTIVE',$4,$4)",
      [user, ++recoveryUserNumber, `${user}@test.example`, NOW],
    );
    await database.client.query(
      `INSERT INTO competitions
          (id,public_competition_id,slug,title,description,status,visibility,start_mode,
           registration_opens_at,registration_closes_at,scheduled_start_at,duration_seconds,
           real_participant_count,real_entries_per_user,eligibility_config,current_rule_version,
           rank_version,final_rank_validated,created_by_admin_id,created_at,updated_at,version)
         VALUES($1,$2,$3,'Recovery fixture','Isolated processing-breach fixture','DRAFT','PUBLIC',
                'FIXED_SCHEDULE',$4,$5,$6,3600,1,1,'{}',1,0,false,$7,$6,$6,0)`,
      [
        competition,
        `PZ-COMP-${competition}`,
        `recovery-${competition}`,
        new Date(NOW.getTime() - 2 * 86_400_000),
        new Date(NOW.getTime() - 86_400_000),
        NOW,
        admin,
      ],
    );
    await database.client.query(
      `INSERT INTO trading_accounts
          (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
           floating_pnl_snapshot,realized_pnl_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,version)
         VALUES($1,$2,$3,'COMPETITION','USD',100000,105000,105000,0,5000,'BREACH_PROCESSING','{}',1,$4,$4,1)`,
      [accountId, user, `PZ-CA-${accountId}`, NOW],
    );
    await database.client.query(
      `INSERT INTO competition_entries
          (id,public_entry_id,competition_id,user_id,trading_account_id,participant_type,status,
           registration_sequence,public_alias,rule_version,registered_at,maximum_drawdown_percent,created_at,updated_at)
         VALUES($1,$2,$3,$4,$5,'REAL','DISQUALIFIED',1,'Recovery fixture',1,$6,0,$6,$6)`,
      [entry, `PZ-CE-${entry}`, competition, user, accountId, NOW],
    );
    await database.client.query(
      "INSERT INTO risk_breaches(id,trading_account_id,lifecycle_version,breach_key,profile_type,rule_type,observed_balance,observed_equity,evidence,status,detected_at,created_at) VALUES($1,$2,1,$3,'COMPETITION','COMPETITION_MAXIMUM_DRAWDOWN',105000,90000,'{}','PROCESSING',$4,$4)",
      [breach, accountId, `competition-recovery:${breach}`, NOW],
    );
    let instant = NOW;
    const account = {
      id: accountId,
      balance: settledBalance,
      equitySnapshot: settledBalance,
      positions: [],
    };
    const runtime = {
      status: () => ({ ready: false }),
      terminalRecoveryAvailable: true,
      hotState: {
        getAccount: () => account,
        requireAccount: () => account,
        removeAccount: () => undefined,
      },
      synchronizeMarketDataRequirements: () => undefined,
    } as unknown as ConstructorParameters<typeof CompetitionExecutionWorker>[1];
    const worker = () =>
      new CompetitionExecutionWorker(
        database.client,
        runtime,
        {} as ConstructorParameters<typeof CompetitionExecutionWorker>[2],
        { cancelOutstandingForTerminalBreach: () => Promise.resolve([]) },
        {} as ConstructorParameters<typeof CompetitionExecutionWorker>[4],
        { brokerTradingDay: () => instant.toISOString().slice(0, 10) },
        { now: () => instant },
        randomUUID(),
      );
    return {
      accountId,
      competition,
      entry,
      breach,
      worker,
      clock: async (value: Date) => {
        instant = value;
        await setDatabaseRiskClock(database, value);
      },
    };
  }
  async function waitForFinalizers(required: number) {
    for (let i = 0; i < 200; i++) {
      const r = await database.client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%trading_accounts%FOR UPDATE%'",
        [],
      );
      if (r.rows[0]!.n >= required) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("ACCOUNT_LOCK_BARRIER_NOT_REACHED");
  }
  async function recoveryEvidence(accountId: string, competition: string) {
    return (
      await database.client.query(
        `SELECT t.balance::text,t.balance_version::text,t.status,rb.status AS breach_status,
      (SELECT count(*)::int FROM outbox_messages WHERE aggregate_id=$2 AND event_type='CompetitionDisqualificationSettled') AS events,
      (SELECT count(*)::int FROM balance_mutations WHERE trading_account_id=$1 AND source_type='COMPETITION_BREACH_FINALIZATION') AS mutations
      FROM trading_accounts t JOIN risk_breaches rb ON rb.trading_account_id=t.id WHERE t.id=$1`,
        [accountId, competition],
      )
    ).rows[0];
  }
  it("newly committed Competition membership aborts stale discovery before taking a late account lock", async () => {
    const f = await seedRecovery();
    await database.client.query("DELETE FROM risk_breaches WHERE id=$1", [f.breach]);
    await database.client.query("DELETE FROM competition_entries WHERE id=$1", [f.entry]);
    const writer = await database.client.pool.connect();
    let pending: Promise<void> | undefined;
    try {
      await writer.query("BEGIN");
      await writer.query("SELECT id FROM competitions WHERE id=$1 FOR UPDATE", [f.competition]);
      await writer.query(
        `INSERT INTO competition_entries(id,public_entry_id,competition_id,user_id,trading_account_id,participant_type,status,
        registration_sequence,public_alias,rule_version,registered_at,maximum_drawdown_percent,created_at,updated_at)
        SELECT $1,$2,$3,user_id,id,'REAL','DISQUALIFIED',1,'Late membership',1,$4,0,$4,$4 FROM trading_accounts WHERE id=$5`,
        [f.entry, `PZ-LATE-${f.entry}`, f.competition, NOW, f.accountId],
      );
      pending = withTransaction(database.client.pool, async (tx) => {
        const locked = await lockCompetitionTradingAccounts(tx, f.competition);
        expect(locked).toEqual([]);
        await tx.query("SELECT id FROM competitions WHERE id=$1 FOR UPDATE", [f.competition]);
        await assertCompetitionAccountMembership(tx, f.competition, locked);
      });
      const rejected = expect(pending).rejects.toThrow("COMPETITION_ACCOUNT_MEMBERSHIP_CHANGED");
      let blocked = false;
      for (let i = 0; i < 200; i++) {
        const wait = await database.client.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%FROM competitions%FOR UPDATE%'",
          [],
        );
        if (wait.rows[0]!.n > 0) {
          blocked = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(blocked).toBe(true);
      await writer.query("COMMIT");
      await rejected;
      expect(
        (
          await database.client.query(
            "SELECT balance::text,balance_version::text FROM trading_accounts WHERE id=$1",
            [f.accountId],
          )
        ).rows[0],
      ).toEqual({ balance: "105000.00000000", balance_version: "0" });
      expect(
        (
          await database.client.query(
            "SELECT count(*)::int AS n FROM competition_entries WHERE competition_id=$1",
            [f.competition],
          )
        ).rows[0],
      ).toEqual({ n: 1 });
    } finally {
      await writer.query("ROLLBACK");
      await pending?.catch(() => undefined);
      writer.release();
    }
  }, 15_000);

  it("concurrent Competition finalizers lock account before entry/breach and commit one journal/event", async () => {
    const f = await seedRecovery();
    const blocker = await database.client.pool.connect(),
      observer = await database.client.pool.connect();
    let pending: Promise<Awaited<ReturnType<CompetitionExecutionWorker["runOnce"]>>[]> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [f.accountId]);
      pending = Promise.all([f.worker().runOnce(), f.worker().runOnce()]);
      await waitForFinalizers(2);
      await observer.query("BEGIN");
      await observer.query("SELECT id FROM competition_entries WHERE id=$1 FOR UPDATE NOWAIT", [
        f.entry,
      ]);
      await observer.query("SELECT id FROM risk_breaches WHERE id=$1 FOR UPDATE NOWAIT", [
        f.breach,
      ]);
      await observer.query("ROLLBACK");
      await blocker.query("COMMIT");
      expect((await pending).reduce((n, r) => n + r.breachesFinalized, 0)).toBe(1);
      expect(await recoveryEvidence(f.accountId, f.competition)).toEqual({
        balance: "104950.00000000",
        balance_version: "1",
        status: "LOCKED",
        breach_status: "FINALIZED",
        events: 1,
        mutations: 1,
      });
      expect(
        (
          await database.client.query(
            "SELECT final_balance::text,final_equity::text,status,version::text FROM competition_entries WHERE id=$1",
            [f.entry],
          )
        ).rows[0],
      ).toEqual({
        final_balance: "104950.00000000",
        final_equity: "104950.00000000",
        status: "DISQUALIFIED",
        version: "1",
      });
    } finally {
      await blocker.query("ROLLBACK");
      await observer.query("ROLLBACK");
      await pending?.catch(() => undefined);
      blocker.release();
      observer.release();
    }
  }, 15_000);
  it("Competition finalization racing rollover preserves PROCESSING and retries only after verified cutover", async () => {
    const f = await seedRecovery();
    const freezer = await database.client.pool.connect(),
      boundary = new PostgresUtcRiskBoundary(database.client);
    let pending: ReturnType<CompetitionExecutionWorker["runOnce"]> | undefined;
    try {
      await f.clock(new Date("2026-09-24T23:58:01Z"));
      await freezer.query("BEGIN");
      const fence = (
        await freezer.query<{ id: string }>("SELECT public.freeze_account_day($1) AS id", [
          f.accountId,
        ])
      ).rows[0]!.id;
      pending = f.worker().runOnce();
      await waitForFinalizers(1);
      await freezer.query("COMMIT");
      expect(await pending).toMatchObject({ breachesAttempted: 1, breachesFinalized: 0 });
      await database.client.query("SELECT public.witness_account_day_fence($1,$2)", [
        f.accountId,
        fence,
      ]);
      expect(await recoveryEvidence(f.accountId, f.competition)).toEqual({
        balance: "105000.00000000",
        balance_version: "0",
        status: "BREACH_PROCESSING",
        breach_status: "PROCESSING",
        events: 0,
        mutations: 0,
      });
      await f.clock(new Date("2026-09-25T00:00:05Z"));
      await boundary.recoverAccount(f.accountId);
      expect(
        (
          await database.client.query(
            "SELECT closed_balance::text,balance_version::text FROM risk_boundary_captures WHERE trading_account_id=$1",
            [f.accountId],
          )
        ).rows,
      ).toEqual([{ closed_balance: "105000.00000000", balance_version: "0" }]);
      expect(await f.worker().runOnce()).toMatchObject({ breachesFinalized: 1 });
      expect(await f.worker().runOnce()).toMatchObject({ breachesAttempted: 0 });
      expect(await recoveryEvidence(f.accountId, f.competition)).toEqual({
        balance: "104950.00000000",
        balance_version: "1",
        status: "LOCKED",
        breach_status: "FINALIZED",
        events: 1,
        mutations: 1,
      });
    } finally {
      await freezer.query("ROLLBACK");
      await pending?.catch(() => undefined);
      freezer.release();
    }
  }, 15_000);

  it("ends once, cannot revert completion, and marks cancelled settlement once", async () => {
    const adminId = randomUUID();
    const userId = randomUUID();
    const competitionId = randomUUID();
    const cancelledId = randomUUID();
    const accountId = randomUUID();
    const entryId = randomUUID();
    let now = NOW;
    const runtime = {
      status: () => ({ ready: true }),
      hotState: {
        getAccount: () => undefined,
        removeAccount: () => undefined,
      },
      synchronizeMarketDataRequirements: () => undefined,
    } as unknown as ConstructorParameters<typeof CompetitionExecutionWorker>[1];
    const worker = new CompetitionExecutionWorker(
      database.client,
      runtime,
      {} as ConstructorParameters<typeof CompetitionExecutionWorker>[2],
      {} as ConstructorParameters<typeof CompetitionExecutionWorker>[3],
      {} as ConstructorParameters<typeof CompetitionExecutionWorker>[4],
      { brokerTradingDay: () => "2026-09-24" },
      { now: () => now },
      "competition-end-replay-test",
    );
    await database.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,token_version,
          two_factor_enabled,created_at,updated_at,version)
       VALUES ($1,$2,$2,'Lifecycle Admin','SUPER_ADMIN','ACTIVE',1,true,$3,$3,0)`,
      [adminId, `${adminId}@admin.example.test`, NOW],
    );
    await database.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,email_verified_at,status,
          token_version,created_at,updated_at,version)
       VALUES ($1,801,$2,$2,$3,'ACTIVE',1,$3,$3,0)`,
      [userId, `${userId}@example.test`, NOW],
    );
    for (const [id, count] of [
      [competitionId, 1],
      [cancelledId, 0],
    ] as const) {
      await database.client.query(
        `INSERT INTO competitions
           (id,public_competition_id,slug,title,description,status,visibility,start_mode,
            registration_opens_at,registration_closes_at,scheduled_start_at,participant_threshold,
            duration_seconds,max_real_participants,real_participant_count,real_entries_per_user,
            eligibility_config,current_rule_version,rank_version,final_rank_validated,
            created_by_admin_id,created_at,updated_at,version)
         VALUES ($1,$2,$3,'Lifecycle replay','Isolated end replay test','DRAFT','PUBLIC',
                 'FIXED_SCHEDULE',$4,$5,$6,NULL,3600,10,$7,1,'{}'::jsonb,1,0,false,$8,$6,$6,0)`,
        [
          id,
          `PZ-COMP-${id.slice(0, 8)}`,
          `end-replay-${id}`,
          new Date(NOW.getTime() - 3 * 86_400_000),
          new Date(NOW.getTime() - 2 * 86_400_000),
          new Date(NOW.getTime() - 86_400_000),
          count,
          adminId,
        ],
      );
    }
    await database.client.query(
      `INSERT INTO trading_accounts
         (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
          floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,lock_reason,
          rule_snapshot,rule_snapshot_version,created_at,updated_at,version)
       VALUES ($1,$2,$3,'COMPETITION','USD',100000,105000,105000,0,5000,0,
               'ACTIVE',NULL,'{}'::jsonb,1,$4,$4,0)`,
      [accountId, userId, `PZ-CA-${accountId.slice(0, 8)}`, NOW],
    );
    await database.client.query(
      `INSERT INTO competition_entries
         (id,public_entry_id,competition_id,user_id,trading_account_id,participant_type,status,
          registration_sequence,public_alias,rule_version,registered_at,
          maximum_drawdown_percent,created_at,updated_at,version)
       VALUES ($1,$2,$3,$4,$5,'REAL','ACTIVE',1,'Lifecycle Trader',1,$6,2,$6,$6,0)`,
      [entryId, `PZ-CE-${entryId.slice(0, 8)}`, competitionId, userId, accountId, NOW],
    );
    await database.client.query(
      `UPDATE competitions SET status='ACTIVE',starts_at=$2,ends_at=$3 WHERE id=$1`,
      [competitionId, new Date(NOW.getTime() - 3_600_000), NOW],
    );
    await database.client.query(`UPDATE competitions SET status='CANCELLED' WHERE id=$1`, [
      cancelledId,
    ]);
    async function enqueueEnd(id: string) {
      await database.client.query(
        `INSERT INTO competition_operations
           (id,competition_id,operation_type,deduplication_key,status,attempt_count,available_at,created_at)
         VALUES ($1,$2,'END',$3,'PENDING',0,$4,$4)`,
        [randomUUID(), id, `END:REPLAY:${id}:${now.toISOString()}`, now],
      );
    }
    async function state(id: string) {
      const result = await database.client.query<{
        status: string;
        ended_at: Date | null;
        version: string;
        ended_events: number;
      }>(
        `SELECT status,ended_at,version::text,
                (SELECT count(*)::integer FROM outbox_messages
                  WHERE aggregate_id=$1 AND event_type='CompetitionEnded') AS ended_events
           FROM competitions WHERE id=$1`,
        [id],
      );
      return result.rows[0];
    }

    await enqueueEnd(competitionId);
    expect(await worker.runOnce()).toMatchObject({
      operationsAttempted: 1,
      operationsSucceeded: 1,
    });
    const firstEnd = await state(competitionId);
    expect(firstEnd).toMatchObject({ status: "ENDED", ended_events: 1 });
    expect(firstEnd?.ended_at).toEqual(NOW);
    const settled = await database.client.query<{
      entry_status: string;
      account_status: string;
      final_balance: string;
    }>(
      `SELECT entry.status AS entry_status,account.status AS account_status,
              entry.final_balance::text AS final_balance
         FROM competition_entries entry
         JOIN trading_accounts account ON account.id=entry.trading_account_id
        WHERE entry.id=$1`,
      [entryId],
    );
    expect(settled.rows[0]).toEqual({
      entry_status: "ENDED",
      account_status: "CLOSED",
      final_balance: "105000.00000000",
    });

    now = new Date(NOW.getTime() + 1_000);
    await enqueueEnd(competitionId);
    expect(await worker.runOnce()).toMatchObject({
      operationsAttempted: 1,
      operationsSucceeded: 1,
    });
    expect(await state(competitionId)).toEqual(firstEnd);

    await database.client.query(
      `UPDATE competitions SET status='COMPLETED',final_rank_validated=true,
              updated_at=$2,version=version+1 WHERE id=$1`,
      [competitionId, now],
    );
    const beforeLateEnd = await state(competitionId);
    now = new Date(NOW.getTime() + 2_000);
    await enqueueEnd(competitionId);
    expect(await worker.runOnce()).toMatchObject({
      operationsAttempted: 1,
      operationsSucceeded: 1,
    });
    expect(await state(competitionId)).toEqual(beforeLateEnd);

    now = new Date(NOW.getTime() + 3_000);
    await enqueueEnd(cancelledId);
    expect(await worker.runOnce()).toMatchObject({
      operationsAttempted: 1,
      operationsSucceeded: 1,
    });
    const firstCancelledEnd = await state(cancelledId);
    expect(firstCancelledEnd).toMatchObject({ status: "CANCELLED", ended_events: 1 });
    expect(firstCancelledEnd?.ended_at).toEqual(now);
    now = new Date(NOW.getTime() + 4_000);
    await enqueueEnd(cancelledId);
    expect(await worker.runOnce()).toMatchObject({
      operationsAttempted: 1,
      operationsSucceeded: 1,
    });
    expect(await state(cancelledId)).toEqual(firstCancelledEnd);

    now = new Date(NOW.getTime() + 5_000);
    const staleStartId = randomUUID();
    await database.client.query(
      `INSERT INTO competition_operations
         (id,competition_id,operation_type,deduplication_key,status,attempt_count,available_at,created_at)
       VALUES ($1,$2,'START',$3,'PENDING',0,$4,$4)`,
      [staleStartId, competitionId, `START:STALE:${competitionId}`, now],
    );
    expect(await worker.runOnce()).toMatchObject({
      operationsAttempted: 1,
      operationsSucceeded: 0,
    });
    const failedStart = await database.client.query<{
      status: string;
      last_error_code: string;
      available_at: Date;
      completed_at: Date | null;
    }>(
      `SELECT status,last_error_code,available_at,completed_at
         FROM competition_operations WHERE id=$1`,
      [staleStartId],
    );
    expect(failedStart.rows[0]).toEqual({
      status: "RETRYABLE_FAILURE",
      last_error_code: "COMPETITION_NOT_FOUND",
      available_at: new Date(now.getTime() + 2_000),
      completed_at: null,
    });
    expect(await state(competitionId)).toEqual(beforeLateEnd);
  });

  it("activates a threshold-ready competition once with durable risk references", async () => {
    const adminId = randomUUID();
    const userId = randomUUID();
    const competitionId = randomUUID();
    const accountId = randomUUID();
    const entryId = randomUUID();
    let now = NOW;
    const hotAccounts = new Map<string, { id: string; purpose: string }>();
    const hotState = {
      getAccount: (id: string) => hotAccounts.get(id),
      addAccount: (account: { id: string; purpose: string }) => {
        hotAccounts.set(account.id, account);
      },
    };
    const runtime = {
      status: () => ({ ready: true }),
      hotState,
      synchronizeMarketDataRequirements: () => undefined,
    } as unknown as ConstructorParameters<typeof CompetitionExecutionWorker>[1];
    const worker = new CompetitionExecutionWorker(
      database.client,
      runtime,
      {
        load: () => Promise.resolve({ accounts: [{ id: accountId, purpose: "COMPETITION" }] }),
      } as unknown as ConstructorParameters<typeof CompetitionExecutionWorker>[2],
      {} as ConstructorParameters<typeof CompetitionExecutionWorker>[3],
      {} as ConstructorParameters<typeof CompetitionExecutionWorker>[4],
      { brokerTradingDay: () => "2026-09-24" },
      { now: () => now },
      "competition-start-replay-test",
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
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,token_version,
          two_factor_enabled,created_at,updated_at,version)
       VALUES ($1,$2,$2,'Start Admin','SUPER_ADMIN','ACTIVE',1,true,$3,$3,0)`,
      [adminId, `${adminId}@admin.example.test`, NOW],
    );
    await database.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,email_verified_at,status,
          token_version,created_at,updated_at,version)
       VALUES ($1,802,$2,$2,$3,'ACTIVE',1,$3,$3,0)`,
      [userId, `${userId}@example.test`, NOW],
    );
    await database.client.query(
      `INSERT INTO competitions
         (id,public_competition_id,slug,title,description,status,visibility,start_mode,
          registration_opens_at,registration_closes_at,scheduled_start_at,participant_threshold,
          duration_seconds,max_real_participants,real_participant_count,real_entries_per_user,
          eligibility_config,current_rule_version,rank_version,final_rank_validated,
          created_by_admin_id,created_at,updated_at,version)
       VALUES ($1,$2,$3,'Threshold start','Isolated start replay test','DRAFT','PUBLIC',
               'PARTICIPANT_THRESHOLD',$4,$5,NULL,1,3600,10,1,1,
               '{}'::jsonb,1,0,false,$6,$5,$5,0)`,
      [
        competitionId,
        `PZ-COMP-${competitionId.slice(0, 8)}`,
        `start-replay-${competitionId}`,
        new Date(NOW.getTime() - 86_400_000),
        NOW,
        adminId,
      ],
    );
    await database.client.query(
      `INSERT INTO competition_rule_versions
         (id,competition_id,version,rule_snapshot,change_summary,created_by_admin_id,created_at)
       VALUES ($1,$2,1,$3::jsonb,'Start rules',$4,$5)`,
      [randomUUID(), competitionId, JSON.stringify(rules), adminId, NOW],
    );
    await database.client.query(
      `INSERT INTO trading_accounts
         (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
          floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,lock_reason,
          rule_snapshot,rule_snapshot_version,created_at,updated_at,version)
       VALUES ($1,$2,$3,'COMPETITION','USD',100000,100000,100000,0,0,0,
               'PENDING',NULL,$4::jsonb,1,$5,$5,0)`,
      [accountId, userId, `PZ-CA-${accountId.slice(0, 8)}`, JSON.stringify(rules), NOW],
    );
    await database.client.query(
      `INSERT INTO competition_entries
         (id,public_entry_id,competition_id,user_id,trading_account_id,participant_type,status,
          registration_sequence,public_alias,rule_version,registered_at,
          maximum_drawdown_percent,created_at,updated_at,version)
       VALUES ($1,$2,$3,$4,$5,'REAL','REGISTERED',1,'Start Trader',1,$6,0,$6,$6,0)`,
      [entryId, `PZ-CE-${entryId.slice(0, 8)}`, competitionId, userId, accountId, NOW],
    );
    await database.client.query(`UPDATE competitions SET status='WAITING_FOR_START' WHERE id=$1`, [
      competitionId,
    ]);
    async function enqueueStart() {
      await database.client.query(
        `INSERT INTO competition_operations
           (id,competition_id,operation_type,deduplication_key,status,attempt_count,available_at,created_at)
         VALUES ($1,$2,'START',$3,'PENDING',0,$4,$4)`,
        [randomUUID(), competitionId, `START:REPLAY:${competitionId}:${now.toISOString()}`, now],
      );
    }
    await enqueueStart();
    const startResult = await worker.runOnce();
    const startOperation = await database.client.query(
      `SELECT status,last_error_code FROM competition_operations
        WHERE competition_id=$1 AND operation_type='START'`,
      [competitionId],
    );
    expect(startResult).toMatchObject({
      operationsAttempted: 1,
      operationsSucceeded: 1,
    });
    expect(startOperation.rows).toEqual([{ status: "SUCCEEDED", last_error_code: null }]);
    const started = await database.client.query<{
      status: string;
      account_status: string;
      entry_status: string;
      starts_at: Date;
      ends_at: Date;
      daily_floor: string;
      drawdown_floor: string;
      started_events: number;
      version: string;
    }>(
      `SELECT competition.status,account.status AS account_status,entry.status AS entry_status,
              competition.starts_at,competition.ends_at,
              daily.daily_floor::text AS daily_floor,
              drawdown.current_floor::text AS drawdown_floor,
              competition.version::text,
              (SELECT count(*)::integer FROM outbox_messages
                WHERE aggregate_id=competition.id AND event_type='CompetitionStarted') AS started_events
         FROM competitions competition
         JOIN competition_entries entry ON entry.competition_id=competition.id
         JOIN trading_accounts account ON account.id=entry.trading_account_id
         JOIN daily_risk_states daily ON daily.trading_account_id=account.id
         JOIN drawdown_states drawdown ON drawdown.trading_account_id=account.id
        WHERE competition.id=$1`,
      [competitionId],
    );
    expect(started.rows).toHaveLength(1);
    expect(started.rows[0]).toMatchObject({
      status: "ACTIVE",
      account_status: "ACTIVE",
      entry_status: "ACTIVE",
      starts_at: NOW,
      ends_at: new Date(NOW.getTime() + 3_600_000),
      daily_floor: "95000.00000000",
      drawdown_floor: "90000.00000000",
      started_events: 1,
    });
    expect(hotAccounts.has(accountId)).toBe(true);
    now = new Date(NOW.getTime() + 1_000);
    await enqueueStart();
    expect(await worker.runOnce()).toMatchObject({
      operationsAttempted: 1,
      operationsSucceeded: 1,
    });
    const replay = await database.client.query<{
      status: string;
      version: string;
      started_events: number;
    }>(
      `SELECT status,version::text,
              (SELECT count(*)::integer FROM outbox_messages
                WHERE aggregate_id=$1 AND event_type='CompetitionStarted') AS started_events
         FROM competitions WHERE id=$1`,
      [competitionId],
    );
    expect(replay.rows[0]).toEqual({
      status: "ACTIVE",
      version: started.rows[0]?.version,
      started_events: 1,
    });
    expect(hotAccounts.size).toBe(1);
  });
});
