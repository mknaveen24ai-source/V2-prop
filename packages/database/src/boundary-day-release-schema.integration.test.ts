import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

/**
 * Migration 0060 (D-77): account_day_boundary_releases and release_blocked_boundary_day. The routine
 * rebuilds the daily state from durable evidence and never accepts a typed reference number
 * (BDR-1..8). Fixtures drive the real fence, witness and capture routines with the database risk clock.
 */
const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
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
beforeAll(async () => {
  db = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder,
  });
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

let displayNumber = 820000;
interface Blocked {
  accountId: string;
  captureId: string;
  quoteId: string | null;
}
/** A fresh account taken through provisioning, fence, witness and capture, then BLOCKED for the day. */
async function blockedAccount(
  options: {
    exposed?: boolean;
    symbol?: string;
    snapshot?: Record<string, unknown>;
    block?: boolean;
  } = {},
): Promise<Blocked> {
  await setDatabaseRiskClock(db, INITIAL);
  const userId = randomUUID();
  const accountId = randomUUID();
  await q(
    `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
     VALUES($1,$4,$2,$2,'ACTIVE',$3,$3)`,
    [userId, `${userId}@bdr.test`, INITIAL, ++displayNumber],
  );
  await q(
    `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,
       equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,
       rule_snapshot_version,created_at,updated_at,activated_at)
     VALUES($1,$2,$3,'CHALLENGE','USD',100000,100000,100000,0,0,0,'ACTIVE',$4::jsonb,4,$5,$5,$5)`,
    [accountId, userId, `BDR-${accountId}`, JSON.stringify(options.snapshot ?? SNAPSHOT), INITIAL],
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
  let quoteId: string | null = null;
  const symbol = options.symbol ?? "EURUSD";
  if (options.exposed) {
    const positionId = randomUUID();
    await q(
      `INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version)
       VALUES($1,$2,$4,'BUY',1,1,1.1,$3,'OPEN',0)`,
      [positionId, accountId, INITIAL, symbol],
    );
    await q(
      `INSERT INTO trade_executions(id,trading_account_id,position_id,execution_type,symbol,side,volume,execution_price,required_margin,executed_at,created_at)
       VALUES($1,$2,$3,'OPEN',$5,'BUY',1,1.1,1000,$4,$4)`,
      [randomUUID(), accountId, positionId, INITIAL, symbol],
    );
    const at = new Date(BOUNDARY.getTime() - 5_000);
    await q(
      `INSERT INTO risk_boundary_quotes(id,boundary_at,symbol,bid,ask,provider,feed_instance_id,provider_timestamp,received_at,accepted_at)
       VALUES($1,$2,$4,1.11,1.1101,'test-provider','test-feed',$3,$3,$3)
       ON CONFLICT ON CONSTRAINT risk_boundary_quotes_boundary_symbol_timestamp_unique DO NOTHING`,
      [randomUUID(), BOUNDARY, at, symbol],
    );
    quoteId = String(
      (
        await one(
          "SELECT id FROM risk_boundary_quotes WHERE boundary_at=$1 AND symbol=$3 AND provider_timestamp=$2",
          [BOUNDARY, at, symbol],
        )
      )["id"],
    );
  }
  await setDatabaseRiskClock(db, FREEZE);
  const fence = String((await one("SELECT public.freeze_account_day($1) AS f", [accountId]))["f"]);
  await q("SELECT public.witness_account_day_fence($1,$2)", [accountId, fence]);
  await setDatabaseRiskClock(db, AFTER);
  const captureId = String(
    (await one("SELECT public.capture_account_day_boundary($1,$2::date) AS c", [accountId, DAY]))[
      "c"
    ],
  );
  if (options.block !== false) {
    await q(
      "SELECT public.block_account_day($1,'BOUNDARY_EQUITY_QUOTES_UNAVAILABLE',$2::date,'{}')",
      [accountId, DAY],
    );
  }
  return { accountId, captureId, quoteId };
}

async function admin(accountId: string, over: { action?: string; actor?: string } = {}) {
  const adminId = randomUUID();
  await q(
    `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
     VALUES($1,$2,$2,'BDR admin','SUPER_ADMIN','ACTIVE',$3,$3)`,
    [adminId, `${adminId}@admin.test`, INITIAL],
  );
  const auditId = randomUUID();
  await q(
    `INSERT INTO admin_audit_events(id,surface,actor_id,actor_role,action,target_type,target_id,request_id,recorded_in_transaction)
     VALUES($1,'ADMIN',$2,'SUPER_ADMIN',$3,'TRADING_ACCOUNT',$4,$5,true)`,
    [
      auditId,
      over.actor ?? adminId,
      over.action ?? "RISK_BOUNDARY_DAY_RELEASE",
      accountId,
      `req-${auditId}`,
    ],
  );
  return { adminId, auditId };
}

interface ReleaseArgs {
  blocked: Blocked;
  adminId: string;
  auditId: string;
  key?: string;
  reason?: string;
  quotes?: string[] | null;
  equity?: string | null;
  captureId?: string;
  day?: string;
}
function release(a: ReleaseArgs) {
  return q(
    "SELECT public.release_blocked_boundary_day($1,$2::date,$3,$4,$5,$6,$7,$8::uuid[],$9::numeric) AS id",
    [
      a.blocked.accountId,
      a.day ?? DAY,
      a.captureId ?? a.blocked.captureId,
      a.adminId,
      a.reason ?? "evidence reviewed",
      a.auditId,
      a.key ?? `release-${randomUUID()}`,
      a.quotes ?? null,
      a.equity ?? null,
    ],
  );
}
const dailyOf = (accountId: string) =>
  one(
    `SELECT daily_reference::text AS reference, daily_floor::text AS floor, reference_equity::text AS equity,
            equity_evidence, provenance, reference_source FROM daily_risk_states
      WHERE trading_account_id=$1 AND broker_trading_day=$2::date`,
    [accountId, DAY],
  );
const count = async (table: string, accountId: string): Promise<number> =>
  Number(
    (await one(`SELECT count(*)::int AS n FROM ${table} WHERE trading_account_id=$1`, [accountId]))[
      "n"
    ],
  );

describe("migration 0060 boundary-day release schema (BDR-1..8)", () => {
  it("BDR-1 adds the append-only table and a routine that is not executable by PUBLIC", async () => {
    const b = await blockedAccount();
    const a = await admin(b.accountId);
    await release({ blocked: b, adminId: a.adminId, auditId: a.auditId });
    await expect(
      q("UPDATE account_day_boundary_releases SET reason='tampered again'"),
    ).rejects.toThrow("AUDIT_EVIDENCE_IMMUTABLE");
    await expect(q("DELETE FROM account_day_boundary_releases")).rejects.toThrow(
      "AUDIT_EVIDENCE_IMMUTABLE",
    );
    await expect(q("TRUNCATE account_day_boundary_releases")).rejects.toThrow(
      /AUDIT_EVIDENCE_IMMUTABLE|foreign key/,
    );
    expect(
      await one(
        `SELECT has_function_privilege('public','public.release_blocked_boundary_day(uuid,date,uuid,uuid,text,uuid,text,uuid[],numeric)','EXECUTE') AS pub,
                has_table_privilege('public','public.account_day_boundary_releases','INSERT') AS pub_table,
                (SELECT prosecdef FROM pg_proc WHERE proname='release_blocked_boundary_day') AS definer`,
      ),
    ).toEqual({ pub: false, pub_table: false, definer: true });
    expect(
      Number(
        (
          await one(
            `SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid='account_day_boundary_releases'::regclass AND contype='f'`,
          )
        )["n"],
      ),
    ).toBe(5);
  }, 60_000);

  it("BDR-2 releases a blocked day from a flat capture: the reference is the captured closed balance, the floor R - S*pct/100", async () => {
    const b = await blockedAccount();
    const a = await admin(b.accountId);
    const key = `release-${randomUUID()}`;
    const id = String(
      (await one("SELECT 1 AS x"))["x"] &&
        (await release({ blocked: b, ...a, key })).rows[0]!["id"],
    );
    expect(await dailyOf(b.accountId)).toEqual({
      reference: "100000.00000000",
      floor: "98000.00000000",
      equity: "100000.00000000",
      equity_evidence: "VERIFIED_FLAT",
      provenance: "UTC_FENCE_VERIFIED",
      reference_source: "EOD_MAX",
    });
    expect(
      await one(
        `SELECT authority_blocked_reason, evidence_capture_id::text AS capture, admin_id::text AS admin,
                audit_event_id::text AS audit, idempotency_key FROM account_day_boundary_releases WHERE id=$1`,
        [id],
      ),
    ).toEqual({
      authority_blocked_reason: "BOUNDARY_EQUITY_QUOTES_UNAVAILABLE",
      capture: b.captureId,
      admin: a.adminId,
      audit: a.auditId,
      idempotency_key: key,
    });
    expect(
      await one(
        "SELECT status, blocked_reason FROM account_day_authorities WHERE trading_account_id=$1",
        [b.accountId],
      ),
    ).toEqual({
      status: "OPEN",
      blocked_reason: null,
    });
    // replay: same id, no second row; different arguments under the same key are refused
    expect((await release({ blocked: b, ...a, key })).rows[0]!["id"]).toBe(id);
    expect(await count("account_day_boundary_releases", b.accountId)).toBe(1);
    expect(await count("daily_risk_states", b.accountId)).toBe(2);
    await expect(release({ blocked: b, ...a, key, reason: "a different reason" })).rejects.toThrow(
      "BOUNDARY_RELEASE_IDEMPOTENCY_CONFLICT",
    );
  }, 60_000);

  it("BDR-3 refuses caller-computed exposed equity even with durable matching quotes", async () => {
    const b = await blockedAccount({ exposed: true });
    const a = await admin(b.accountId);
    for (const equity of ["105000", "1", "NaN", "Infinity", "-Infinity"]) {
      await expect(release({ blocked: b, ...a, quotes: [b.quoteId!], equity })).rejects.toThrow(
        "BOUNDARY_RELEASE_EXPOSED_PROOF_UNAVAILABLE",
      );
    }
    expect(await count("daily_risk_states", b.accountId)).toBe(1);
    expect(await count("account_day_boundary_releases", b.accountId)).toBe(0);
    expect(
      await one("SELECT status FROM account_day_authorities WHERE trading_account_id=$1", [
        b.accountId,
      ]),
    ).toEqual({ status: "BLOCKED" });
  }, 60_000);

  it("BDR-4 keeps exposed days blocked with missing or conflicted quote evidence", async () => {
    const b = await blockedAccount({ exposed: true });
    const a = await admin(b.accountId);
    await expect(release({ blocked: b, ...a })).rejects.toThrow(
      "BOUNDARY_RELEASE_EXPOSED_PROOF_UNAVAILABLE",
    );
    await expect(release({ blocked: b, ...a, quotes: [b.quoteId!] })).rejects.toThrow(
      "BOUNDARY_RELEASE_EXPOSED_PROOF_UNAVAILABLE",
    );
    await expect(release({ blocked: b, ...a, equity: "105000" })).rejects.toThrow(
      "BOUNDARY_RELEASE_EXPOSED_PROOF_UNAVAILABLE",
    );
    await expect(
      release({ blocked: b, ...a, quotes: [randomUUID()], equity: "105000" }),
    ).rejects.toThrow("BOUNDARY_RELEASE_EXPOSED_PROOF_UNAVAILABLE");
    await q("UPDATE risk_boundary_quotes SET conflicted=true WHERE id=$1", [b.quoteId]);
    await expect(
      release({ blocked: b, ...a, quotes: [b.quoteId!], equity: "105000" }),
    ).rejects.toThrow("BOUNDARY_RELEASE_EXPOSED_PROOF_UNAVAILABLE");
    expect(await count("daily_risk_states", b.accountId)).toBe(1);
    expect(await count("account_day_boundary_releases", b.accountId)).toBe(0);
    expect(
      await one("SELECT status FROM account_day_authorities WHERE trading_account_id=$1", [
        b.accountId,
      ]),
    ).toEqual({ status: "BLOCKED" });
  }, 60_000);

  it("BDR-5 never accepts a typed reference number for a flat day", async () => {
    const b = await blockedAccount();
    const a = await admin(b.accountId);
    await expect(release({ blocked: b, ...a, equity: "120000" })).rejects.toThrow(
      "BOUNDARY_RELEASE_REFERENCE_NOT_ACCEPTED",
    );
    await expect(release({ blocked: b, ...a, quotes: [randomUUID()] })).rejects.toThrow(
      "BOUNDARY_RELEASE_REFERENCE_NOT_ACCEPTED",
    );
    expect(await count("daily_risk_states", b.accountId)).toBe(1);
  }, 60_000);

  it("BDR-6 refuses another account's capture, a non-BLOCKED day, a wrong day and a repeated day", async () => {
    const b = await blockedAccount();
    const other = await blockedAccount();
    const open = await blockedAccount({ block: false });
    const a = await admin(b.accountId);
    await expect(release({ blocked: b, ...a, captureId: other.captureId })).rejects.toThrow(
      "BOUNDARY_RELEASE_CAPTURE_MISMATCH",
    );
    await expect(release({ blocked: b, ...a, day: "2026-10-29" })).rejects.toThrow(
      "BOUNDARY_RELEASE_DAY_MISMATCH",
    );
    const aOpen = await admin(open.accountId);
    await expect(release({ blocked: open, ...aOpen })).rejects.toThrow("BOUNDARY_DAY_NOT_BLOCKED");
    await release({ blocked: b, ...a });
    const aAgain = await admin(b.accountId);
    await expect(release({ blocked: b, ...aAgain })).rejects.toThrow("BOUNDARY_DAY_NOT_BLOCKED");
    await q(
      "UPDATE account_day_authorities SET status='BLOCKED', blocked_reason='DAILY_STATE_REPLAY_CONFLICT', diagnostic=diagnostic || '{\"permanent\":true,\"day\":\"2026-10-28\"}' WHERE trading_account_id=$1",
      [b.accountId],
    );
    await expect(release({ blocked: b, ...aAgain })).rejects.toThrow(
      "BOUNDARY_RELEASE_PERMANENT_BLOCK",
    );
    await q(
      "UPDATE account_day_authorities SET diagnostic=diagnostic - 'permanent' WHERE trading_account_id=$1",
      [b.accountId],
    );
    await expect(release({ blocked: b, ...aAgain })).rejects.toThrow(
      "BOUNDARY_DAY_ALREADY_RECORDED",
    );
  }, 90_000);

  it("BDR-7 requires the re-authentication audit proof, the EOD_EQUITY mode and a floor that is not already breached", async () => {
    const b = await blockedAccount();
    const wrongAction = await admin(b.accountId, { action: "SOMETHING_ELSE" });
    await expect(release({ blocked: b, ...wrongAction })).rejects.toThrow(
      "BOUNDARY_RELEASE_AUDIT_REQUIRED",
    );
    const otherActor = await admin(b.accountId);
    const stranger = await admin(b.accountId);
    await expect(
      release({ blocked: b, adminId: otherActor.adminId, auditId: stranger.auditId }),
    ).rejects.toThrow("BOUNDARY_RELEASE_AUDIT_REQUIRED");
    const elsewhere = await admin(randomUUID());
    await expect(release({ blocked: b, ...elsewhere })).rejects.toThrow(
      "BOUNDARY_RELEASE_AUDIT_REQUIRED",
    );
    await expect(
      release({
        blocked: b,
        adminId: otherActor.adminId,
        auditId: otherActor.auditId,
        reason: "x",
      }),
    ).rejects.toThrow("BOUNDARY_RELEASE_ARGUMENTS_INVALID");
    // legacy mode: the release routine is not available
    const legacy = await blockedAccount({
      snapshot: { ...SNAPSHOT, dailyReferenceMode: "EOD_CLOSED_BALANCE" },
    });
    const aLegacy = await admin(legacy.accountId);
    await expect(release({ blocked: legacy, ...aLegacy })).rejects.toThrow(
      "BOUNDARY_RELEASE_MODE_UNSUPPORTED",
    );
    // An exposed day cannot be released using a caller-asserted equity, even at a known breach floor.
    const breach = await blockedAccount({ exposed: true, symbol: "USDJPY" });
    const aBreach = await admin(breach.accountId);
    await expect(
      release({ blocked: breach, ...aBreach, quotes: [breach.quoteId!], equity: "96000" }),
    ).rejects.toThrow("BOUNDARY_RELEASE_EXPOSED_PROOF_UNAVAILABLE");
    expect(await count("account_day_boundary_releases", breach.accountId)).toBe(0);
  }, 90_000);

  it("BDR-8 cannot lower a floor below what the evidence guard computes, before or after a release", async () => {
    const b = await blockedAccount();
    const a = await admin(b.accountId);
    const insertLowered = (floor: string) =>
      q(
        `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,reference_equity,
           daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version,provenance,balance_version,
           boundary_capture_id,equity_evidence,quote_evidence)
         VALUES($1,$2,$3::date,100000,100000,100000,$4,'EOD_MAX',$5,4,'UTC_FENCE_VERIFIED',
           (SELECT balance_version FROM risk_boundary_captures WHERE id=$6),$6,'VERIFIED_FLAT',NULL)`,
        [randomUUID(), b.accountId, DAY, floor, AFTER, b.captureId],
      );
    await expect(insertLowered("97999.99999999")).rejects.toThrow("BOUNDARY_RULE_PERCENT_INVALID");
    await release({ blocked: b, ...a });
    expect((await dailyOf(b.accountId))["floor"]).toBe("98000.00000000");
    await expect(
      q("UPDATE daily_risk_states SET daily_floor=90000 WHERE trading_account_id=$1", [
        b.accountId,
      ]),
    ).rejects.toThrow("Verified daily risk evidence is immutable");
  }, 60_000);
});
