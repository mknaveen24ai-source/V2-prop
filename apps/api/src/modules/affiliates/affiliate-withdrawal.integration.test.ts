/**
 * V50 (withdrawal finance): request, reserve, decide and record evidence on a real PostgreSQL schema
 * (design 4.3, 5, 7.1). Nothing here sends funds: the tests record requests, reservations, decisions
 * and transfer evidence only.
 */
import { withTransaction } from "@propfirm/database";
import { setDatabaseRiskClock, type IsolatedTestDatabase } from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AffiliateAttributionService } from "./affiliate-attribution-service.js";
import { AffiliateCommissionService } from "./affiliate-commission-service.js";
import { AffiliateWithdrawalService } from "./affiliate-withdrawal-service.js";
import {
  openFactoryDatabase,
  seedAdmin,
  seedAffiliate,
  seedRollingObligation,
  seedUser,
  type SeededAdmin,
  type SeededAffiliate,
} from "./affiliate-test-fixtures.js";

const T0 = new Date("2026-11-03T12:00:00.000Z"); // a Tuesday
const WALLET = "TFEkR6zNmD3JzRTSuRPDDjWx8QnfxG6Egv";
const destination = (wallet = WALLET) => ({
  asset: "USDT" as const,
  network: "TRC20",
  wallet,
  confirmWallet: wallet,
});
const hex = (seed: string) => seed.repeat(64).slice(0, 64);

describe("affiliate withdrawals (V50)", () => {
  let db: IsolatedTestDatabase;
  let admin: SeededAdmin;
  let withdrawals: AffiliateWithdrawalService;
  let serial = 0;
  const attribution = new AffiliateAttributionService();
  const commission = new AffiliateCommissionService();

  const tx = <T>(operation: Parameters<typeof withTransaction<T>>[1]) =>
    withTransaction(db.client.pool, operation);

  /** An affiliate with `unitPrice` x 1 week of FIRST_PURCHASE settled: commission = 40% of it. */
  async function affiliateWithCommission(unitPrice: string): Promise<{
    affiliate: SeededAffiliate;
    buyer: string;
    periodId: string;
  }> {
    serial += 1;
    const affiliate = await seedAffiliate(db, T0, `WDRAW${serial}X`);
    const buyer = await seedUser(db, T0);
    const period = (
      await tx((t) =>
        attribution.recordCode(t, { buyerUserId: buyer, code: affiliate.code, source: "CHECKOUT" }),
      )
    ).period;
    await recognize(affiliate, buyer, period.id, unitPrice, "FIRST_PURCHASE");
    return { affiliate, buyer, periodId: period.id };
  }

  async function recognize(
    affiliate: SeededAffiliate,
    buyer: string,
    periodId: string,
    unitPrice: string,
    category: "FIRST_PURCHASE" | "ORDINARY_RENEWAL",
  ) {
    const seeded = await seedRollingObligation(db, {
      userId: buyer,
      at: T0,
      weeks: 1,
      unitPrice,
      category,
      attribution: { periodId, codeId: affiliate.codeId },
    });
    return tx((t) =>
      commission.recognizeInTransaction(t, {
        payment: { id: seeded.paymentId },
        obligation: { id: seeded.obligationId },
        now: T0,
        ledgerReceiptId: null,
      }),
    );
  }

  async function counters(affiliateId: string) {
    return (
      await db.client.query<{ recognized: string; reserved: string; paid: string }>(
        `SELECT commission_recognized::text AS recognized, withdrawal_reserved::text AS reserved, withdrawal_paid::text AS paid
           FROM affiliate_renewal_progress WHERE affiliate_id=$1`,
        [affiliateId],
      )
    ).rows[0];
  }

  async function lockWaiters(minimum: number): Promise<number> {
    const deadline = Date.now() + 5000;
    let count = 0;
    while (Date.now() < deadline) {
      const rows = await db.client.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM pg_stat_activity
          WHERE pid <> pg_backend_pid() AND wait_event_type='Lock' AND state='active'
            AND query LIKE '%affiliate_renewal_progress%'`,
        [],
      );
      count = Number(rows.rows[0]?.n ?? 0);
      if (count >= minimum) return count;
      await new Promise((resolve) => setImmediate(resolve));
    }
    return count;
  }

  /** Holds the progress row lock of `affiliateId` until released (the barrier of the race cases). */
  function holdProgressLock(affiliateId: string) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let held!: () => void;
    const acquired = new Promise<void>((resolve) => {
      held = resolve;
    });
    const done = tx(async (t) => {
      await t.query(
        "SELECT affiliate_id FROM affiliate_renewal_progress WHERE affiliate_id=$1 FOR UPDATE",
        [affiliateId],
      );
      held();
      await gate;
    });
    return { acquired, release, done };
  }

  beforeAll(async () => {
    db = await openFactoryDatabase();
    await setDatabaseRiskClock(db, T0);
    admin = await seedAdmin(db, T0);
    withdrawals = new AffiliateWithdrawalService(db.client);
  }, 60_000);
  afterAll(async () => {
    await db.close();
    await db.destroy();
  });

  it("refuses 99.99999999, accepts 100.00000000 on any weekday, available right after settlement", async () => {
    const { affiliate } = await affiliateWithCommission("1000.00000000"); // 40% = 400 available upfront
    expect((await withdrawals.balanceForUser(affiliate.userId))?.available).toBe("400.00000000");
    const request = (amount: string, key: string) =>
      withdrawals.request(affiliate.userId, {
        amount,
        destination: destination(),
        idempotencyKey: key,
      });
    await expect(request("99.99999999", "below-minimum-key")).rejects.toMatchObject({
      code: "WITHDRAWAL_BELOW_MINIMUM",
    });
    await expect(request("-1.00000000", "negative-key-00")).rejects.toMatchObject({
      code: "WITHDRAWAL_BELOW_MINIMUM",
    });
    await expect(request("abc", "garbage-key-000")).rejects.toMatchObject({
      code: "WITHDRAWAL_AMOUNT_INVALID",
    });
    await expect(request("100.123456789", "scale-key-0000")).rejects.toMatchObject({
      code: "WITHDRAWAL_AMOUNT_INVALID",
    });
    for (const [day, instant] of [
      ["Sunday", "2026-11-01T03:00:00Z"],
      ["Monday", "2026-11-02T00:00:00Z"],
      ["Saturday", "2026-11-07T23:59:59Z"],
    ] as const) {
      await setDatabaseRiskClock(db, new Date(instant));
      const created = await request("100.00000000", `weekday-${day}-key`);
      expect(created.replayed).toBe(false);
      expect(created.withdrawal).toMatchObject({
        status: "REQUESTED",
        amount: "100.00000000",
        version: 0,
      });
    }
    await setDatabaseRiskClock(db, T0);
    expect(await counters(affiliate.affiliateId)).toMatchObject({
      recognized: "400.00000000",
      reserved: "300.00000000",
      paid: "0.00000000",
    });
    expect((await withdrawals.balanceForUser(affiliate.userId))?.available).toBe("100.00000000");
  });

  it("refuses more than the available amount and replays by idempotency key", async () => {
    const { affiliate } = await affiliateWithCommission("300.00000000"); // 120 available
    const request = (amount: string, key: string, wallet?: string) =>
      withdrawals.request(affiliate.userId, {
        amount,
        destination: destination(wallet),
        idempotencyKey: key,
      });
    await expect(request("120.00000001", "too-much-key-0")).rejects.toMatchObject({
      code: "WITHDRAWAL_INSUFFICIENT_AVAILABLE",
    });
    const first = await request("100.00000000", "replay-key-0001");
    const again = await request("100.00000000", "replay-key-0001");
    expect(again).toMatchObject({ replayed: true });
    expect(again.withdrawal.id).toBe(first.withdrawal.id);
    await expect(request("110.00000000", "replay-key-0001")).rejects.toMatchObject({
      code: "IDEMPOTENCY_CONFLICT",
    });
    await expect(
      request("100.00000000", "replay-key-0001", "TBdr7E9UK66ueBTwujsB4mFaqkP84MwG1d"),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    // 20 left: a further 100 is refused, and exactly one row exists.
    await expect(request("100.00000000", "second-key-0002")).rejects.toMatchObject({
      code: "WITHDRAWAL_INSUFFICIENT_AVAILABLE",
    });
    expect(await withdrawals.listForUser(affiliate.userId)).toHaveLength(1);
    expect(await counters(affiliate.affiliateId)).toMatchObject({ reserved: "100.00000000" });
  });

  it("a customer whose account is closed or expired leaves the liability payable", async () => {
    const { affiliate, buyer } = await affiliateWithCommission("300.00000000");
    await db.client.query(
      "UPDATE weekly_subscriptions SET billing_state='EVALUATION_EXPIRED' WHERE user_id=$1",
      [buyer],
    );
    const created = await withdrawals.request(affiliate.userId, {
      amount: "100.00000000",
      destination: destination(),
      idempotencyKey: "closure-key-0001",
    });
    expect(created.withdrawal.status).toBe("REQUESTED");
  });

  it("never exposes or stores the wallet in clear text", async () => {
    const { affiliate } = await affiliateWithCommission("300.00000000");
    const created = await withdrawals.request(affiliate.userId, {
      amount: "100.00000000",
      destination: destination(),
      idempotencyKey: "wallet-key-0001",
    });
    expect(JSON.stringify(created.withdrawal)).not.toContain(WALLET);
    expect(created.withdrawal).toMatchObject({
      destinationNetwork: "TRON_TRC20",
      destinationAsset: "USDT",
    });
    expect(created.withdrawal.walletHashTail).toHaveLength(4);
    const stored = await db.client.query<{ wallet_address_encrypted: string }>(
      "SELECT wallet_address_encrypted FROM affiliate_withdrawal_requests WHERE id=$1",
      [created.withdrawal.id],
    );
    expect(stored.rows[0]?.wallet_address_encrypted).toMatch(/^v1:/);
    expect(stored.rows[0]?.wallet_address_encrypted).not.toContain(WALLET);
  });

  it("RACE-10: two requests over the available amount, one fails, lock wait proven", async () => {
    const { affiliate } = await affiliateWithCommission("300.00000000"); // 120 available
    const holder = holdProgressLock(affiliate.affiliateId);
    await holder.acquired;
    const settle = (key: string) =>
      withdrawals
        .request(affiliate.userId, {
          amount: "100.00000000",
          destination: destination(),
          idempotencyKey: key,
        })
        .then(
          (value) => ({ ok: true as const, value }),
          (error: unknown) => ({ ok: false as const, error }),
        );
    const a = settle("race10-key-a001");
    const b = settle("race10-key-b001");
    expect(await lockWaiters(2)).toBeGreaterThanOrEqual(2);
    holder.release();
    await holder.done;
    const results = await Promise.all([a, b]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const failed = results.find((r) => !r.ok);
    expect(failed && !failed.ok ? (failed.error as { code?: string }).code : null).toBe(
      "WITHDRAWAL_INSUFFICIENT_AVAILABLE",
    );
    expect(await counters(affiliate.affiliateId)).toMatchObject({ reserved: "100.00000000" });
  });

  it("RACE-11: a withdrawal and a recognition race for the progress row without deadlock", async () => {
    const { affiliate, buyer, periodId } = await affiliateWithCommission("300.00000000");
    const holder = holdProgressLock(affiliate.affiliateId);
    await holder.acquired;
    const seeded = await seedRollingObligation(db, {
      userId: buyer,
      at: T0,
      weeks: 1,
      unitPrice: "100.00000000",
      category: "ORDINARY_RENEWAL",
      attribution: { periodId, codeId: affiliate.codeId },
    });
    const withdrawal = withdrawals.request(affiliate.userId, {
      amount: "100.00000000",
      destination: destination(),
      idempotencyKey: "race11-key-0001",
    });
    const recognition = tx((t) =>
      commission.recognizeInTransaction(t, {
        payment: { id: seeded.paymentId },
        obligation: { id: seeded.obligationId },
        now: T0,
        ledgerReceiptId: null,
      }),
    );
    expect(await lockWaiters(2)).toBeGreaterThanOrEqual(2);
    holder.release();
    await holder.done;
    await expect(Promise.all([withdrawal, recognition])).resolves.toBeDefined();
    // 120 + 5% of 100 = 125 recognized, 100 reserved.
    expect(await counters(affiliate.affiliateId)).toMatchObject({
      recognized: "125.00000000",
      reserved: "100.00000000",
    });
  });

  it("decide: approve once, duplicate approval conflicts, reject releases the reservation exactly once", async () => {
    const { affiliate } = await affiliateWithCommission("1000.00000000");
    const make = (key: string) =>
      withdrawals.request(affiliate.userId, {
        amount: "100.00000000",
        destination: destination(),
        idempotencyKey: key,
      });
    const one = (await make("decide-key-0001")).withdrawal;
    await expect(
      withdrawals.decide(admin.adminId, one.id, {
        action: "APPROVE",
        reason: "ok",
        expectedVersion: 0,
      }),
    ).rejects.toMatchObject({
      code: "WITHDRAWAL_REASON_INVALID",
    });
    await expect(
      withdrawals.decide(admin.adminId, one.id, {
        action: "APPROVE",
        reason: "checked",
        expectedVersion: 5,
      }),
    ).rejects.toMatchObject({
      code: "WITHDRAWAL_VERSION_CONFLICT",
    });
    const approved = await withdrawals.decide(admin.adminId, one.id, {
      action: "APPROVE",
      reason: "checked",
      expectedVersion: 0,
    });
    expect(approved).toMatchObject({
      status: "APPROVED",
      version: 1,
      decidedByAdminId: admin.adminId,
    });
    await expect(
      withdrawals.decide(admin.adminId, one.id, {
        action: "APPROVE",
        reason: "checked",
        expectedVersion: 0,
      }),
    ).rejects.toMatchObject({
      code: "WITHDRAWAL_VERSION_CONFLICT",
    });
    await expect(
      withdrawals.decide(admin.adminId, one.id, {
        action: "APPROVE",
        reason: "checked",
        expectedVersion: 1,
      }),
    ).rejects.toMatchObject({
      code: "WITHDRAWAL_STATE_INVALID",
    });
    expect((await counters(affiliate.affiliateId))?.reserved).toBe("100.00000000");

    const rejected = await withdrawals.decide(admin.adminId, one.id, {
      action: "REJECT",
      reason: "changed mind",
      expectedVersion: 1,
    });
    expect(rejected.status).toBe("REJECTED");
    expect((await counters(affiliate.affiliateId))?.reserved).toBe("0.00000000");
    await expect(
      withdrawals.decide(admin.adminId, one.id, {
        action: "REJECT",
        reason: "again again",
        expectedVersion: 2,
      }),
    ).rejects.toMatchObject({
      code: "WITHDRAWAL_STATE_INVALID",
    });
    expect((await counters(affiliate.affiliateId))?.reserved).toBe("0.00000000");

    const direct = (await make("decide-key-0002")).withdrawal;
    const refused = await withdrawals.decide(admin.adminId, direct.id, {
      action: "REJECT",
      reason: "not eligible",
      expectedVersion: 0,
    });
    expect(refused.status).toBe("REJECTED");
    expect((await counters(affiliate.affiliateId))?.reserved).toBe("0.00000000");
  });

  it("evidence: SENT_UNCONFIRMED then a retry never creates a second sent attempt; CONFIRMED pays once", async () => {
    const { affiliate } = await affiliateWithCommission("1000.00000000");
    const create = async (key: string) => {
      const row = (
        await withdrawals.request(affiliate.userId, {
          amount: "100.00000000",
          destination: destination(),
          idempotencyKey: key,
        })
      ).withdrawal;
      return withdrawals.decide(admin.adminId, row.id, {
        action: "APPROVE",
        reason: "approved",
        expectedVersion: 0,
      });
    };
    const w = await create("evidence-key-001");
    await expect(
      withdrawals.recordAttempt(admin.adminId, w.id, {
        outcome: "NOT_SENT_PROVEN",
        evidenceFingerprint: hex("1"),
      }),
    ).rejects.toMatchObject({ code: "WITHDRAWAL_STATE_INVALID" });
    await expect(
      withdrawals.recordAttempt(admin.adminId, w.id, {
        outcome: "CONFIRMED",
        providerReference: "not-a-hash",
        evidenceFingerprint: hex("2"),
      }),
    ).rejects.toMatchObject({ code: "WITHDRAWAL_EVIDENCE_INVALID" });
    await expect(
      withdrawals.recordAttempt(admin.adminId, w.id, {
        outcome: "CONFIRMED",
        evidenceFingerprint: hex("2"),
      }),
    ).rejects.toMatchObject({ code: "WITHDRAWAL_EVIDENCE_INVALID" });

    const sent = await withdrawals.recordAttempt(admin.adminId, w.id, {
      outcome: "SENT_UNCONFIRMED",
      providerReference: hex("a"),
      evidenceFingerprint: hex("3"),
    });
    expect(sent.withdrawal.status).toBe("PAYMENT_UNKNOWN");
    expect(sent.attempt).toMatchObject({ attemptNumber: 1, outcome: "SENT_UNCONFIRMED" });
    const retry = await withdrawals.recordAttempt(admin.adminId, w.id, {
      outcome: "SENT_UNCONFIRMED",
      providerReference: hex("a"),
      evidenceFingerprint: hex("4"),
    });
    expect(retry).toMatchObject({ replayed: true });
    expect(retry.attempt.id).toBe(sent.attempt.id);
    expect(await withdrawals.attempts(w.id)).toHaveLength(1);
    // A reservation is still held (no money moved).
    expect(await counters(affiliate.affiliateId)).toMatchObject({
      reserved: "100.00000000",
      paid: "0.00000000",
    });

    const confirmed = await withdrawals.recordAttempt(admin.adminId, w.id, {
      outcome: "CONFIRMED",
      providerReference: hex("a"),
      evidenceFingerprint: hex("5"),
    });
    expect(confirmed.withdrawal).toMatchObject({ status: "PAID", settlementReference: hex("a") });
    expect(confirmed.withdrawal.ledgerTransactionId).not.toBeNull();
    expect(await counters(affiliate.affiliateId)).toMatchObject({
      reserved: "0.00000000",
      paid: "100.00000000",
    });
    const journal = await db.client.query<{ scope: string; direction: string; amount: string }>(
      `SELECT e.ledger_scope AS scope, e.direction, e.amount::text FROM ledger_entries e
         JOIN ledger_transactions l ON l.id=e.ledger_transaction_id WHERE l.idempotency_key=$1 ORDER BY e.ledger_scope`,
      [`affiliate-withdrawal:${w.id}`],
    );
    expect(journal.rows).toEqual([
      { scope: "AFFILIATE_PAYABLE", direction: "DEBIT", amount: "100.00000000" },
      { scope: "AFFILIATE_PAYOUT_CLEARING", direction: "CREDIT", amount: "100.00000000" },
    ]);
    const replay = await withdrawals.recordAttempt(admin.adminId, w.id, {
      outcome: "CONFIRMED",
      providerReference: hex("a"),
      evidenceFingerprint: hex("5"),
    });
    expect(replay).toMatchObject({ replayed: true });
    expect(await withdrawals.attempts(w.id)).toHaveLength(2);
    await expect(
      withdrawals.recordAttempt(admin.adminId, w.id, {
        outcome: "SENT_UNCONFIRMED",
        evidenceFingerprint: hex("6"),
      }),
    ).resolves.toMatchObject({ replayed: true });
    await expect(
      withdrawals.recordAttempt(admin.adminId, w.id, {
        outcome: "NOT_SENT_PROVEN",
        evidenceFingerprint: hex("7"),
      }),
    ).rejects.toMatchObject({ code: "WITHDRAWAL_STATE_INVALID" });

    // The same transaction reference cannot settle a second withdrawal.
    const other = await create("evidence-key-002");
    await expect(
      withdrawals.recordAttempt(admin.adminId, other.id, {
        outcome: "CONFIRMED",
        providerReference: hex("a"),
        evidenceFingerprint: hex("8"),
      }),
    ).rejects.toMatchObject({ code: "WITHDRAWAL_REFERENCE_ALREADY_USED" });
    expect((await withdrawals.listByStatus("APPROVED")).some((row) => row.id === other.id)).toBe(
      true,
    );
    expect(await withdrawals.attempts(other.id)).toHaveLength(0);
  });

  it("evidence: NOT_SENT_PROVEN rejects an unknown payment and releases the reservation once", async () => {
    const { affiliate } = await affiliateWithCommission("1000.00000000");
    const row = (
      await withdrawals.request(affiliate.userId, {
        amount: "100.00000000",
        destination: destination(),
        idempotencyKey: "notsent-key-001",
      })
    ).withdrawal;
    await withdrawals.decide(admin.adminId, row.id, {
      action: "APPROVE",
      reason: "approved",
      expectedVersion: 0,
    });
    await withdrawals.recordAttempt(admin.adminId, row.id, {
      outcome: "SENT_UNCONFIRMED",
      evidenceFingerprint: hex("b"),
    });
    const proven = await withdrawals.recordAttempt(admin.adminId, row.id, {
      outcome: "NOT_SENT_PROVEN",
      evidenceFingerprint: hex("c"),
      safeNote: "bank wallet shows no transfer",
    });
    expect(proven.withdrawal.status).toBe("REJECTED");
    expect(await counters(affiliate.affiliateId)).toMatchObject({
      reserved: "0.00000000",
      paid: "0.00000000",
    });
    const attempts = await withdrawals.attempts(row.id);
    expect(attempts.map((a) => a.outcome)).toEqual(["SENT_UNCONFIRMED", "NOT_SENT_PROVEN"]);
    await expect(
      withdrawals.recordAttempt(admin.adminId, row.id, {
        outcome: "CONFIRMED",
        providerReference: hex("d"),
        evidenceFingerprint: hex("d"),
      }),
    ).rejects.toMatchObject({ code: "WITHDRAWAL_STATE_INVALID" });
    expect(await counters(affiliate.affiliateId)).toMatchObject({ reserved: "0.00000000" });
  });

  it("the database refuses a withdrawal below 100.00000000 and an overdraw", async () => {
    const { affiliate } = await affiliateWithCommission("300.00000000");
    await expect(
      db.client.query(
        `INSERT INTO affiliate_withdrawal_requests
           (id,affiliate_id,amount,status,idempotency_key,request_fingerprint,destination_network,destination_asset,
            wallet_address_encrypted,wallet_normalized_hash,requested_at,version)
         VALUES (gen_random_uuid(),$1,99.99999999,'REQUESTED','raw-min-key-001',$2,'TRON_TRC20','USDT','x',$2,$3,0)`,
        [affiliate.affiliateId, hex("e"), T0],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      db.client.query(
        `INSERT INTO affiliate_withdrawal_requests
           (id,affiliate_id,amount,status,idempotency_key,request_fingerprint,destination_network,destination_asset,
            wallet_address_encrypted,wallet_normalized_hash,requested_at,version)
         VALUES (gen_random_uuid(),$1,500,'REQUESTED','raw-over-key-01',$2,'TRON_TRC20','USDT','x',$2,$3,0)`,
        [affiliate.affiliateId, hex("f"), T0],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    expect((await counters(affiliate.affiliateId))?.reserved).toBe("0.00000000");
  });
});
