import { createHash, randomUUID } from "node:crypto";
import { loadApiConfig } from "@propfirm/config/server";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runWithAdminAudit } from "../../../platform/audit/index.js";
import { DrizzleUniversalPayoutService } from "../infrastructure/drizzle-universal-payout-service.js";
import { seedRollingPayoutFixture } from "../infrastructure/payout-rolling-test-fixtures.js";
import { PayoutProceedService } from "./payout-proceed-service.js";
import { PayoutChainReconciliationService } from "../infrastructure/payout-chain-reconciliation.service.js";
import {
  foundLookup,
  tronAddress,
  tronTransfer,
} from "../infrastructure/chain/chain-test-fixtures.js";
import type { ChainAdapters } from "../infrastructure/chain/index.js";

describe("Proceed on real PostgreSQL authority (PX)", () => {
  let db: IsolatedTestDatabase;
  let fixture: Awaited<ReturnType<typeof seedRollingPayoutFixture>>;
  let payouts: DrizzleUniversalPayoutService;
  let proceed: PayoutProceedService;
  let payout: Awaited<ReturnType<DrizzleUniversalPayoutService["request"]>>;
  const oldKey = process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"];
  const wallet = tronAddress("proceed-wallet");
  const q = <T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    values: readonly unknown[] = [],
  ) => db.client.query<T>(sql, [...values]);
  beforeAll(async () => {
    process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"] = Buffer.from(
      Array.from({ length: 32 }, (_, index) => index + 101),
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
    const requested = await payouts.request({
      userId: fixture.userId,
      fundedAccountId: fixture.fundedAccountId,
      requestedAmount: "300.00000000",
      idempotencyKey: randomUUID(),
      passwordReentryVerified: true,
      requestedAt: new Date(),
      destination: { asset: "USDT", network: "TRON_TRC20", wallet, confirmWallet: wallet },
    });
    payout = await payouts.transition({
      payoutId: requested.id,
      expectedVersion: BigInt(requested.version),
      adminId: fixture.reviewerId,
      action: "CANCEL",
      reason: "Trader cancellation before payment",
      at: new Date(),
    });
  }, 30_000);
  afterAll(async () => {
    if (oldKey === undefined) delete process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"];
    else process.env["PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64"] = oldKey;
    if (db) {
      await db.close();
      await db.destroy();
    }
  });
  async function input(key = randomUUID()) {
    const lc = (
      await q<{ version: string }>("SELECT version::text FROM account_lifecycles WHERE id=$1", [
        fixture.lifecycleId,
      ])
    ).rows[0]!;
    return {
      payoutId: payout.id,
      adminId: fixture.reviewerId,
      expectedPayoutVersion: BigInt(payout.version),
      expectedLifecycleVersion: BigInt(lc.version),
      reason: "Reviewed cancellation and independent holds",
      idempotencyKey: key,
    };
  }
  function audited<T>(run: () => Promise<T>) {
    return runWithAdminAudit(
      {
        handler: "AdminPayoutApiController.proceed",
        surface: "ADMIN",
        action: "PAYOUT_PROCEED",
        targetType: "PAYOUT",
        routeTargetId: payout.id,
        ip: null,
        userAgent: null,
        requestId: randomUUID(),
        actor: { id: fixture.reviewerId, role: "SUPER_ADMIN" },
        recorded: 0,
      },
      run,
    );
  }
  async function prepare(status: "PAID" | "REJECTED") {
    fixture = await seedRollingPayoutFixture(db);
    let current = await payouts.request({
      userId: fixture.userId,
      fundedAccountId: fixture.fundedAccountId,
      requestedAmount: "300.00000000",
      idempotencyKey: randomUUID(),
      passwordReentryVerified: true,
      requestedAt: new Date(),
      destination: { asset: "USDT", network: "TRON_TRC20", wallet, confirmWallet: wallet },
    });
    for (const action of status === "REJECTED"
      ? (["START_REVIEW", "REJECT"] as const)
      : (["START_REVIEW", "APPROVE", "MARK_PROCESSING"] as const)) {
      current = await payouts.transition({
        payoutId: current.id,
        expectedVersion: BigInt(current.version),
        action,
        adminId:
          action === "APPROVE"
            ? fixture.approverId
            : action === "MARK_PROCESSING"
              ? fixture.payerId
              : fixture.reviewerId,
        reason: "Reviewed independent payout evidence",
        at: new Date(),
      });
    }
    if (status === "PAID")
      current = await payouts.markPaid({
        payoutId: current.id,
        expectedVersion: BigInt(current.version),
        adminId: fixture.payerId,
        provider: "MANUAL_FIRM_WALLET",
        providerReference: createHash("sha256").update(current.id).digest("hex"),
        providerIdempotencyKey: `paid:${current.id}`,
        assetQuantity: current.traderNetAmount!,
        at: new Date(),
      });
    payout = current;
  }
  async function state() {
    return (
      await q(
        `SELECT a.status,a.lock_reason,a.balance::text,f.status AS funded_status,l.state,
       l.activated_at,l.inactivity_deadline_at,s.paid_through,
       (SELECT count(*)::int FROM account_lifecycle_holds WHERE lifecycle_id=l.id AND status='ACTIVE') AS holds,
       (SELECT count(*)::int FROM payout_proceed_authorizations WHERE payout_request_id=$1) AS authorizations,
       (SELECT count(*)::int FROM outbox_messages WHERE event_type='PayoutProceedAuthorized' AND aggregate_id=$1) AS events
      FROM trading_accounts a JOIN funded_accounts f ON f.id=$2
      JOIN account_lifecycles l ON l.id=$3 JOIN weekly_subscriptions s ON s.funded_account_id=f.id
      WHERE a.id=$4`,
        [payout.id, fixture.fundedAccountId, fixture.lifecycleId, fixture.tradingAccountId],
      )
    ).rows[0]!;
  }
  it("PX-1 atomically authorizes, audits, releases and unlocks without changing capital or clocks", async () => {
    const before = await state();
    expect(before).toMatchObject({
      status: "LOCKED",
      funded_status: "PAYOUT_LOCKED",
      holds: 1,
      authorizations: 0,
    });
    const request = await input();
    const result = await audited(() => proceed.proceed(request));
    expect(result).toMatchObject({
      payoutStatus: "CANCELLED",
      replayed: false,
      lifecycleState: "OPEN",
    });
    const after = await state();
    expect(after).toMatchObject({
      status: "ACTIVE",
      funded_status: "ACTIVE",
      lock_reason: null,
      holds: 0,
      authorizations: 1,
      events: 1,
    });
    for (const key of ["balance", "activated_at", "inactivity_deadline_at", "paid_through"])
      expect(after[key]).toEqual(before[key]);
    expect(
      (
        await q(
          "SELECT id FROM admin_audit_events WHERE id=(SELECT audit_event_id FROM payout_proceed_authorizations WHERE id=$1)",
          [result.authorizationId],
        )
      ).rowCount,
    ).toBe(1);
    expect(await audited(() => proceed.proceed(request))).toEqual({ ...result, replayed: true });
    expect(await state()).toEqual(after);
  });
  it("PX-2 preview writes no audit, authorization, event, hold or status change", async () => {
    const before = await state();
    expect((await proceed.preview(payout.id)).blockers).toEqual([]);
    expect(await state()).toEqual(before);
  });
  it("PX-1b REJECTED payout requires separate Proceed and preserves capital", async () => {
    await prepare("REJECTED");
    const before = await state();
    expect(before).toMatchObject({ status: "LOCKED", holds: 1 });
    expect(await audited(async () => proceed.proceed(await input()))).toMatchObject({
      payoutStatus: "REJECTED",
      replayed: false,
    });
    expect(await state()).toMatchObject({ status: "ACTIVE", holds: 0, balance: before["balance"] });
  });
  it("PX-1c PAID stays held until CONFIRMED and MATCHED chain evidence, then Proceed changes no money", async () => {
    await prepare("PAID");
    const before = await state();
    const request = await input();
    await expect(audited(() => proceed.proceed(request))).rejects.toThrow(
      "PAYOUT_PROCEED_RECONCILIATION_PENDING",
    );
    expect(await state()).toEqual(before);
    const firm = tronAddress("proceed-firm");
    const config = loadApiConfig();
    const testConfig = {
      ...config,
      payoutReconciliation: {
        ...config.payoutReconciliation,
        chains: {
          ...config.payoutReconciliation.chains,
          TRON: { ...config.payoutReconciliation.chains.TRON, firmWallet: firm },
        },
      },
    };
    const absent = (chain: "BTC" | "ETHEREUM" | "BSC") => ({
      chain,
      source: "proceed.fixture",
      lookup: () => Promise.resolve({ found: false as const }),
    });
    const adapters: ChainAdapters = {
      BTC: absent("BTC"),
      ETHEREUM: absent("ETHEREUM"),
      BSC: absent("BSC"),
      TRON: {
        chain: "TRON",
        source: "proceed.fixture",
        lookup: () =>
          Promise.resolve(
            foundLookup(
              [tronTransfer({ recipient: wallet, sender: firm, amountUnits: 180_000_000n })],
              { blockTime: new Date() },
            ),
          ),
      },
    };
    expect(
      await new PayoutChainReconciliationService(db.client, testConfig, adapters).runBatch(),
    ).toMatchObject({ matched: 1 });
    expect(await audited(() => proceed.proceed(request))).toMatchObject({
      payoutStatus: "PAID",
      replayed: false,
    });
    expect(await state()).toMatchObject({ status: "ACTIVE", holds: 0, balance: before["balance"] });
  });
  it("PX-3 requires an attributed audit context and rolls all effects back without it", async () => {
    const before = await state();
    await expect(proceed.proceed(await input())).rejects.toThrow(
      "PAYOUT_PROCEED_AUDIT_CONTEXT_REQUIRED",
    );
    expect(await state()).toEqual(before);
  });
  it("PX-2b preview reports due inactivity without writing terminality or releasing holds", async () => {
    const due = (
      await q<{ at: string }>(
        "SELECT (inactivity_deadline_at + interval '1 second')::text AS at FROM account_lifecycles WHERE id=$1",
        [fixture.lifecycleId],
      )
    ).rows[0]!;
    await setDatabaseRiskClock(db, new Date(due.at));
    const before = await state();
    const preview = await proceed.preview(payout.id);
    expect(preview.blockers).toContain("PAYOUT_PROCEED_LIFECYCLE_NOT_OPEN");
    expect(preview.facts).toMatchObject({ terminalDue: true, lifecycleState: "OPEN" });
    expect(await state()).toEqual(before);
  });
  it.each(["payout", "lifecycle"])(
    "PX-4 stale %s version cannot release the hold",
    async (kind) => {
      const request = await input();
      const before = await state();
      const stale =
        kind === "payout"
          ? { ...request, expectedPayoutVersion: request.expectedPayoutVersion + 1n }
          : { ...request, expectedLifecycleVersion: request.expectedLifecycleVersion + 1n };
      await expect(audited(() => proceed.proceed(stale))).rejects.toThrow(
        "PAYOUT_PROCEED_STALE_VERSION",
      );
      expect(await state()).toEqual(before);
    },
  );
  it("PX-5 reused key with a changed fingerprint conflicts, a new key cannot release twice", async () => {
    const request = await input();
    await audited(() => proceed.proceed(request));
    await expect(
      audited(() => proceed.proceed({ ...request, reason: "Different requested reason" })),
    ).rejects.toThrow("IDEMPOTENCY_KEY_REUSED");
    await expect(
      audited(() => proceed.proceed({ ...request, idempotencyKey: randomUUID() })),
    ).rejects.toThrow("PAYOUT_PROCEED_NO_HOLD");
    expect(await state()).toMatchObject({ authorizations: 1, events: 1 });
  });
  it("PX-6 expiry materialization commits before refusal and retains the payout hold", async () => {
    const due = (
      await q<{ at: string }>(
        "SELECT (paid_through + interval '1 second')::text AS at FROM weekly_subscriptions WHERE funded_account_id=$1",
        [fixture.fundedAccountId],
      )
    ).rows[0]!;
    await setDatabaseRiskClock(db, new Date(due.at));
    await expect(audited(async () => proceed.proceed(await input()))).rejects.toThrow(
      "PAYOUT_PROCEED_SUBSCRIPTION_NOT_ACTIVE",
    );
    expect(
      (
        await q(
          "SELECT id FROM account_lifecycle_holds WHERE lifecycle_id=$1 AND reason='SUBSCRIPTION_EXPIRY' AND status='ACTIVE'",
          [fixture.lifecycleId],
        )
      ).rowCount,
    ).toBe(1);
    expect(await state()).toMatchObject({ status: "LOCKED", holds: 2, authorizations: 0 });
  });
  it("PX-7 terminal inactivity commits before refusal and never reopens", async () => {
    const due = (
      await q<{ at: string }>(
        "SELECT (inactivity_deadline_at + interval '1 second')::text AS at FROM account_lifecycles WHERE id=$1",
        [fixture.lifecycleId],
      )
    ).rows[0]!;
    await setDatabaseRiskClock(db, new Date(due.at));
    await expect(audited(async () => proceed.proceed(await input()))).rejects.toThrow(
      "PAYOUT_PROCEED_LIFECYCLE_NOT_OPEN",
    );
    expect(await state()).toMatchObject({
      state: "PERMANENTLY_CLOSED",
      status: "LOCKED",
      authorizations: 0,
    });
  });
  it.each(["coverage", "inactivity"])(
    "PX-7b deadline crossing during screening (%s) commits refusal",
    async (kind) => {
      const sql =
        kind === "coverage"
          ? "SELECT (paid_through + interval '1 second')::text AS at FROM weekly_subscriptions WHERE funded_account_id=$1"
          : "SELECT (inactivity_deadline_at + interval '1 second')::text AS at FROM account_lifecycles WHERE id=$1";
      const due = (
        await q<{ at: string }>(sql, [
          kind === "coverage" ? fixture.fundedAccountId : fixture.lifecycleId,
        ])
      ).rows[0]!;
      // A committed fixture clock row changes during the open transaction; replacing a function
      // from another connection can retain the transaction's old catalog snapshot instead.
      await q("CREATE TABLE proceed_clock_fixture(at timestamptz NOT NULL)");
      await q("INSERT INTO proceed_clock_fixture SELECT public.prop_venturas_risk_now()");
      await q(`CREATE OR REPLACE FUNCTION public.prop_venturas_risk_now() RETURNS timestamptz
      LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS $$ SELECT at FROM public.proceed_clock_fixture $$`);
      const delayed = new PayoutProceedService(db.client, {
        assertReleasable: async () => {
          await q("UPDATE proceed_clock_fixture SET at=$1::timestamptz", [due.at]);
        },
      });
      const request = await input();
      try {
        await expect(audited(() => delayed.proceed(request))).rejects.toThrow(
          kind === "coverage"
            ? "PAYOUT_PROCEED_SUBSCRIPTION_NOT_ACTIVE"
            : "PAYOUT_PROCEED_LIFECYCLE_NOT_OPEN",
        );
        expect(await state()).toMatchObject({
          status: "LOCKED",
          funded_status: "PAYOUT_LOCKED",
          authorizations: 0,
          events: 0,
        });
        if (kind === "inactivity") expect((await state())["state"]).toBe("PERMANENTLY_CLOSED");
        else
          expect(
            (
              await q(
                "SELECT id FROM account_lifecycle_holds WHERE lifecycle_id=$1 AND reason='SUBSCRIPTION_EXPIRY' AND status='ACTIVE'",
                [fixture.lifecycleId],
              )
            ).rowCount,
          ).toBe(1);
      } finally {
        await q(`CREATE OR REPLACE FUNCTION public.prop_venturas_risk_now() RETURNS timestamptz
        LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS $$ SELECT clock_timestamp() $$`);
        await q("DROP TABLE proceed_clock_fixture");
      }
    },
  );
  it("PX-8 failure after authorization/release rolls back audit, hold, authorization and statuses", async () => {
    const before = await state();
    await q(`CREATE FUNCTION fail_proceed_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.event_type='PayoutProceedAuthorized' THEN RAISE EXCEPTION 'INJECTED_PROCEED_FAILURE'; END IF; RETURN NEW; END $$`);
    await q(
      "CREATE TRIGGER fail_proceed_fixture BEFORE INSERT ON outbox_messages FOR EACH ROW EXECUTE FUNCTION fail_proceed_fixture()",
    );
    try {
      await expect(audited(async () => proceed.proceed(await input()))).rejects.toThrow(
        "INJECTED_PROCEED_FAILURE",
      );
      expect(await state()).toEqual(before);
      expect(
        (
          await q(
            "SELECT id FROM admin_audit_events WHERE action='PAYOUT_PROCEED' AND target_id=$1",
            [payout.id],
          )
        ).rowCount,
      ).toBe(0);
    } finally {
      await q("DROP TRIGGER fail_proceed_fixture ON outbox_messages");
      await q("DROP FUNCTION fail_proceed_fixture()");
    }
  });
});
