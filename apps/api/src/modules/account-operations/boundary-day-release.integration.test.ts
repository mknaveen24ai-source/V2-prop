import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  boundaryDayListSchema,
  boundaryDayReleaseResultSchema,
  type BoundaryDayReleaseRequest,
} from "@propfirm/contracts/admin-operations";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import {
  BoundaryDayReleaseService,
  type BoundaryReleaseActor,
} from "./boundary-day-release.service.js";

/**
 * Phase 8 (design 5.1): the Admin boundary-day release adapter is FLAT-ONLY. The 0060 routine
 * rebuilds the daily state from the durable capture; the adapter adds fences, a transactional audit
 * event, replay and refusal rollback. Fixtures drive the real fence/witness/capture routines.
 */
const migrationsFolder = fileURLToPath(
  new URL("../../../../../packages/database/src/migrations", import.meta.url),
);
const INITIAL = new Date("2026-10-27T12:00:00.000Z");
const FREEZE = new Date("2026-10-27T23:58:01.000Z");
const AFTER = new Date("2026-10-28T00:00:05.000Z");
const BOUNDARY = new Date("2026-10-28T00:00:00.000Z");
const DAY = "2026-10-28";
const SNAPSHOT = {
  dailyLossPercent: "2.00000000",
  overallLossPercent: "4.00000000",
  dailyReferenceMode: "EOD_EQUITY",
};

let db: IsolatedTestDatabase;
let service: BoundaryDayReleaseService;
beforeAll(async () => {
  db = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder,
  });
  service = new BoundaryDayReleaseService({ database: db.client } as unknown as RuntimeClients);
}, 120_000);
afterAll(async () => {
  if (db) {
    await db.close();
    await db.destroy();
  }
}, 30_000);

type Row = Record<string, unknown>;
const q = (text: string, params: readonly unknown[] = []) =>
  db.client.query<Row>(text, [...params]);
const one = async (text: string, params: readonly unknown[] = []): Promise<Row> => {
  const row = (await q(text, params)).rows[0];
  if (!row) throw new Error("expected a row");
  return row;
};

let displayNumber = 830000;
interface Blocked {
  accountId: string;
  captureId: string;
  fenceId: string;
}
async function blockedAccount(options: { exposed?: boolean } = {}): Promise<Blocked> {
  await setDatabaseRiskClock(db, INITIAL);
  const userId = randomUUID();
  const accountId = randomUUID();
  await q(
    `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
     VALUES($1,$4,$2,$2,'ACTIVE',$3,$3)`,
    [userId, `${userId}@bdra.test`, INITIAL, ++displayNumber],
  );
  await q(
    `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,
       equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,
       rule_snapshot_version,created_at,updated_at,activated_at)
     VALUES($1,$2,$3,'CHALLENGE','USD',100000,100000,100000,0,0,0,'ACTIVE',$4::jsonb,4,$5,$5,$5)`,
    [accountId, userId, `BDRA-${accountId}`, JSON.stringify(SNAPSHOT), INITIAL],
  );
  await q(
    `INSERT INTO drawdown_states(trading_account_id,drawdown_type,highest_balance,reference_balance,
       current_floor,rule_percent,updated_at,version) VALUES($1,'TRAILING_BALANCE',100000,NULL,96000,4,$2,0)`,
    [accountId, INITIAL],
  );
  await q(
    `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,reference_equity,
       daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
     VALUES($1,$2,'2026-10-27',100000,100000,100000,98000,'STARTING_BALANCE',$3,4)`,
    [randomUUID(), accountId, INITIAL],
  );
  if (options.exposed) {
    const positionId = randomUUID();
    await q(
      `INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version)
       VALUES($1,$2,'EURUSD','BUY',1,1,1.1,$3,'OPEN',0)`,
      [positionId, accountId, INITIAL],
    );
    await q(
      `INSERT INTO trade_executions(id,trading_account_id,position_id,execution_type,symbol,side,volume,execution_price,required_margin,executed_at,created_at)
       VALUES($1,$2,$3,'OPEN','EURUSD','BUY',1,1.1,1000,$4,$4)`,
      [randomUUID(), accountId, positionId, INITIAL],
    );
  }
  await setDatabaseRiskClock(db, FREEZE);
  const fenceId = String(
    (await one("SELECT public.freeze_account_day($1) AS f", [accountId]))["f"],
  );
  await q("SELECT public.witness_account_day_fence($1,$2)", [accountId, fenceId]);
  await setDatabaseRiskClock(db, AFTER);
  const captureId = String(
    (await one("SELECT public.capture_account_day_boundary($1,$2::date) AS c", [accountId, DAY]))[
      "c"
    ],
  );
  await q(
    "SELECT public.block_account_day($1,'BOUNDARY_EQUITY_QUOTES_UNAVAILABLE',$2::date,'{}')",
    [accountId, DAY],
  );
  const fence = String(
    (
      await one("SELECT fence_id FROM account_day_authorities WHERE trading_account_id=$1", [
        accountId,
      ])
    )["fence_id"],
  );
  void BOUNDARY;
  return { accountId, captureId, fenceId: fence };
}

async function adminActor(
  accountId: string,
  options: { fail?: boolean } = {},
): Promise<{ actor: BoundaryReleaseActor; audits: () => Promise<number> }> {
  const adminId = randomUUID();
  await q(
    `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
     VALUES($1,$2,$2,'BDRA admin','SUPER_ADMIN','ACTIVE',$3,$3)`,
    [adminId, `${adminId}@admin.test`, INITIAL],
  );
  const insert = async (
    tx: { query: (t: string, p: unknown[]) => Promise<unknown> },
    after: unknown,
  ) => {
    const id = randomUUID();
    await tx.query(
      `INSERT INTO admin_audit_events(id,surface,actor_id,actor_role,action,target_type,target_id,after,request_id,recorded_in_transaction)
       VALUES($1,'ADMIN',$2,'SUPER_ADMIN','RISK_BOUNDARY_DAY_RELEASE','TRADING_ACCOUNT',$3,$4::jsonb,$5,true)`,
      [id, adminId, accountId, JSON.stringify(after), `req-${id}`],
    );
    return id;
  };
  return {
    actor: {
      adminId,
      recordAudit: async (tx, after) => {
        const id = await insert(tx, after);
        if (options.fail === true) throw new Error("FORCED_ROLLBACK_AFTER_AUDIT");
        return id;
      },
      recordReplay: async (tx) => {
        await insert(tx, { idempotentReplay: true });
      },
    },
    audits: async () =>
      Number(
        (
          await one("SELECT count(*)::int AS n FROM admin_audit_events WHERE target_id=$1", [
            accountId,
          ])
        )["n"],
      ),
  };
}

const body = (
  blocked: Blocked,
  over: Partial<BoundaryDayReleaseRequest> = {},
): BoundaryDayReleaseRequest => ({
  captureId: blocked.captureId,
  expectedFenceId: blocked.fenceId,
  reason: "Flat capture reviewed",
  idempotencyKey: `release-${randomUUID()}`,
  ...over,
});
const releases = async (accountId: string) =>
  Number(
    (
      await one(
        "SELECT count(*)::int AS n FROM account_day_boundary_releases WHERE trading_account_id=$1",
        [accountId],
      )
    )["n"],
  );

describe("boundary-day release adapter (V-BDR, design 5.1; flat evidence only)", () => {
  it("BDRA-1 releases a flat capture with a transactional audit and a contract-valid result", async () => {
    const blocked = await blockedAccount();
    const { actor, audits } = await adminActor(blocked.accountId);
    const input = body(blocked);
    const result = await service.release(blocked.accountId, DAY, input, actor);
    expect(boundaryDayReleaseResultSchema.safeParse(result).success).toBe(true);
    expect(result).toMatchObject({
      tradingAccountId: blocked.accountId,
      brokerTradingDay: DAY,
      evidenceCaptureId: blocked.captureId,
      evidence: "VERIFIED_FLAT",
      replayed: false,
    });
    expect(await releases(blocked.accountId)).toBe(1);
    expect(await audits()).toBe(1);
    const daily = await one(
      `SELECT reference_equity::text AS equity, equity_evidence FROM daily_risk_states
        WHERE trading_account_id=$1 AND broker_trading_day=$2::date`,
      [blocked.accountId, DAY],
    );
    expect(daily).toEqual({ equity: "100000.00000000", equity_evidence: "VERIFIED_FLAT" });
  });

  it("BDRA-2 replays the original release; a changed body or admin with the same key conflicts", async () => {
    const blocked = await blockedAccount();
    const { actor, audits } = await adminActor(blocked.accountId);
    const input = body(blocked);
    const first = await service.release(blocked.accountId, DAY, input, actor);
    const replay = await service.release(blocked.accountId, DAY, input, actor);
    expect(replay).toMatchObject({ releaseId: first.releaseId, replayed: true });
    expect(replay.auditEventId).toBe(first.auditEventId);
    expect(await releases(blocked.accountId)).toBe(1);
    expect(await audits()).toBe(2);
    await expect(
      service.release(blocked.accountId, DAY, { ...input, reason: "Another reason" }, actor),
    ).rejects.toMatchObject({ code: "BOUNDARY_RELEASE_IDEMPOTENCY_CONFLICT" });
    const other = await adminActor(blocked.accountId);
    await expect(service.release(blocked.accountId, DAY, input, other.actor)).rejects.toMatchObject(
      { code: "BOUNDARY_RELEASE_IDEMPOTENCY_CONFLICT" },
    );
    expect(await releases(blocked.accountId)).toBe(1);
  });

  it("BDRA-3 refuses an exposed capture before any audit or release exists", async () => {
    const blocked = await blockedAccount({ exposed: true });
    const { actor, audits } = await adminActor(blocked.accountId);
    await expect(
      service.release(blocked.accountId, DAY, body(blocked), actor),
    ).rejects.toMatchObject({ code: "BOUNDARY_RELEASE_EXPOSED_PROOF_UNAVAILABLE" });
    expect(await releases(blocked.accountId)).toBe(0);
    expect(await audits()).toBe(0);
    const state = await one(
      "SELECT status FROM account_day_authorities WHERE trading_account_id=$1",
      [blocked.accountId],
    );
    expect(state["status"]).toBe("BLOCKED");
  });

  it("BDRA-4 refuses supplied quote ids (no reference input is accepted) and keeps the restriction", async () => {
    const blocked = await blockedAccount();
    const { actor, audits } = await adminActor(blocked.accountId);
    await expect(
      service.release(blocked.accountId, DAY, body(blocked, { quoteIds: [randomUUID()] }), actor),
    ).rejects.toMatchObject({ code: "BOUNDARY_RELEASE_REFERENCE_NOT_ACCEPTED" });
    expect(await releases(blocked.accountId)).toBe(0);
    expect(await audits()).toBe(0);
  });

  it("BDRA-5 a stale fence, another account's capture and an unknown day are refused with no side effect", async () => {
    const blocked = await blockedAccount();
    const other = await blockedAccount();
    const { actor, audits } = await adminActor(blocked.accountId);
    await expect(
      service.release(
        blocked.accountId,
        DAY,
        body(blocked, { expectedFenceId: randomUUID() }),
        actor,
      ),
    ).rejects.toMatchObject({ code: "STATE_CONFLICT" });
    await expect(
      service.release(blocked.accountId, DAY, body(blocked, { captureId: other.captureId }), actor),
    ).rejects.toMatchObject({ code: "BOUNDARY_RELEASE_CAPTURE_MISMATCH" });
    await expect(
      service.release(blocked.accountId, "2026-10-29", body(blocked), actor),
    ).rejects.toMatchObject({ code: "BOUNDARY_RELEASE_CAPTURE_MISMATCH" });
    await expect(service.release(randomUUID(), DAY, body(blocked), actor)).rejects.toMatchObject({
      code: "BOUNDARY_RELEASE_ACCOUNT_UNKNOWN",
    });
    expect(await releases(blocked.accountId)).toBe(0);
    expect(await audits()).toBe(0);
  });

  it("BDRA-6 a failure after the audit event rolls the audit and the release back; the day stays blocked", async () => {
    const blocked = await blockedAccount();
    const { actor, audits } = await adminActor(blocked.accountId, { fail: true });
    await expect(service.release(blocked.accountId, DAY, body(blocked), actor)).rejects.toThrow(
      "FORCED_ROLLBACK_AFTER_AUDIT",
    );
    expect(await releases(blocked.accountId)).toBe(0);
    expect(await audits()).toBe(0);
    const state = await one(
      "SELECT status FROM account_day_authorities WHERE trading_account_id=$1",
      [blocked.accountId],
    );
    expect(state["status"]).toBe("BLOCKED");
  });

  it("BDRA-7 an unblocked day is not releasable", async () => {
    const blocked = await blockedAccount();
    const { actor } = await adminActor(blocked.accountId);
    await service.release(blocked.accountId, DAY, body(blocked), actor);
    await expect(
      service.release(blocked.accountId, DAY, body(blocked), actor),
    ).rejects.toMatchObject({ code: "BOUNDARY_DAY_NOT_BLOCKED" });
  });

  it("BDRA-8 lists blocked and released days from durable evidence with fence, classification and reason", async () => {
    const flat = await blockedAccount();
    const before = await service.list(flat.accountId);
    expect(boundaryDayListSchema.safeParse(before).error?.issues).toBeUndefined();
    expect(before.days).toHaveLength(1);
    expect(before.days[0]).toMatchObject({
      day: DAY,
      state: "BLOCKED",
      captureId: flat.captureId,
      expectedFenceId: flat.fenceId,
      evidence: "FLAT",
      capturedOpenPositions: 0,
      closedBalance: "100000.00000000",
      releasable: true,
      releaseReason: "FLAT_EVIDENCE_VERIFIED",
      release: null,
    });
    const writes = Number(
      (await one("SELECT count(*)::int AS n FROM admin_audit_events", []))["n"],
    );
    await service.list(flat.accountId);
    expect(Number((await one("SELECT count(*)::int AS n FROM admin_audit_events", []))["n"])).toBe(
      writes,
    );

    const { actor } = await adminActor(flat.accountId);
    const released = await service.release(flat.accountId, DAY, body(flat), actor);
    const after = await service.list(flat.accountId);
    expect(after.days).toHaveLength(1);
    expect(after.days[0]).toMatchObject({
      state: "RELEASED",
      expectedFenceId: null,
      releasable: false,
      releaseReason: "ALREADY_RELEASED",
      release: { releaseId: released.releaseId, auditEventId: released.auditEventId },
    });

    const exposed = await blockedAccount({ exposed: true });
    expect((await service.list(exposed.accountId)).days[0]).toMatchObject({
      evidence: "EXPOSED",
      releasable: false,
      releaseReason: "EXPOSED_PROOF_UNAVAILABLE",
      expectedFenceId: exposed.fenceId,
    });
    await expect(service.list(randomUUID())).rejects.toMatchObject({
      code: "TRADING_ACCOUNT_NOT_FOUND",
    });
  });
});
