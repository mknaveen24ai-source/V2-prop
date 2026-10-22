import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { insertAccountRiskHold, withTransaction } from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AccountOperationsService } from "../account-operations/account-operations.service.js";
import { RiskHoldsService } from "./risk-holds.service.js";
import type { RiskHoldResolutionInput } from "./risk-holds.schemas.js";

const ADMIN_ID = "83000000-0000-4000-8000-000000000001";
const OTHER_ADMIN_ID = "83000000-0000-4000-8000-000000000002";
const NOW = new Date("2026-10-14T12:00:00.000Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../packages/database/src/migrations", import.meta.url),
);

function context(actorId = ADMIN_ID) {
  return {
    actorId,
    actorRole: "SUPER_ADMIN" as const,
    sessionId: randomUUID(),
    requestId: randomUUID(),
    correlationId: null,
  };
}

function noClaim(
  version: string,
  category = "NO_THRESHOLD_CROSSING_PROVEN",
): RiskHoldResolutionInput {
  return {
    decision: "NO_CLAIM",
    category: category as "NO_THRESHOLD_CROSSING_PROVEN",
    reason: "Provider historical quotes show equity above every floor in the interval",
    evidence: {
      summary: "Minimum equity 99210.00 against daily floor 98000.00 across the interval",
      references: ["provider-export://2026-10-14/EURUSD"],
      documentSha256: "a".repeat(64),
    },
    expectedVersion: version,
    idempotencyKey: randomUUID(),
  };
}

describe("authorized account risk hold review against PostgreSQL (C3)", () => {
  let database: IsolatedTestDatabase;
  let holds: RiskHoldsService;
  let accounts: AccountOperationsService;
  let display = 830000;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    const clients = { database: database.client } as unknown as RuntimeClients;
    holds = new RiskHoldsService(clients);
    accounts = new AccountOperationsService(clients);
  }, 30_000);

  beforeEach(async () => {
    openEpoch = undefined;
    await resetDatabaseTables(database);
    for (const id of [ADMIN_ID, OTHER_ADMIN_ID])
      await database.client.query(
        `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
         VALUES($1,$2,$2,'Risk Reviewer','SUPER_ADMIN','ACTIVE',$3,$3)`,
        [id, `${id}@risk.test`, NOW],
      );
  });

  afterAll(async () => {
    await database?.close();
    await database?.destroy();
  });

  async function account(status = "ACTIVE", lockReason: string | null = null) {
    const userId = randomUUID();
    const accountId = randomUUID();
    display += 1;
    await database.client.query(
      `INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES($1,$2,$3,$3,'ACTIVE',$4,$4)`,
      [userId, display, `${userId}@risk.test`, NOW],
    );
    await database.client.query(
      `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,
         balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,status,lock_reason,
         rule_snapshot,rule_snapshot_version,created_at,updated_at)
       VALUES($1,$2,$3,'FUNDED','USD',10000,10000,10000,0,0,$4,$5,'{"version":1}'::jsonb,1,$6,$6)`,
      [accountId, userId, `RH-${display}`, status, lockReason, NOW],
    );
    return accountId;
  }

  let openEpoch: string | undefined;
  async function epoch() {
    // One open tenure at a time (single-open index); every interval hold here shares it.
    if (openEpoch !== undefined) return openEpoch;
    const id = randomUUID();
    openEpoch = id;
    await database.client.query(
      `INSERT INTO engine_risk_continuity_epochs(id,engine_instance_id,status,predecessor_state,
         opened_at,evidence_complete_through,checkpointed_at,bootstrap_held_account_count)
       VALUES($1,'engine-review','OPEN','NONE_BOOTSTRAP',$2,$2,$2,0)`,
      [id, NOW],
    );
    return id;
  }

  async function createHold(
    accountId: string,
    kind: "EPOCH_SUPERSEDED_BREACH" | "RISK_INTERVAL_UNCERTAIN",
    createdAt = NOW,
  ) {
    const epochId = kind === "RISK_INTERVAL_UNCERTAIN" ? await epoch() : null;
    const id = randomUUID();
    await withTransaction(database.client.pool, (tx) =>
      insertAccountRiskHold(tx, {
        id,
        tradingAccountId: accountId,
        holdKind: kind,
        sourceKey: epochId ?? `${accountId}:3`,
        continuityEpochId: epochId,
        affectedFrom: new Date(createdAt.getTime() - 60_000),
        affectedUntil: epochId === null ? null : createdAt,
        evidence: { kind, captured: { equity: "97900", floor: "98000" } },
        createdAt,
      }),
    );
    return id;
  }

  async function holdRow(id: string) {
    return (
      await database.client.query<{
        status: string;
        resolution_kind: string | null;
        evidence: unknown;
        evidence_sha256: string;
        version: string;
      }>(
        "SELECT status,resolution_kind,evidence,evidence_sha256,version::text FROM account_risk_holds WHERE id=$1",
        [id],
      )
    ).rows[0]!;
  }

  it("lists pending holds with keyset pagination and serves complete evidence", async () => {
    const accountId = await account();
    const created: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const other = await account();
      created.push(
        await createHold(other, "RISK_INTERVAL_UNCERTAIN", new Date(NOW.getTime() + index * 1000)),
      );
    }
    await createHold(accountId, "EPOCH_SUPERSEDED_BREACH", new Date(NOW.getTime() + 10_000));
    const first = await holds.list({ status: "PENDING_RECONCILIATION", limit: 2 });
    expect(first.items.map((item) => item.id)).toEqual(created.slice(0, 2));
    const second = await holds.list({
      status: "PENDING_RECONCILIATION",
      limit: 2,
      cursor: first.nextCursor!,
    });
    expect(second.items.map((item) => item.id)).toEqual(created.slice(2, 4));
    const filtered = await holds.list({
      status: "PENDING_RECONCILIATION",
      limit: 50,
      accountId,
    });
    expect(filtered.items).toHaveLength(1);
    expect(filtered.nextCursor).toBeNull();
    const detail = await holds.detail(filtered.items[0]!.id);
    expect(detail).toMatchObject({
      holdKind: "EPOCH_SUPERSEDED_BREACH",
      tradingAccountId: accountId,
      evidence: { captured: { equity: "97900", floor: "98000" } },
      allowedDispositions: ["NO_CLAIM:EVIDENCE_INVALID"],
    });
    await expect(
      holds.list({ status: "PENDING_RECONCILIATION", limit: 2, cursor: "bm90LWEtY3Vyc29y" }),
    ).rejects.toMatchObject({ code: "RISK_HOLD_CURSOR_INVALID" });
  });

  it("resolves with documented proof, audits it, replays idempotently and keeps evidence immutable", async () => {
    const accountId = await account();
    const holdId = await createHold(accountId, "RISK_INTERVAL_UNCERTAIN");
    const original = await holdRow(holdId);
    const input = noClaim("0");
    const resolved = await holds.resolve(holdId, input, context(), NOW);
    expect(resolved).toMatchObject({
      status: "RESOLVED_NO_CLAIM",
      resolutionKind: "ADMIN_NO_CLAIM",
      resolutionCategory: "NO_THRESHOLD_CROSSING_PROVEN",
      version: "1",
    });
    // The same actor key and body replays the stored result without a second effect.
    await expect(holds.resolve(holdId, input, context(), NOW)).resolves.toEqual(resolved);
    await expect(
      holds.resolve(
        holdId,
        { ...input, reason: "A different justification for the same key" },
        context(),
        NOW,
      ),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_CONFLICT" });
    // A conflicting disposition from anyone else is refused: the resolution is final.
    await expect(
      holds.resolve(
        holdId,
        noClaim("1", "NOT_EXPOSED_DURING_INTERVAL"),
        context(OTHER_ADMIN_ID),
        NOW,
      ),
    ).rejects.toMatchObject({ code: "RISK_HOLD_ALREADY_RESOLVED" });
    const after = await holdRow(holdId);
    expect(after).toMatchObject({
      status: "RESOLVED_NO_CLAIM",
      evidence: original.evidence,
      evidence_sha256: original.evidence_sha256,
    });
    const trail = await database.client.query<{ source: string; n: number }>(
      `SELECT 'event' AS source,count(*)::int AS n FROM account_events WHERE trading_account_id=$1 AND event_type='AccountRiskHoldResolved'
       UNION ALL SELECT 'outbox',count(*)::int FROM outbox_messages WHERE aggregate_id=$1 AND event_type='AccountRiskHoldResolved'
       UNION ALL SELECT 'audit',count(*)::int FROM security_events WHERE event_type='AccountRiskHoldResolved' AND principal_id=$2
       ORDER BY 1`,
      [accountId, ADMIN_ID],
    );
    expect(trail.rows).toEqual([
      { source: "audit", n: 1 },
      { source: "event", n: 1 },
      { source: "outbox", n: 1 },
    ]);
  });

  it("never waives captured breach evidence and refuses stale or mismatched dispositions", async () => {
    const accountId = await account();
    const holdId = await createHold(accountId, "EPOCH_SUPERSEDED_BREACH");
    await expect(holds.resolve(holdId, noClaim("0"), context(), NOW)).rejects.toMatchObject({
      code: "RISK_HOLD_DISPOSITION_NOT_ALLOWED",
    });
    await expect(
      holds.resolve(holdId, noClaim("7", "EVIDENCE_INVALID"), context(), NOW),
    ).rejects.toMatchObject({ code: "RISK_HOLD_STALE_VERSION" });
    await expect(
      holds.resolve(
        holdId,
        {
          decision: "EXISTING_BREACH",
          riskBreachId: randomUUID(),
          reason: "Account already carries a terminal breach recorded by the Engine",
          expectedVersion: "0",
          idempotencyKey: randomUUID(),
        },
        context(),
        NOW,
      ),
    ).rejects.toMatchObject({ code: "RISK_HOLD_BREACH_MISMATCH" });
    // Once a terminal breach applies, the hold is resolved by it, never dismissed.
    const breachId = randomUUID();
    await database.client.query(
      `INSERT INTO risk_breaches(id,trading_account_id,lifecycle_version,breach_key,profile_type,rule_type,
         observed_balance,observed_equity,evidence,status,detected_at,created_at)
       VALUES($1,$2,1,$3,'FUNDED','FUNDED_STATIC_MAX_LOSS',10000,9790,'{}'::jsonb,'PROCESSING',$4,$4)`,
      [breachId, accountId, `${accountId}:FUNDED_TERMINAL_RISK`, NOW],
    );
    await expect(
      holds.resolve(holdId, noClaim("0", "EVIDENCE_INVALID"), context(), NOW),
    ).rejects.toMatchObject({ code: "RISK_HOLD_EXISTING_BREACH_APPLIES" });
    await expect(
      holds.resolve(
        holdId,
        {
          decision: "EXISTING_BREACH",
          riskBreachId: breachId,
          reason: "Account already carries a terminal breach recorded by the Engine",
          expectedVersion: "0",
          idempotencyKey: randomUUID(),
        },
        context(),
        NOW,
      ),
    ).resolves.toMatchObject({ status: "RESOLVED_CLAIMED", riskBreachId: breachId });
  });

  it("lets exactly one of two concurrent conflicting dispositions win", async () => {
    const accountId = await account();
    const holdId = await createHold(accountId, "RISK_INTERVAL_UNCERTAIN");
    const outcomes = await Promise.allSettled([
      holds.resolve(holdId, noClaim("0"), context(ADMIN_ID), NOW),
      holds.resolve(
        holdId,
        noClaim("0", "NOT_EXPOSED_DURING_INTERVAL"),
        context(OTHER_ADMIN_ID),
        NOW,
      ),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    const rejected = outcomes.find(
      (outcome) => outcome.status === "rejected",
    ) as PromiseRejectedResult;
    expect(rejected.reason).toMatchObject({ code: "RISK_HOLD_ALREADY_RESOLVED" });
    expect((await holdRow(holdId)).version).toBe("1");
  });

  it("refuses an admin unlock under a pending hold and serializes the unlock against a racing hold", async () => {
    const locked = await account("LOCKED", "ADMIN_LOCK:review");
    const holdId = await createHold(locked, "RISK_INTERVAL_UNCERTAIN");
    const unlock = (accountId: string) =>
      accounts.changeStatus(
        accountId,
        "UNLOCK",
        { reason: "Review completed", idempotencyKey: randomUUID() },
        context(),
        NOW,
      );
    await expect(unlock(locked)).rejects.toMatchObject({ code: "ACCOUNT_RISK_HOLD_PENDING" });
    await holds.resolve(holdId, noClaim("0"), context(), NOW);
    await expect(unlock(locked)).resolves.toMatchObject({ status: "ACTIVE" });

    // Race: the hold transaction owns the account lock; the unlock waits and then refuses.
    const racing = await account("LOCKED", "ADMIN_LOCK:review");
    const client = await database.client.pool.connect();
    let outcome!: Promise<string>;
    try {
      await client.query("BEGIN");
      await insertAccountRiskHold(client, {
        id: randomUUID(),
        tradingAccountId: racing,
        holdKind: "EPOCH_SUPERSEDED_BREACH",
        sourceKey: `${racing}:race`,
        continuityEpochId: null,
        affectedFrom: NOW,
        affectedUntil: null,
        evidence: { kind: "EPOCH_SUPERSEDED_BREACH" },
        createdAt: NOW,
      });
      outcome = unlock(racing).then(
        () => "UNLOCKED",
        (error: { code?: string }) => error.code ?? "UNKNOWN",
      );
      await new Promise((resolve) => setTimeout(resolve, 250));
      await client.query("COMMIT");
    } finally {
      client.release();
    }
    expect(await outcome).toBe("ACCOUNT_RISK_HOLD_PENDING");
    expect(
      (await database.client.query("SELECT status FROM trading_accounts WHERE id=$1", [racing]))
        .rows,
    ).toEqual([{ status: "LOCKED" }]);
  });

  it("deduplicates concurrent creation of the same hold", async () => {
    const accountId = await account();
    const insert = () =>
      withTransaction(database.client.pool, (tx) =>
        insertAccountRiskHold(tx, {
          id: randomUUID(),
          tradingAccountId: accountId,
          holdKind: "EPOCH_SUPERSEDED_BREACH",
          sourceKey: `${accountId}:dup`,
          continuityEpochId: null,
          affectedFrom: NOW,
          affectedUntil: null,
          evidence: { kind: "EPOCH_SUPERSEDED_BREACH" },
          createdAt: NOW,
        }),
      );
    const results = await Promise.all([insert(), insert(), insert()]);
    expect(new Set(results.map((result) => result.holdId)).size).toBe(1);
    expect(results.filter((result) => result.created)).toHaveLength(1);
  });
});
