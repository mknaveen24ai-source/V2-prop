import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { loadApiConfig } from "@propfirm/config/server";
import { processDueLifecycle } from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  plantFundedAccount,
  plantTradingAccounts,
  plantUsers,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AccountOperationsService } from "./account-operations.service.js";
import { ProfileNameCodec } from "../users/application/profile-name.js";

const userId = "82000000-0000-4000-8000-000000000001";
const pendingAccountId = "82000000-0000-4000-8000-000000000002";
const activeAccountId = "82000000-0000-4000-8000-000000000003";
const actorId = "82000000-0000-4000-8000-000000000004";
const sessionId = "82000000-0000-4000-8000-000000000005";
const now = new Date("2026-09-23T08:00:00.000Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../packages/database/src/migrations", import.meta.url),
);

describe("Admin account operations against PostgreSQL", () => {
  let database: IsolatedTestDatabase;
  let service: AccountOperationsService;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    service = new AccountOperationsService({
      database: database.client,
    } as unknown as RuntimeClients);
    await database.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,created_at,updated_at)
       VALUES ($1,8201,'account.owner@example.test','Account.Owner@example.test','ACTIVE',$2,$2)`,
      [userId, now],
    );
    for (const [id, publicId, status, createdAt] of [
      [pendingAccountId, "PZ-PENDING-8201", "PENDING", now],
      [activeAccountId, "PZ-ACTIVE-8201", "ACTIVE", new Date(now.getTime() + 1_000)],
    ] as const) {
      await database.client.query(
        `INSERT INTO trading_accounts
           (id,user_id,public_account_id,purpose,currency,starting_balance,balance,
            equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,
            status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at,version)
         VALUES ($1,$2,$3,'CHALLENGE','USD','5000.00000000','5100.00000000',
                 '5090.00000000','-10.00000000','100.00000000','25.00000000',$4,
                 '{"adminNoteSecret":"must-not-leak"}'::jsonb,3,$5,$5,
                 CASE WHEN $4='ACTIVE' THEN $5::timestamptz ELSE NULL END,7)`,
        [id, userId, publicId, status, createdAt],
      );
    }
    await database.client.query(
      `INSERT INTO orders
         (id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,
          requested_price,status,created_at,version)
       VALUES ('82000000-0000-4000-8000-000000000006',$1,'pending-admin-view','LIMIT',
               'BUY','EURUSD','0.10000000','1.10000000','PENDING',$2,0)`,
      [activeAccountId, now],
    );
    await database.client.query(
      `INSERT INTO account_events
         (id,trading_account_id,sequence,event_type,payload,occurred_at,created_at)
       VALUES ('82000000-0000-4000-8000-000000000007',$1,1,'ACCOUNT_ACTIVATED',
               '{"privateEvidence":"must-not-leak"}'::jsonb,$2,$2)`,
      [activeAccountId, now],
    );
    await database.client.query(
      `INSERT INTO daily_risk_states
         (id,trading_account_id,broker_trading_day,reference_balance,reference_equity,
          daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
       VALUES ('82000000-0000-4000-8000-000000000008',$1,'2026-09-23','5100.00000000',
               '5090.00000000','5100.00000000','4845.00000000','BROKER_DAY_START_BALANCE',$2,3)`,
      [activeAccountId, now],
    );
    await database.client.query(
      `INSERT INTO outbox_messages
         (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
       VALUES ('82000000-0000-4000-8000-000000000009','AccountReferenced',
               'FundedAccount','82000000-0000-4000-8000-000000000010',$1::jsonb,$2,$2,0)`,
      [JSON.stringify({ tradingAccountId: activeAccountId }), now],
    );
    await database.client.query(
      `INSERT INTO idempotency_records
         (scope,idempotency_key,actor_type,actor_id,request_fingerprint,status,
          response_snapshot,created_at,updated_at)
       VALUES ('CLOSE_POSITION',$1,'SYSTEM',$2,'account-operations-fixture','COMPLETED',
               $3::jsonb,$4,$4)`,
      [
        `${activeAccountId}:account-operations-fixture`,
        activeAccountId,
        JSON.stringify({ accountId: activeAccountId }),
        now,
      ],
    );
  }, 30_000);

  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  it("returns real filtered records and bounded durable detail without raw snapshots", async () => {
    const page = await service.list({
      query: "account.owner",
      status: "ACTIVE",
      limit: 25,
      offset: 0,
    });
    expect(page).toMatchObject({
      pagination: { limit: 25, offset: 0, hasMore: false },
      items: [
        {
          id: activeAccountId,
          publicAccountId: "PZ-ACTIVE-8201",
          activity: { pendingOrders: "1", openPositions: "0", executions: "0" },
        },
      ],
    });

    const detail = await service.detail(activeAccountId);
    expect(detail).toMatchObject({
      account: {
        id: activeAccountId,
        balance: "5100.00000000",
        equitySnapshot: "5090.00000000",
        ruleSnapshotVersion: 3,
      },
      counts: {
        orders: "1",
        pending_orders: "1",
        account_events: "1",
        outbox_messages: "1",
        idempotency_records: "1",
      },
      risk: {
        daily: { brokerTradingDay: "2026-09-23", dailyFloor: "4845.00000000" },
      },
    });
    expect(detail.orders).toHaveLength(1);
    expect(detail.events).toEqual([
      expect.objectContaining({ type: "ACCOUNT_ACTIVATED", sequence: "1" }),
    ]);
    const serialized = JSON.stringify(detail);
    expect(serialized).not.toContain("must-not-leak");
    expect(serialized).not.toContain("privateEvidence");
    expect(serialized).not.toContain('"ruleSnapshot":');
  });

  it("DB-02: shows the owner's decrypted profile names in list and detail", async () => {
    const names = new ProfileNameCodec(loadApiConfig().dataProtection);
    const encoded = names.encode("Olive", "Owner");
    // Distinct plaintext proves the service reads the ciphertext.
    await database.client.query(
      `INSERT INTO trader_profiles
         (user_id,first_name,last_name,country_code,marketing_consent,terms_accepted_at,
          privacy_accepted_at,risk_disclosure_accepted_at,created_at,updated_at,
          first_name_encrypted,last_name_encrypted,first_name_search_hmac,last_name_search_hmac)
       VALUES ($1,'Stale','Copy','IN',false,$2,$2,$2,$2,$2,$3,$4,$5,$6)`,
      [
        userId,
        now,
        encoded.firstNameEncrypted,
        encoded.lastNameEncrypted,
        encoded.firstNameSearchHmac,
        encoded.lastNameSearchHmac,
      ],
    );
    try {
      const owner = { firstName: "Olive", lastName: "Owner", countryCode: "IN" };
      const detail = await service.detail(activeAccountId);
      expect(detail.account.owner).toMatchObject(owner);
      const page = await service.list({ query: "account.owner", limit: 25, offset: 0 });
      expect(page.items.map((item) => item.owner)).toEqual([
        expect.objectContaining(owner),
        expect.objectContaining(owner),
      ]);
      expect(JSON.stringify([detail, page])).not.toMatch(/v1:|Stale/);
    } finally {
      await database.client.query("DELETE FROM trader_profiles WHERE user_id=$1", [userId]);
    }
  });

  it("audits previews and never turns a stale preview into a delete command", async () => {
    const context = {
      actorId,
      actorRole: "SUPER_ADMIN" as const,
      sessionId,
      requestId: "request-account-preview",
      correlationId: "correlation-account-preview",
    };
    const safe = await service.deletionPreview(
      pendingAccountId,
      context,
      "Confirm disposable account dependencies",
    );
    expect(safe).toMatchObject({
      hardDeleteAllowed: true,
      recommendedAction: "HARD_DELETE_ALLOWED",
      executionSupported: false,
      previewOnly: true,
    });

    const blocked = await service.deletionPreview(
      activeAccountId,
      context,
      "Review live trading dependencies",
    );
    expect(blocked).toMatchObject({
      hardDeleteAllowed: false,
      tradingHistory: true,
      auditHistory: true,
      openTradingState: true,
      recommendedAction: "DENIED",
      executionSupported: false,
    });
    expect(blocked.blockingDependencies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "orders", count: "1" }),
        expect.objectContaining({ key: "account_events", count: "1" }),
        expect.objectContaining({ key: "daily_risk_states", count: "1" }),
        expect.objectContaining({ key: "outbox_messages", count: "1" }),
        expect.objectContaining({ key: "idempotency_records", count: "1" }),
      ]),
    );

    const events = await database.client.query<
      { event_type: string; metadata: Record<string, unknown> } & Record<string, unknown>
    >(
      `SELECT event_type,metadata FROM security_events
        WHERE event_type='TRADING_ACCOUNT_DELETE_PREVIEWED'
        ORDER BY created_at`,
      [],
    );
    expect(events.rows).toHaveLength(2);
    expect(events.rows[1]?.metadata).toMatchObject({
      reason: "Review live trading dependencies",
      target: { type: "TRADING_ACCOUNT", id: activeAccountId },
      requestId: "request-account-preview",
    });
    expect(
      await database.client.query("SELECT id FROM trading_accounts WHERE id=$1", [activeAccountId]),
    ).toMatchObject({
      rowCount: 1,
    });
  });
  it("serializes duplicate locks, preserves money and working orders, audits once, and replays without relocking", async () => {
    const context = {
      actorId,
      actorRole: "SUPER_ADMIN" as const,
      sessionId,
      requestId: "lock-request",
      correlationId: null,
    };
    const input = { reason: "Account review requested", idempotencyKey: randomUUID() };
    const positionId = randomUUID();
    await database.client.query(
      "INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,status,opened_at) VALUES($1,$2,'EURUSD','BUY','0.1','0.1','1.1','OPEN',$3)",
      [positionId, activeAccountId, now],
    );
    const before = await database.client.query(
      "SELECT balance,equity_snapshot FROM trading_accounts WHERE id=$1",
      [activeAccountId],
    );
    const results = await Promise.all([
      service.changeStatus(activeAccountId, "LOCK", input, context, now),
      service.changeStatus(activeAccountId, "LOCK", input, context, now),
    ]);
    expect(results[0]).toEqual(results[1]);
    expect(results[0]).toMatchObject({ status: "LOCKED", version: "8" });
    const events = await database.client.query(
      "SELECT payload FROM account_events WHERE trading_account_id=$1 AND event_type='AdminAccountLocked'",
      [activeAccountId],
    );
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]).toMatchObject({
      payload: { actorId, sessionId, requestId: "lock-request" },
    });
    expect(
      (
        await database.client.query(
          "SELECT id FROM outbox_messages WHERE aggregate_id=$1 AND event_type='AdminAccountLocked'",
          [activeAccountId],
        )
      ).rows,
    ).toHaveLength(1);
    expect(
      (
        await database.client.query(
          "SELECT id FROM security_events WHERE event_type='AdminAccountLocked'",
          [],
        )
      ).rows,
    ).toHaveLength(1);
    expect(
      (
        await database.client.query(
          "SELECT balance,equity_snapshot FROM trading_accounts WHERE id=$1",
          [activeAccountId],
        )
      ).rows,
    ).toEqual(before.rows);
    expect(
      (
        await database.client.query("SELECT status FROM orders WHERE trading_account_id=$1", [
          activeAccountId,
        ])
      ).rows,
    ).toEqual([{ status: "PENDING" }]);
    expect(
      (
        await database.client.query(
          "SELECT status,open_volume,version::text FROM positions WHERE id=$1",
          [positionId],
        )
      ).rows,
    ).toEqual([{ status: "OPEN", open_volume: "0.10000000", version: "0" }]);
    await expect(
      service.changeStatus(
        activeAccountId,
        "LOCK",
        { ...input, reason: "Different command" },
        context,
      ),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_KEY_CONFLICT" });
    await expect(
      service.changeStatus(
        activeAccountId,
        "UNLOCK",
        { reason: "Review completed", idempotencyKey: randomUUID() },
        context,
        now,
      ),
    ).resolves.toMatchObject({ status: "ACTIVE", version: "9" });
    await service.changeStatus(activeAccountId, "LOCK", input, context, now);
    expect(
      (
        await database.client.query("SELECT status FROM trading_accounts WHERE id=$1", [
          activeAccountId,
        ])
      ).rows,
    ).toEqual([{ status: "ACTIVE" }]);
  });
  it("rejects terminal states, product locks, unresolved breaches, absent accounts, and invalid reasons", async () => {
    const context = {
      actorId,
      actorRole: "SUPER_ADMIN" as const,
      sessionId,
      requestId: "guards",
      correlationId: null,
    };
    const input = () => ({ reason: "Review complete", idempotencyKey: randomUUID() });
    for (const status of ["PENDING", "FAILED", "CLOSED", "ARCHIVED", "BREACH_PROCESSING"]) {
      await database.client.query("UPDATE trading_accounts SET status=$2 WHERE id=$1", [
        pendingAccountId,
        status,
      ]);
      await expect(
        service.changeStatus(pendingAccountId, "UNLOCK", input(), context),
      ).rejects.toMatchObject({ code: "STATE_CONFLICT" });
      await expect(
        service.changeStatus(pendingAccountId, "LOCK", input(), context),
      ).rejects.toMatchObject({ code: "STATE_CONFLICT" });
    }
    await database.client.query(
      "UPDATE trading_accounts SET status='LOCKED',lock_reason='REVIEW_PENDING' WHERE id=$1",
      [pendingAccountId],
    );
    await expect(
      service.changeStatus(pendingAccountId, "UNLOCK", input(), context),
    ).rejects.toMatchObject({ code: "STATE_CONFLICT" });
    await database.client.query(
      "UPDATE trading_accounts SET lock_reason='ADMIN_LOCK:review' WHERE id=$1",
      [pendingAccountId],
    );
    await database.client.query(
      `INSERT INTO risk_breaches(id,trading_account_id,lifecycle_version,breach_key,profile_type,rule_type,observed_balance,observed_equity,evidence,status,detected_at,created_at) VALUES($1,$2,1,$3,'CHALLENGE','DAILY','5100','5000','{}','FINALIZED',$4,$4)`,
      [randomUUID(), pendingAccountId, randomUUID(), now],
    );
    await expect(
      service.changeStatus(pendingAccountId, "UNLOCK", input(), context),
    ).rejects.toMatchObject({ code: "STATE_CONFLICT" });
    await expect(
      service.changeStatus(randomUUID(), "LOCK", input(), context),
    ).rejects.toMatchObject({ code: "TRADING_ACCOUNT_NOT_FOUND" });
    await expect(
      service.changeStatus(activeAccountId, "LOCK", { ...input(), reason: "no" }, context),
    ).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });

  describe("account lifecycle gate (PV-ROLLING-MODEL-002 V16 API twin)", () => {
    const lifecycleContext = {
      actorId,
      actorRole: "SUPER_ADMIN" as const,
      sessionId,
      requestId: "lifecycle-gate",
      correlationId: null,
    };
    const BEFORE_DEADLINE = new Date("2026-11-01T00:00:00.000Z");
    const AFTER_DEADLINE = new Date("2026-11-03T00:00:00.000Z");
    const ACTIVATED = "2026-10-23T12:00:00.000Z"; // deadline 2026-11-02T12:00:00Z
    const command = () => ({ reason: "Account review requested", idempotencyKey: randomUUID() });

    /** A funded account mapped to an OPEN lifecycle (the clock must precede the deadline). */
    async function mappedFundedAccount(): Promise<{ accountId: string; lifecycleId: string }> {
      await setDatabaseRiskClock(database, BEFORE_DEADLINE);
      const owner = randomUUID();
      const accountId = randomUUID();
      const lifecycleId = randomUUID();
      await plantUsers(database.client, [{ id: owner }], now);
      const fundedId = await plantFundedAccount(
        database.client,
        { userId: owner, size: "10000.00000000" },
        now,
      );
      await plantTradingAccounts(
        database.client,
        [{ id: accountId, userId: owner, purpose: "FUNDED" }],
        now,
      );
      await database.client.query(
        `INSERT INTO funded_account_instances(id,funded_account_id,trading_account_id,instance_number,status,started_at)
         VALUES($1,$2,$3,1,'ACTIVE',$4)`,
        [randomUUID(), fundedId, accountId, now],
      );
      await database.client.query(
        "INSERT INTO account_lifecycles(id,scope,funded_account_id,state,version) VALUES($1,'FUNDED',$2,'PENDING_ACTIVATION',0)",
        [lifecycleId, fundedId],
      );
      await database.client.query(
        "INSERT INTO account_lifecycle_accounts(trading_account_id,lifecycle_id,ordinal) VALUES($1,$2,1)",
        [accountId, lifecycleId],
      );
      await database.client.query(
        `UPDATE account_lifecycles SET state='OPEN', activated_at=$2::timestamptz,
           inactivity_deadline_at=$2::timestamptz + interval '240 hours', version=version+1
          WHERE id=$1`,
        [lifecycleId, ACTIVATED],
      );
      return { accountId, lifecycleId };
    }
    const lifecycleState = async (lifecycleId: string) =>
      (
        await database.client.query<{ state: string; version: string }>(
          "SELECT state,version::text FROM account_lifecycles WHERE id=$1",
          [lifecycleId],
        )
      ).rows[0];
    const accountStatus = async (accountId: string) =>
      (
        await database.client.query<{ status: string }>(
          "SELECT status FROM trading_accounts WHERE id=$1",
          [accountId],
        )
      ).rows[0]?.status;

    it("leaves LOCK and UNLOCK on a clear lifecycle unchanged, writes no lifecycle row, and replays an earlier unlock without the gate", async () => {
      const { accountId, lifecycleId } = await mappedFundedAccount();
      const before = await lifecycleState(lifecycleId);
      const lockCommand = command();
      const unlockCommand = command();
      await expect(
        service.changeStatus(accountId, "LOCK", lockCommand, lifecycleContext, now),
      ).resolves.toMatchObject({ status: "LOCKED" });
      const unlocked = await service.changeStatus(
        accountId,
        "UNLOCK",
        unlockCommand,
        lifecycleContext,
        now,
      );
      expect(unlocked).toMatchObject({ status: "ACTIVE" });
      expect(await lifecycleState(lifecycleId)).toEqual(before);

      // The deadline passes. A replay returns the recorded response and does not even run the gate.
      await setDatabaseRiskClock(database, AFTER_DEADLINE);
      await expect(
        service.changeStatus(accountId, "UNLOCK", unlockCommand, lifecycleContext, now),
      ).resolves.toEqual(unlocked);
      expect(await lifecycleState(lifecycleId)).toEqual(before);
    });

    it("refuses ADMIN_UNLOCK on a due-but-open lifecycle and commits the terminalization first", async () => {
      const { accountId, lifecycleId } = await mappedFundedAccount();
      await service.changeStatus(accountId, "LOCK", command(), lifecycleContext, now);
      await setDatabaseRiskClock(database, AFTER_DEADLINE);
      await expect(
        service.changeStatus(accountId, "UNLOCK", command(), lifecycleContext, now),
      ).rejects.toMatchObject({ code: "STATE_CONFLICT" });
      // A fresh read (a different connection from the refused command) sees the committed terminal.
      expect((await lifecycleState(lifecycleId))?.state).toBe("PERMANENTLY_CLOSED");
      expect(await accountStatus(accountId)).toBe("LOCKED");
    });

    it("refuses ADMIN_UNLOCK on a terminal lifecycle and repeats the same refusal on replay", async () => {
      const { accountId, lifecycleId } = await mappedFundedAccount();
      await service.changeStatus(accountId, "LOCK", command(), lifecycleContext, now);
      await setDatabaseRiskClock(database, AFTER_DEADLINE);
      await expect(processDueLifecycle(database.client.pool, lifecycleId)).resolves.toMatchObject({
        result: "TERMINALIZED",
      });
      const terminal = await lifecycleState(lifecycleId);
      const unlockCommand = command();
      const refusal = {
        code: "STATE_CONFLICT",
        message: "The account lifecycle does not permit this operation",
      };
      await expect(
        service.changeStatus(accountId, "UNLOCK", unlockCommand, lifecycleContext, now),
      ).rejects.toMatchObject(refusal);
      await expect(
        service.changeStatus(accountId, "UNLOCK", unlockCommand, lifecycleContext, now),
      ).rejects.toMatchObject(refusal);
      expect(await lifecycleState(lifecycleId)).toEqual(terminal);
      expect(await accountStatus(accountId)).toBe("LOCKED");
      expect(
        (
          await database.client.query(
            "SELECT 1 FROM idempotency_records WHERE scope='ADMIN_ACCOUNT_STATUS' AND idempotency_key LIKE $1",
            [`%:${unlockCommand.idempotencyKey}`],
          )
        ).rowCount,
      ).toBe(0);
    });

    it("refuses ADMIN_LOCK once the lifecycle is terminal and counts the mapped account as lifecycle history", async () => {
      const { accountId, lifecycleId } = await mappedFundedAccount();
      await setDatabaseRiskClock(database, AFTER_DEADLINE);
      await expect(
        service.changeStatus(accountId, "LOCK", command(), lifecycleContext, now),
      ).rejects.toMatchObject({ code: "STATE_CONFLICT" });
      expect((await lifecycleState(lifecycleId))?.state).toBe("PERMANENTLY_CLOSED");
      expect(await accountStatus(accountId)).toBe("ACTIVE");
      const preview = await service.deletionPreview(
        accountId,
        lifecycleContext,
        "Confirm lifecycle dependencies",
      );
      expect(preview.hardDeleteAllowed).toBe(false);
      expect(preview.blockingDependencies).toContainEqual(
        expect.objectContaining({ key: "lifecycle_records", count: "1" }),
      );
    });
  });
});
