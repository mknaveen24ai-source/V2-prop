import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DrizzleCompetitionPrizePayoutService } from "./drizzle-competition-prize-payout-service.js";
import { insertAccountRiskHold, withTransaction } from "@propfirm/database";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const NOW = new Date("2026-09-24T12:00:00.000Z");

describe("Competition cash prize payout authority", () => {
  let database: IsolatedTestDatabase;
  let payouts: DrizzleCompetitionPrizePayoutService;
  let previousEncryptionKey: string | undefined;
  const adminId = randomUUID();
  const approverId = randomUUID();
  const payerId = randomUUID();
  /** P-01 / D-23: review, approval and payment are performed by different admin accounts. */
  const dutyAdmin = (action: string): string =>
    action === "APPROVE"
      ? approverId
      : action === "MARK_PROCESSING" || action === "PAID"
        ? payerId
        : adminId;
  const userId = randomUUID();
  const otherUserId = randomUUID();
  const competitionId = randomUUID();
  const entryId = randomUUID();
  const awardId = randomUUID();
  const cancelledAwardId = randomUUID();
  const cancelledDefinitionId = randomUUID();
  const cancelledValue = { currency: "USD", amount: "10.00" };

  beforeAll(async () => {
    previousEncryptionKey = process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"];
    process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"] = Buffer.from(
      Array.from({ length: 32 }, (_, index) => index + 101),
    ).toString("base64");
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    payouts = new DrizzleCompetitionPrizePayoutService(database.client);
    await database.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,token_version,
          two_factor_enabled,created_at,updated_at,version)
       VALUES ($1,$2,$2,'Prize Admin','SUPER_ADMIN','ACTIVE',1,true,$3,$3,0),
              ($4,$5,$5,'Prize Approver','SUPER_ADMIN','ACTIVE',1,true,$3,$3,0),
              ($6,$7,$7,'Prize Payer','SUPER_ADMIN','ACTIVE',1,true,$3,$3,0)`,
      [
        adminId,
        `${adminId}@admin.example.test`,
        NOW,
        approverId,
        `${approverId}@admin.example.test`,
        payerId,
        `${payerId}@admin.example.test`,
      ],
    );
    for (const [index, id] of [userId, otherUserId].entries()) {
      await database.client.query(
        `INSERT INTO users
           (id,display_number,email_normalized,email_original,email_verified_at,status,
            token_version,created_at,updated_at,version)
         VALUES ($1,$2,$3,$3,$4,'ACTIVE',1,$4,$4,0)`,
        [id, 710 + index, `${id}@example.test`, NOW],
      );
    }
    await database.client.query(
      `INSERT INTO competitions
         (id,public_competition_id,slug,title,description,status,visibility,start_mode,
          registration_opens_at,registration_closes_at,scheduled_start_at,participant_threshold,
          duration_seconds,max_real_participants,real_participant_count,real_entries_per_user,
          eligibility_config,current_rule_version,rank_version,final_rank_validated,
          created_by_admin_id,created_at,updated_at,version)
       VALUES ($1,$2,$3,'Prize test','Cash payout authority test','DRAFT','PUBLIC',
               'FIXED_SCHEDULE',$4,$5,$6,NULL,3600,10,1,1,'{}'::jsonb,1,1,true,$7,$6,$6,0)`,
      [
        competitionId,
        `PZ-COMP-${competitionId.slice(0, 8)}`,
        `prize-${competitionId}`,
        new Date(NOW.getTime() - 3 * 86_400_000),
        new Date(NOW.getTime() - 2 * 86_400_000),
        new Date(NOW.getTime() - 86_400_000),
        adminId,
      ],
    );
    const accountId = randomUUID();
    await database.client.query(
      `INSERT INTO trading_accounts
         (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
          floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,lock_reason,
          rule_snapshot,rule_snapshot_version,created_at,updated_at,version)
       VALUES ($1,$2,$3,'COMPETITION','USD',100000,105000,105000,0,5000,0,'CLOSED',
               NULL,'{}'::jsonb,1,$4,$4,0)`,
      [accountId, userId, `PZ-CA-${accountId.slice(0, 8)}`, NOW],
    );
    await database.client.query(
      `INSERT INTO competition_entries
         (id,public_entry_id,competition_id,user_id,trading_account_id,participant_type,status,
          registration_sequence,public_alias,rule_version,registered_at,final_balance,final_equity,
          maximum_drawdown_percent,created_at,updated_at,version)
       VALUES ($1,$2,$3,$4,$5,'REAL','ENDED',1,'Prize Tester',1,$6,
               105000,105000,2,$6,$6,0)`,
      [entryId, `PZ-CE-${entryId.slice(0, 8)}`, competitionId, userId, accountId, NOW],
    );
    await database.client.query(
      `INSERT INTO competition_rank_projections
         (competition_id,entry_id,participant_type,rank,prize_rank,score,profit_percent,
          net_pnl,maximum_drawdown_percent,prize_eligible,is_final,rank_version,calculated_at)
       VALUES ($1,$2,'REAL',1,1,5,5,5000,2,true,true,1,$3)`,
      [competitionId, entryId, NOW],
    );
    const rewardDefinitionId = randomUUID();
    const configuredValue = { currency: "USD", amount: "125.00" };
    await database.client.query(
      `INSERT INTO competition_reward_definitions
         (id,competition_id,placement_from,placement_to,reward_type,reward_config,
          config_version,created_by_admin_id,created_at)
       VALUES ($1,$2,1,1,'CASH',$3::jsonb,1,$4,$5)`,
      [rewardDefinitionId, competitionId, JSON.stringify(configuredValue), adminId, NOW],
    );
    await database.client.query(
      `INSERT INTO competition_reward_definitions
         (id,competition_id,placement_from,placement_to,reward_type,reward_config,
          config_version,created_by_admin_id,created_at)
       VALUES ($1,$2,1,1,'CASH',$3::jsonb,1,$4,$5)`,
      [cancelledDefinitionId, competitionId, JSON.stringify(cancelledValue), adminId, NOW],
    );
    await database.client.query(`UPDATE competitions SET status='COMPLETED' WHERE id=$1`, [
      competitionId,
    ]);
    await database.client.query(
      `INSERT INTO competition_prize_awards
         (id,competition_id,entry_id,reward_definition_id,user_id,participant_type,
          placement,reward_type,configured_value,source_config_version,status,created_at,version)
       VALUES ($1,$2,$3,$4,$5,'REAL',1,'CASH',$6::jsonb,1,'READY',$7,0)`,
      [
        awardId,
        competitionId,
        entryId,
        rewardDefinitionId,
        userId,
        JSON.stringify(configuredValue),
        NOW,
      ],
    );
    await database.client.query(
      `INSERT INTO competition_prize_awards
         (id,competition_id,entry_id,reward_definition_id,user_id,participant_type,
          placement,reward_type,configured_value,source_config_version,status,created_at,version)
       VALUES ($1,$2,$3,$4,$5,'REAL',1,'CASH',$6::jsonb,1,'READY',$7,0)`,
      [
        cancelledAwardId,
        competitionId,
        entryId,
        cancelledDefinitionId,
        userId,
        JSON.stringify(cancelledValue),
        NOW,
      ],
    );
  }, 30_000);

  afterAll(async () => {
    if (previousEncryptionKey === undefined)
      delete process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"];
    else process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"] = previousEncryptionKey;
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  function request(
    userIdToRequest = userId,
    idempotencyKey = "competition-prize-test-1",
    prizeAwardId = awardId,
  ) {
    return payouts.request({
      userId: userIdToRequest,
      awardId: prizeAwardId,
      destination: {
        asset: "USDT",
        network: "TRON_TRC20",
        wallet: "TWallet_Competition_123",
        confirmWallet: "TWallet_Competition_123",
      },
      idempotencyKey,
      passwordReentryVerified: true,
      requestedAt: NOW,
    });
  }

  it("requires approved KYC, owner authority and review, then posts one balanced ledger transaction", async () => {
    await expect(request(otherUserId)).rejects.toThrow("COMPETITION_PRIZE_AWARD_NOT_FOUND");
    await expect(request()).rejects.toThrow("PAYOUT_KYC_REQUIRED");
    await database.client.query(
      `INSERT INTO kyc_cases (id,user_id,trigger_type,source_challenge_id,status,created_at,version)
       VALUES ($1,$2,'COMPETITION',NULL,'APPROVED',$3,0)`,
      [randomUUID(), userId, NOW],
    );
    const [first, replay] = await Promise.all([request(), request()]);
    expect(replay.id).toBe(first.id);
    expect(first).toMatchObject({
      status: "REQUESTED",
      requestedGrossAmount: "125.00000000",
      traderNetAmount: "125.00000000",
      firmShare: "0.00000000",
    });
    await expect(request(userId, "competition-prize-test-other-key")).resolves.toEqual(first);
    await expect(
      payouts.transition({
        payoutId: first.id,
        expectedVersion: 0n,
        adminId: dutyAdmin("APPROVE"),
        action: "APPROVE",
        reason: "Review required",
        at: NOW,
      }),
    ).rejects.toThrow("PAYOUT_INVALID_STATE");
    let current = await payouts.transition({
      payoutId: first.id,
      expectedVersion: 0n,
      adminId: dutyAdmin("START_REVIEW"),
      action: "START_REVIEW",
      reason: "Evidence review started",
      at: NOW,
    });
    await expect(
      payouts.transition({
        payoutId: first.id,
        expectedVersion: 0n,
        adminId: dutyAdmin("APPROVE"),
        action: "APPROVE",
        reason: "Stale review",
        at: NOW,
      }),
    ).rejects.toThrow("PAYOUT_STALE_REVIEW");
    current = await payouts.transition({
      payoutId: first.id,
      expectedVersion: BigInt(current.version),
      adminId: dutyAdmin("APPROVE"),
      action: "APPROVE",
      reason: "Award and KYC verified",
      at: NOW,
    });
    current = await payouts.transition({
      payoutId: first.id,
      expectedVersion: BigInt(current.version),
      adminId: dutyAdmin("MARK_PROCESSING"),
      action: "MARK_PROCESSING",
      reason: "Provider transfer accepted",
      at: NOW,
    });
    const providerEvidence = {
      payoutId: first.id,
      expectedVersion: BigInt(current.version),
      adminId: payerId,
      provider: "TEST_PROVIDER",
      providerReference: `provider-${first.id}`,
      providerIdempotencyKey: `provider-key-${first.id}`,
      assetQuantity: "125.00000000",
      at: NOW,
    };
    await database.client.query(
      `INSERT INTO payout_provider_transfers
         (id,payout_id,provider,provider_idempotency_key,provider_reference,status,outcome_state,
          request_fingerprint,asset_quantity,asset,network,created_at,updated_at,last_reconciled_at,version)
       VALUES ($1,$2,'TEST_PROVIDER','conflicting-key','conflicting-reference','CONFIRMED',
               'CONFIRMED','conflicting-fingerprint',1,'USDT','TRON_TRC20',$3,$3,$3,0)`,
      [randomUUID(), first.id, NOW],
    );
    await expect(payouts.markPaid(providerEvidence)).rejects.toThrow(
      "PAYOUT_PROVIDER_EVIDENCE_CONFLICT",
    );
    const beforePayment = await database.client.query<{ count: number }>(
      `SELECT count(*)::integer AS count FROM ledger_transactions
        WHERE source_id=$1 AND transaction_type='COMPETITION_PRIZE_PAYOUT'`,
      [first.id],
    );
    expect(beforePayment.rows[0]?.count).toBe(0);
    await database.client.query(`DELETE FROM payout_provider_transfers WHERE payout_id=$1`, [
      first.id,
    ]);
    const paid = await payouts.markPaid(providerEvidence);
    expect(paid.status).toBe("PAID");
    await expect(payouts.markPaid(providerEvidence)).resolves.toEqual(paid);
    await expect(
      payouts.markPaid({ ...providerEvidence, providerReference: "different-reference" }),
    ).rejects.toThrow("PAYOUT_PROVIDER_EVIDENCE_CONFLICT");
    await expect(
      payouts.markPaid({ ...providerEvidence, assetQuantity: "124.00000000" }),
    ).rejects.toThrow("PAYOUT_PROVIDER_EVIDENCE_CONFLICT");
    const settled = await database.client.query<{
      award_status: string;
      payout_count: number;
      ledger_count: number;
      debit_total: string;
      credit_total: string;
      transfer_count: number;
    }>(
      `SELECT award.status AS award_status,
              (SELECT count(*)::integer FROM payout_requests WHERE competition_prize_award_id=$1) AS payout_count,
              (SELECT count(*)::integer FROM ledger_transactions
                WHERE source_id=$2 AND transaction_type='COMPETITION_PRIZE_PAYOUT') AS ledger_count,
              (SELECT coalesce(sum(amount),0)::text FROM ledger_entries
                WHERE ledger_transaction_id IN (SELECT id FROM ledger_transactions WHERE source_id=$2)
                  AND direction='DEBIT') AS debit_total,
              (SELECT coalesce(sum(amount),0)::text FROM ledger_entries
                WHERE ledger_transaction_id IN (SELECT id FROM ledger_transactions WHERE source_id=$2)
                  AND direction='CREDIT') AS credit_total,
              (SELECT count(*)::integer FROM payout_provider_transfers WHERE payout_id=$2) AS transfer_count
         FROM competition_prize_awards award WHERE award.id=$1`,
      [awardId, first.id],
    );
    expect(settled.rows[0]).toEqual({
      award_status: "FULFILLED",
      payout_count: 1,
      ledger_count: 1,
      debit_total: "125.00000000",
      credit_total: "125.00000000",
      transfer_count: 1,
    });

    const cancelledRequest = await request(
      userId,
      "competition-prize-test-cancelled",
      cancelledAwardId,
    );
    const underReview = await payouts.transition({
      payoutId: cancelledRequest.id,
      expectedVersion: 0n,
      adminId: dutyAdmin("START_REVIEW"),
      action: "START_REVIEW",
      reason: "Checking current KYC approval",
      at: NOW,
    });
    await database.client.query(
      `UPDATE kyc_cases SET status='REJECTED' WHERE user_id=$1 AND trigger_type='COMPETITION'`,
      [userId],
    );
    await expect(
      payouts.transition({
        payoutId: cancelledRequest.id,
        expectedVersion: BigInt(underReview.version),
        adminId: dutyAdmin("APPROVE"),
        action: "APPROVE",
        reason: "KYC has been revoked",
        at: NOW,
      }),
    ).rejects.toThrow("PAYOUT_KYC_REQUIRED");
    const cancelled = await payouts.transition({
      payoutId: cancelledRequest.id,
      expectedVersion: BigInt(underReview.version),
      adminId: dutyAdmin("CANCEL"),
      action: "CANCEL",
      reason: "KYC approval was revoked",
      at: NOW,
    });
    expect(cancelled.status).toBe("CANCELLED");
    const cancelledAward = await database.client.query<{ status: string; ledger_count: number }>(
      `SELECT award.status,
              (SELECT count(*)::integer FROM ledger_transactions
                WHERE source_id=$2 AND transaction_type='COMPETITION_PRIZE_PAYOUT') AS ledger_count
         FROM competition_prize_awards award WHERE award.id=$1`,
      [cancelledAwardId, cancelledRequest.id],
    );
    expect(cancelledAward.rows[0]).toEqual({ status: "FAILED", ledger_count: 0 });
  });

  it("checks the entry account's shared risk hold first, under its lock, before any prize authority", async () => {
    const entry = await database.client.query<{ trading_account_id: string }>(
      "SELECT trading_account_id FROM competition_entries WHERE id=$1",
      [entryId],
    );
    const accountId = entry.rows[0]!.trading_account_id;
    await withTransaction(database.client.pool, (tx) =>
      insertAccountRiskHold(tx, {
        id: randomUUID(),
        tradingAccountId: accountId,
        holdKind: "EPOCH_SUPERSEDED_BREACH",
        sourceKey: `${accountId}:prize-hold`,
        continuityEpochId: null,
        affectedFrom: NOW,
        affectedUntil: null,
        evidence: { kind: "EPOCH_SUPERSEDED_BREACH", fixture: "competition-prize" },
        createdAt: NOW,
      }),
    );
    await expect(request(userId, "competition-prize-held", cancelledAwardId)).rejects.toMatchObject(
      { code: "ACCOUNT_RISK_HOLD_PENDING" },
    );
  });
});
