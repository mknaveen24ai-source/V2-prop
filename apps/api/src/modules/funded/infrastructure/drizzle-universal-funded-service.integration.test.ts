import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterEach, afterAll, beforeAll, describe, expect, it } from "vitest";
import { DrizzleUniversalFundedService } from "./drizzle-universal-funded-service.js";
import { insertAccountRiskHold } from "@propfirm/database";
import type { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import { RiskHoldsService } from "../../risk-holds/risk-holds.service.js";

const USER_ID = "53000000-0000-4000-8000-000000000001";
const NOW = new Date("2026-09-21T09:00:00.000Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

describe("Days 53-54 Universal Funded runtime", () => {
  let database: IsolatedTestDatabase;
  let service: DrizzleUniversalFundedService;
  let productId: string;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
    service = new DrizzleUniversalFundedService(database.client);
    await database.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,530001,'funded@example.test','funded@example.test','ACTIVE',$2,$2)`,
      [USER_ID, NOW],
    );
    const product = await database.client.query<{ id: string } & Record<string, unknown>>(
      "SELECT id FROM challenge_products WHERE account_size=10000 AND billing_kind='WEEKLY' AND status='ACTIVE' ORDER BY id LIMIT 1",
      [],
    );
    productId = product.rows[0]?.id ?? "";
    if (productId.length === 0) throw new Error("Current weekly 10K product missing");
    await database.client.query(
      `INSERT INTO display_id_counters(namespace,next_value,updated_at)
       VALUES ('FUNDED',5301,$1)
       ON CONFLICT(namespace) DO UPDATE SET next_value=EXCLUDED.next_value,updated_at=EXCLUDED.updated_at`,
      [NOW],
    );
    await database.client.query(
      "UPDATE platform_limits SET max_funded_accounts_per_user=1 WHERE id=1",
      [],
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
      await database.destroy();
    }
  });

  async function seedPassedChallenge(): Promise<string> {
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
      [checkoutId, randomUUID(), USER_ID, productId, randomUUID(), randomUUID(), NOW],
    );
    await database.client.query(
      `INSERT INTO challenge_orders
         (id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,
          base_amount,discount_amount,final_amount,currency,code_application_type,status,
          created_at,updated_at,completed_at,version)
       VALUES ($1,$2,$3,$4,$5,'{}',10,0,10,'USD','NONE','COMPLETED',$6,$6,$6,0)`,
      [orderId, randomUUID(), checkoutId, USER_ID, productId, NOW],
    );
    await database.client.query(
      `INSERT INTO challenges
         (id,user_id,challenge_order_id,challenge_type,challenge_model_id,model_rule_version_id,
          original_account_size,product_version,current_phase_number,status,created_at,completed_at,version)
       VALUES ($1,$2,$3,'ONE_STEP',NULL,NULL,5000,1,1,'PASSED',$4,$4,1)`,
      [challengeId, USER_ID, orderId, NOW],
    );
    await database.client.query(
      `INSERT INTO kyc_cases
         (id,user_id,trigger_type,source_challenge_id,status,created_at,submitted_at,reviewed_at,version)
       VALUES ($1,$2,'CHALLENGE',$3,'APPROVED',$4,$4,$4,3)`,
      [randomUUID(), USER_ID, challengeId, NOW],
    );
    return challengeId;
  }

  async function runtimeCounts() {
    return (
      await database.client.query<
        { accounts: number; instances: number; drawdowns: number; daily: number } & Record<
          string,
          unknown
        >
      >(
        `SELECT
           (SELECT COUNT(*)::int FROM trading_accounts WHERE purpose='FUNDED') AS accounts,
           (SELECT COUNT(*)::int FROM funded_account_instances) AS instances,
           (SELECT COUNT(*)::int FROM drawdown_states d JOIN trading_accounts t ON t.id=d.trading_account_id WHERE t.purpose='FUNDED') AS drawdowns,
           (SELECT COUNT(*)::int FROM daily_risk_states d JOIN trading_accounts t ON t.id=d.trading_account_id WHERE t.purpose='FUNDED') AS daily`,
        [],
      )
    ).rows[0];
  }

  // Phase 10: approval creates the Funded shell only. The trading account, instance and the static
  // 2% floor appear when the paid FUNDED subscription activates it (billing `FA-1..FA-23`).
  it("creates only the Funded shell, replays it, and gives every approved source its own shell with no free activation", async () => {
    const firstChallenge = await seedPassedChallenge();
    const first = await service.ensureForApprovedChallenge(firstChallenge, NOW);
    const replay = await service.ensureForApprovedChallenge(firstChallenge, NOW);
    expect(first).toMatchObject({
      mode: "UNIVERSAL",
      originalFundedSize: "5000.00000000",
      tradingAccountId: null,
    });
    expect(first.status).not.toBe("ACTIVE");
    expect(replay).toEqual(first);
    expect(await runtimeCounts()).toEqual({ accounts: 0, instances: 0, drawdowns: 0, daily: 0 });
    // The retired 30 day columns are never written.
    expect(
      (
        await database.client.query(
          "SELECT last_closed_trade_at,inactivity_deadline_at FROM funded_accounts WHERE id=$1",
          [first.fundedAccountId],
        )
      ).rows[0],
    ).toEqual({ last_closed_trade_at: null, inactivity_deadline_at: null });

    // A second approved source is not queued behind the first and is not activated either: the
    // per-user capacity release that `activatePending` used to perform is retired.
    const secondChallenge = await seedPassedChallenge();
    const second = await service.ensureForApprovedChallenge(secondChallenge, NOW);
    expect(second).toMatchObject({ mode: "UNIVERSAL", tradingAccountId: null });
    expect(second.fundedAccountId).not.toBe(first.fundedAccountId);
    for (const shell of [first, second])
      await expect(service.activatePending(shell.fundedAccountId, NOW)).rejects.toMatchObject({
        code: "FUNDED_ACTIVATION_NOT_ALLOWED",
      });
    expect(await runtimeCounts()).toEqual({ accounts: 0, instances: 0, drawdowns: 0, daily: 0 });
    expect(
      (
        await database.client.query<{ active: number } & Record<string, unknown>>(
          "SELECT COUNT(*)::int AS active FROM funded_accounts WHERE status='ACTIVE'",
          [],
        )
      ).rows[0]?.active,
    ).toBe(0);
  });

  it("an unmapped one-step source still gets only a shell, with no funded target or risk state", async () => {
    await database.client.query(
      "UPDATE platform_limits SET max_funded_accounts_per_user=10 WHERE id=1",
      [],
    );
    const { challengeId } = await seedPassedSource();
    const funded = await service.ensureForApprovedChallenge(challengeId, NOW);
    expect(funded).toMatchObject({ mode: "UNIVERSAL", tradingAccountId: null });
    expect(await fundedCount(challengeId)).toBe(1);
    expect(await runtimeCounts()).toEqual({ accounts: 0, instances: 0, drawdowns: 0, daily: 0 });
  });

  async function seedPassedSource() {
    const challengeId = await seedPassedChallenge(),
      phaseId = randomUUID(),
      tradeId = randomUUID();
    const rule = {
      businessModel: "ONE_STEP_2026_10",
      dailyLossPercent: "2.00000000",
      maxDrawdownPercent: "4.00000000",
    };
    await database.client.query(
      `INSERT INTO challenge_phases (id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at) VALUES ($1,$2,1,$3::jsonb,12,'PASSED',$4)`,
      [phaseId, challengeId, JSON.stringify(rule), NOW],
    );
    await database.client.query(
      `INSERT INTO trading_accounts (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,version) VALUES ($1,$2,$3,'CHALLENGE','USD',5000,5600,5600,0,600,0,'CLOSED',$4::jsonb,1,$5,$5,1)`,
      [tradeId, USER_ID, `SOURCE-${tradeId}`, JSON.stringify(rule), NOW],
    );
    await database.client.query(
      `INSERT INTO challenge_phase_attempts (id,challenge_phase_id,attempt_number,trading_account_id,public_account_id,base_public_number,status,created_at,version) VALUES ($1,$2,1,$3,$4,999001,'PASSED',$5,1)`,
      [randomUUID(), phaseId, tradeId, `SOURCE-${tradeId}`, NOW],
    );
    return { challengeId, tradeId };
  }

  function holdSource(tradeId: string) {
    return (executor: Parameters<typeof insertAccountRiskHold>[0]) =>
      insertAccountRiskHold(executor, {
        id: randomUUID(),
        tradingAccountId: tradeId,
        holdKind: "EPOCH_SUPERSEDED_BREACH",
        sourceKey: `${tradeId}:funded-hold`,
        continuityEpochId: null,
        affectedFrom: NOW,
        affectedUntil: null,
        evidence: { kind: "EPOCH_SUPERSEDED_BREACH", fixture: "funded-activation" },
        createdAt: NOW,
      });
  }

  async function fundedCount(challengeId: string) {
    return (
      await database.client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM funded_accounts WHERE source_challenge_id=$1",
        [challengeId],
      )
    ).rows[0]!.n;
  }

  it("refuses funded activation while the source evaluation has a pending risk hold", async () => {
    await database.client.query(
      "UPDATE platform_limits SET max_funded_accounts_per_user=10 WHERE id=1",
      [],
    );
    const { challengeId, tradeId } = await seedPassedSource();
    const client = await database.client.pool.connect();
    try {
      await holdSource(tradeId)(client);
    } finally {
      client.release();
    }
    await expect(service.ensureForApprovedChallenge(challengeId, NOW)).rejects.toMatchObject({
      code: "ACCOUNT_RISK_HOLD_PENDING",
    });
    expect(await fundedCount(challengeId)).toBe(0);
  });

  it("serializes funded activation racing a hold on the source evaluation", async () => {
    await database.client.query(
      "UPDATE platform_limits SET max_funded_accounts_per_user=10 WHERE id=1",
      [],
    );
    const { challengeId, tradeId } = await seedPassedSource();
    const client = await database.client.pool.connect();
    let outcome!: Promise<string>;
    try {
      await client.query("BEGIN");
      await holdSource(tradeId)(client);
      outcome = service.ensureForApprovedChallenge(challengeId, NOW).then(
        () => "ACTIVATED",
        (error: { code?: string }) => error.code ?? "UNKNOWN",
      );
      await new Promise((resolve) => setTimeout(resolve, 250));
      await client.query("COMMIT");
    } finally {
      client.release();
    }
    expect(await outcome).toBe("ACCOUNT_RISK_HOLD_PENDING");
    expect(await fundedCount(challengeId)).toBe(0);
  });

  it("resumes the deferred funded activation once an authorized review resolves the hold", async () => {
    await database.client.query(
      "UPDATE platform_limits SET max_funded_accounts_per_user=10 WHERE id=1",
      [],
    );
    const { challengeId, tradeId } = await seedPassedSource();
    const client = await database.client.pool.connect();
    try {
      await holdSource(tradeId)(client);
    } finally {
      client.release();
    }
    await expect(service.ensureForApprovedChallenge(challengeId, NOW)).rejects.toMatchObject({
      code: "ACCOUNT_RISK_HOLD_PENDING",
    });
    const adminId = randomUUID();
    await database.client.query(
      `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES($1,$2,$2,'Risk Reviewer','SUPER_ADMIN','ACTIVE',$3,$3)`,
      [adminId, `${adminId}@risk.test`, NOW],
    );
    const hold = await database.client.query<{ id: string }>(
      "SELECT id FROM account_risk_holds WHERE trading_account_id=$1",
      [tradeId],
    );
    const reviews = new RiskHoldsService({
      database: database.client,
    } as unknown as RuntimeClients);
    const resolved = await reviews.resolve(
      hold.rows[0]!.id,
      {
        decision: "NO_CLAIM",
        category: "EVIDENCE_INVALID",
        reason: "The captured quote was a provider error later withdrawn by the provider",
        evidence: {
          summary: "Provider correction notice withdrew the decisive EURUSD tick",
          references: ["provider-correction://2026-09-21/EURUSD"],
        },
        expectedVersion: "0",
        idempotencyKey: randomUUID(),
      },
      {
        actorId: adminId,
        actorRole: "SUPER_ADMIN",
        sessionId: randomUUID(),
        requestId: randomUUID(),
        correlationId: null,
      },
      NOW,
    );
    expect(resolved).toMatchObject({
      status: "RESOLVED_NO_CLAIM",
      fundedActivationsResumed: [challengeId],
      fundedActivationsDeferred: [],
    });
    expect(await fundedCount(challengeId)).toBe(1);
  });
});
