import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  gateLifecycleForCommand,
  lockLifecycleAuthority,
  grantSubscriptionCoverage,
  lockRollingBillingAuthority,
  processDueLifecycle,
  readDatabaseRiskNow,
  withTransaction,
} from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runWithAdminAudit } from "../../../platform/audit/index.js";
import { PayoutProceedService } from "../application/payout-proceed-service.js";
import { DrizzleUniversalPayoutService } from "./drizzle-universal-payout-service.js";
import { seedRollingPayoutFixture } from "./payout-rolling-test-fixtures.js";

/** Real service transactions and row locks; deadline cases use the isolated database clock helper. */
describe("rolling payout lock-barrier races", () => {
  let db: IsolatedTestDatabase;
  let fixture: Awaited<ReturnType<typeof seedRollingPayoutFixture>>;
  let payouts: DrizzleUniversalPayoutService;
  let proceed: PayoutProceedService;
  const previousKey = process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"];
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    values: readonly unknown[] = [],
  ) => db.client.query<T>(sql, [...values]);
  type Payout = Awaited<ReturnType<DrizzleUniversalPayoutService["request"]>>;

  beforeAll(async () => {
    process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"] = Buffer.from(
      Array.from({ length: 32 }, (_, i) => i + 101),
    ).toString("base64");
    db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: fileURLToPath(
        new URL("../../../../../../packages/database/src/migrations", import.meta.url),
      ),
    });
    payouts = new DrizzleUniversalPayoutService(db.client);
    proceed = new PayoutProceedService(db.client);
  }, 60_000);
  beforeEach(async () => {
    fixture = await seedRollingPayoutFixture(db);
  }, 30_000);
  afterAll(async () => {
    if (previousKey === undefined) delete process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"];
    else process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"] = previousKey;
    if (db) {
      await db.close();
      await db.destroy();
    }
  });

  const request = () =>
    payouts.request({
      userId: fixture.userId,
      fundedAccountId: fixture.fundedAccountId,
      requestedAmount: "300.00000000",
      idempotencyKey: randomUUID(),
      passwordReentryVerified: true,
      requestedAt: new Date(),
      destination: {
        asset: "USDT",
        network: "TRON_TRC20",
        wallet: "TCF76vaZ2BcUPMBRdPEkCKo8f5o3LZZT51",
        confirmWallet: "TCF76vaZ2BcUPMBRdPEkCKo8f5o3LZZT51",
      },
    });
  const transition = (
    p: Payout,
    action: "START_REVIEW" | "APPROVE" | "MARK_PROCESSING" | "CANCEL",
  ) =>
    payouts.transition({
      payoutId: p.id,
      expectedVersion: BigInt(p.version),
      action,
      adminId:
        action === "APPROVE"
          ? fixture.approverId
          : action === "MARK_PROCESSING"
            ? fixture.payerId
            : fixture.reviewerId,
      reason: "Rolling race evidence reviewed",
      at: new Date(),
    });
  const cancelled = async () => transition(await request(), "CANCEL");
  const processing = async () =>
    transition(
      await transition(await transition(await request(), "START_REVIEW"), "APPROVE"),
      "MARK_PROCESSING",
    );
  const payment = (p: Payout) => ({
    payoutId: p.id,
    expectedVersion: BigInt(p.version),
    adminId: fixture.payerId,
    provider: "MANUAL_FIRM_WALLET",
    providerReference: createHash("sha256").update(p.id).digest("hex"),
    providerIdempotencyKey: `race-paid:${p.id}`,
    assetQuantity: p.traderNetAmount ?? "",
    at: new Date(),
  });
  async function proceedInput(p: Payout) {
    const lc = (
      await q<{ version: string }>("SELECT version::text FROM account_lifecycles WHERE id=$1", [
        fixture.lifecycleId,
      ])
    ).rows[0]!;
    return {
      payoutId: p.id,
      adminId: fixture.reviewerId,
      expectedPayoutVersion: BigInt(p.version),
      expectedLifecycleVersion: BigInt(lc.version),
      idempotencyKey: randomUUID(),
      reason: "Reviewed race cancellation",
    };
  }
  function audited<T>(payoutId: string, run: () => Promise<T>) {
    return runWithAdminAudit(
      {
        handler: "AdminPayoutApiController.proceed",
        surface: "ADMIN",
        action: "PAYOUT_PROCEED",
        targetType: "PAYOUT",
        routeTargetId: payoutId,
        ip: null,
        userAgent: null,
        requestId: randomUUID(),
        actor: { id: fixture.reviewerId, role: "SUPER_ADMIN" },
        recorded: 0,
      },
      run,
    );
  }
  async function state() {
    return (
      await q(
        `SELECT t.balance::text,t.status,l.state,l.version::text AS lifecycle_version,
      s.paid_through::text,s.version::text AS subscription_version,
      (SELECT count(*)::int FROM payout_requests WHERE funded_account_id=$1) AS payouts,
      (SELECT count(*)::int FROM account_lifecycle_holds WHERE lifecycle_id=l.id AND reason='PAYOUT_PROCEED_REQUIRED' AND status='ACTIVE') AS holds,
      (SELECT count(*)::int FROM payout_proceed_authorizations WHERE lifecycle_id=l.id) AS authorizations,
      (SELECT count(*)::int FROM payout_provider_transfers) AS transfers,
      (SELECT count(*)::int FROM ledger_transactions WHERE source_type='PAYOUT') AS debits
      FROM trading_accounts t JOIN account_lifecycles l ON l.id=$2
      JOIN weekly_subscriptions s ON s.funded_account_id=$1 WHERE t.id=$3`,
        [fixture.fundedAccountId, fixture.lifecycleId, fixture.tradingAccountId],
      )
    ).rows[0]!;
  }
  const errorCode = (result: PromiseSettledResult<unknown>) => {
    if (result.status === "fulfilled") return "";
    const reason: unknown = result.reason;
    return reason !== null && typeof reason === "object" && "code" in reason
      ? String(reason.code)
      : reason instanceof Error
        ? reason.message
        : String(reason);
  };

  /** Both callers must be waiting on real PostgreSQL locks in this blocker chain before release. */
  async function race(contenders: readonly (() => Promise<unknown>)[]) {
    const blocker = await db.client.pool.connect();
    await blocker.query("BEGIN");
    const pid = (await blocker.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!
      .pid;
    await blocker.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [
      fixture.tradingAccountId,
    ]);
    const results = Promise.allSettled(contenders.map((start) => start()));
    try {
      const until = Date.now() + 5000;
      for (;;) {
        const seen = (
          await q<{ count: number }>(
            `WITH RECURSIVE blocked AS (
          SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))
          UNION SELECT a.pid FROM pg_stat_activity a JOIN blocked b ON b.pid=ANY(pg_blocking_pids(a.pid))
          WHERE a.datname=current_database())
          SELECT count(*)::int AS count FROM pg_stat_activity a JOIN blocked b USING(pid)
          WHERE a.wait_event_type='Lock' AND a.state='active'`,
            [pid],
          )
        ).rows[0]!.count;
        if (seen >= contenders.length) break;
        if (Date.now() >= until)
          throw new Error(`RACE_LOCK_BARRIER_MISSING:${seen}/${contenders.length}`);
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      await blocker.query("COMMIT");
    } catch (error) {
      await blocker.query("ROLLBACK");
      await results;
      throw error;
    } finally {
      blocker.release();
    }
    return results;
  }
  async function advanceTo(column: "paid_through" | "inactivity_deadline_at") {
    const due = (
      await q<{ at: string }>(
        column === "paid_through"
          ? "SELECT (paid_through+interval '1 second')::text AS at FROM weekly_subscriptions WHERE funded_account_id=$1"
          : "SELECT (inactivity_deadline_at+interval '1 second')::text AS at FROM account_lifecycles WHERE funded_account_id=$1",
        [fixture.fundedAccountId],
      )
    ).rows[0]!;
    // Preserve real physical boundary provenance while the deterministic clock advances.
    // The account stays frozen across every skipped day; each capture verifies the same
    // committed balance/exposure. No daily authority or capture is inserted by the fixture.
    const boundary = (
      await q<{ at: string }>(
        "SELECT (((effective_day+1)::timestamp AT TIME ZONE 'UTC')-interval '60 seconds')::text AS at FROM account_day_authorities WHERE trading_account_id=$1",
        [fixture.tradingAccountId],
      )
    ).rows[0]!;
    await setDatabaseRiskClock(db, new Date(boundary.at));
    const fence = (
      await q<{ id: string }>("SELECT public.freeze_account_day($1) AS id", [
        fixture.tradingAccountId,
      ])
    ).rows[0]!.id;
    expect(fence).not.toBeNull();
    expect(
      (
        await q<{ ok: boolean }>("SELECT public.witness_account_day_fence($1,$2) AS ok", [
          fixture.tradingAccountId,
          fence,
        ])
      ).rows[0]!.ok,
    ).toBe(true);
    await setDatabaseRiskClock(db, new Date(due.at));
    const days = await q<{ day: string }>(
      "SELECT d::date::text AS day FROM account_day_authorities a CROSS JOIN LATERAL generate_series((a.effective_day+1)::timestamp,($2::timestamptz AT TIME ZONE 'UTC')::date::timestamp,interval '1 day') d WHERE a.trading_account_id=$1",
      [fixture.tradingAccountId, due.at],
    );
    for (const { day } of days.rows) {
      expect(
        (
          await q<{ id: string | null }>(
            "SELECT public.capture_account_day_boundary($1,$2) AS id",
            [fixture.tradingAccountId, day],
          )
        ).rows[0]!.id,
      ).not.toBeNull();
    }
    expect(
      (
        await q<{ ok: boolean }>(
          "SELECT public.release_account_day($1,$2,($3::timestamptz AT TIME ZONE 'UTC')::date) AS ok",
          [fixture.tradingAccountId, fence, due.at],
        )
      ).rows[0]!.ok,
    ).toBe(true);
  }

  it("RACE-P1 two requests reserve once after both wait on the account", async () => {
    const results = await race([request, request]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.map(errorCode).filter(Boolean)[0]).toMatch(
      /PAYOUT_ACTIVE_EXISTS|PAYOUT_ACCOUNT_NOT_ACTIVE/,
    );
    expect(await state()).toMatchObject({
      payouts: 1,
      holds: 1,
      balance: "10300.00000000",
      status: "LOCKED",
      debits: 0,
    });
  });
  it("RACE-P2 request and expiry serialize, commit expiry and create no payout", async () => {
    await advanceTo("paid_through");
    const results = await race([
      request,
      () => processDueLifecycle(db.client.pool, fixture.lifecycleId),
    ]);
    if (
      errorCode(results[0]!) !== "PAYOUT_SUBSCRIPTION_NOT_ACTIVE" &&
      results[0]!.status === "rejected"
    )
      throw results[0]!.reason;
    expect(errorCode(results[0]!)).toBe("PAYOUT_SUBSCRIPTION_NOT_ACTIVE");
    expect(results[1]!.status).toBe("fulfilled");
    expect(await state()).toMatchObject({
      payouts: 0,
      holds: 0,
      balance: "10300.00000000",
      debits: 0,
    });
    expect(
      (
        await q(
          "SELECT id FROM account_lifecycle_holds WHERE lifecycle_id=$1 AND reason='SUBSCRIPTION_EXPIRY' AND status='ACTIVE'",
          [fixture.lifecycleId],
        )
      ).rowCount,
    ).toBe(1);
  });
  it("RACE-P3 request and real exposure gate serialize; locked account refuses later entry", async () => {
    const entry = () =>
      withTransaction(db.client.pool, (tx) =>
        (async () => {
          const locked = await lockLifecycleAuthority(
            tx,
            { by: "account", tradingAccountId: fixture.tradingAccountId },
            { subscription: true },
          );
          if (!locked) throw new Error("RACE_ENTRY_LIFECYCLE_MISSING");
          const status = (
            await tx.query<{ status: string }>("SELECT status FROM trading_accounts WHERE id=$1", [
              fixture.tradingAccountId,
            ])
          ).rows[0]!.status;
          if (status !== "ACTIVE") throw new Error("ACCOUNT_NOT_ACTIVE");
          const gate = await gateLifecycleForCommand(
            tx,
            fixture.tradingAccountId,
            "ENTRY",
            locked.lifecycle,
          );
          if (gate.kind !== "CLEAR") throw new Error("ACCOUNT_NOT_ACTIVE");
        })(),
      );
    const results = await race([request, entry]);
    expect(results[0]!.status).toBe("fulfilled");
    if (results[1]!.status === "rejected")
      expect(errorCode(results[1]!)).toBe("ACCOUNT_NOT_ACTIVE");
    await expect(entry()).rejects.toThrow("ACCOUNT_NOT_ACTIVE");
    expect(await state()).toMatchObject({
      payouts: 1,
      holds: 1,
      balance: "10300.00000000",
      status: "LOCKED",
      debits: 0,
    });
  });
  it("RACE-P4 Proceed and terminal sweep never reopen the lifecycle", async () => {
    const p = await cancelled(),
      input = await proceedInput(p);
    await advanceTo("inactivity_deadline_at");
    const results = await race([
      () => audited(p.id, () => proceed.proceed(input)),
      () => processDueLifecycle(db.client.pool, fixture.lifecycleId),
    ]);
    expect(errorCode(results[0]!)).toBe("PAYOUT_PROCEED_LIFECYCLE_NOT_OPEN");
    expect(results[1]!.status).toBe("fulfilled");
    expect(await state()).toMatchObject({
      state: "PERMANENTLY_CLOSED",
      holds: 1,
      authorizations: 0,
      balance: "10300.00000000",
      debits: 0,
    });
  });
  it.each([false, true])(
    "RACE-P5 duplicate Proceed, different keys=%s, releases exactly once",
    async (different) => {
      const p = await cancelled(),
        input = await proceedInput(p);
      const other = different ? { ...input, idempotencyKey: randomUUID() } : input;
      const results = await race([
        () => audited(p.id, () => proceed.proceed(input)),
        () => audited(p.id, () => proceed.proceed(other)),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(different ? 1 : 2);
      if (different)
        expect(results.map(errorCode).filter(Boolean)).toEqual(["PAYOUT_PROCEED_NO_HOLD"]);
      else
        expect(
          results
            .filter((r) => r.status === "fulfilled")
            .map((r) => (r.value as { replayed: boolean }).replayed)
            .sort(),
        ).toEqual([false, true]);
      expect(await state()).toMatchObject({
        holds: 0,
        authorizations: 1,
        balance: "10300.00000000",
        status: "ACTIVE",
        debits: 0,
      });
    },
  );
  it("RACE-P6 Proceed and guarded renewal grant serialize and retain extended coverage", async () => {
    const p = await cancelled(),
      input = await proceedInput(p);
    const before = await state();
    const subscription = (
      await q<{ id: string }>("SELECT id FROM weekly_subscriptions WHERE funded_account_id=$1", [
        fixture.fundedAccountId,
      ])
    ).rows[0]!;
    const obligationId = randomUUID(),
      paymentId = randomUUID(),
      ledgerId = randomUUID();
    await q(
      `INSERT INTO billing_obligations
      (id,subscription_id,purpose,amount,commission_basis,discount_amount,state,idempotency_key,created_at,updated_at,version,purchased_weeks,duration_seconds,unit_price,price_version_id,discount_source,commission_category,override_state,request_fingerprint)
      SELECT $1::uuid,subscription_id,'SUBSCRIPTION_RENEWAL',9,9,0,'DUE',$1::text,clock_timestamp(),clock_timestamp(),0,1,604800,9,price_version_id,'NONE','ORDINARY_RENEWAL','NONE',$3
      FROM billing_obligations WHERE subscription_id=$2 ORDER BY created_at LIMIT 1`,
      [obligationId, subscription.id, "b".repeat(64)],
    );
    await q(
      `INSERT INTO payments
      (id,public_payment_id,idempotency_key,user_id,purpose,billing_obligation_id,asset,status,provider,created_at,updated_at)
      VALUES($1::uuid,$1::text,$1::text,$2,'SUBSCRIPTION_RENEWAL',$3,'USDT','CONFIRMED','plisio',clock_timestamp(),clock_timestamp())`,
      [paymentId, fixture.userId, obligationId],
    );
    await q(
      `INSERT INTO ledger_transactions
      (id,transaction_type,source_type,source_id,idempotency_key,status,occurred_at,posted_at,created_at)
      VALUES($1::uuid,'WEEKLY_BILLING_RECEIPT','PAYMENT',$2,$1::text,'POSTED',clock_timestamp(),clock_timestamp(),clock_timestamp())`,
      [ledgerId, paymentId],
    );
    const grant = () =>
      withTransaction(db.client.pool, async (tx) => {
        const locked = await lockRollingBillingAuthority(tx, subscription.id);
        return grantSubscriptionCoverage(tx, {
          subscriptionId: subscription.id,
          obligationId,
          paymentId,
          couponGrantId: null,
          purchasedWeeks: 1,
          now: await readDatabaseRiskNow(tx),
          ledgerTransactionId: ledgerId,
          locked: locked.subscription,
        });
      });
    const results = await race([() => audited(p.id, () => proceed.proceed(input)), grant]);
    for (const result of results) if (result.status === "rejected") throw result.reason;
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    const after = await state();
    expect(after).toMatchObject({
      holds: 0,
      authorizations: 1,
      balance: "10300.00000000",
      debits: 0,
      status: "ACTIVE",
      lifecycle_version: before["lifecycle_version"],
    });
    expect(BigInt(String(after["subscription_version"]))).toBe(
      BigInt(String(before["subscription_version"])) + 1n,
    );
    expect(
      (
        await q<{ extended: boolean }>(
          "SELECT paid_through=$2::timestamptz+interval '168 hours' AS extended FROM weekly_subscriptions WHERE id=$1",
          [subscription.id, before["paid_through"]],
        )
      ).rows[0]!.extended,
    ).toBe(true);
    expect(
      (
        await q(
          "SELECT id FROM billing_periods WHERE obligation_id=$1 AND payment_id=$2 AND ledger_transaction_id=$3 AND kind='ADVANCE'",
          [obligationId, paymentId, ledgerId],
        )
      ).rowCount,
    ).toBe(1);
  });
  it.each([false, true])(
    "RACE-P7 duplicate payment, different evidence=%s, debits exactly once",
    async (different) => {
      const p = await processing(),
        input = payment(p);
      const other = different
        ? { ...input, providerReference: createHash("sha256").update(randomUUID()).digest("hex") }
        : input;
      const results = await race([() => payouts.markPaid(input), () => payouts.markPaid(other)]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(different ? 1 : 2);
      if (different)
        expect(results.map(errorCode).filter(Boolean)).toEqual([
          "PAYOUT_PROVIDER_EVIDENCE_CONFLICT",
        ]);
      expect(await state()).toMatchObject({
        balance: "10000.00000000",
        holds: 1,
        transfers: 1,
        debits: 1,
        authorizations: 0,
      });
      expect(
        (await q("SELECT id FROM payout_requests WHERE id=$1 AND status='PAID'", [p.id])).rowCount,
      ).toBe(1);
    },
  );
  it("RACE-P8 payment and terminal sweep settle once and preserve terminal state", async () => {
    const p = await processing();
    await advanceTo("inactivity_deadline_at");
    const results = await race([
      () => payouts.markPaid(payment(p)),
      () => processDueLifecycle(db.client.pool, fixture.lifecycleId),
    ]);
    for (const result of results) if (result.status === "rejected") throw result.reason;
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    expect(await state()).toMatchObject({
      state: "PERMANENTLY_CLOSED",
      holds: 1,
      balance: "10000.00000000",
      transfers: 1,
      debits: 1,
      authorizations: 0,
    });
  });
});
