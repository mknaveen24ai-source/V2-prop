import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { SupportWorkspaceService } from "./application/support-workspace.service.js";
import { UserApiService } from "../users/application/user-api.service.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../packages/database/src/migrations", import.meta.url),
);
const NOW = new Date("2026-09-02T12:00:00.000Z");

function responseKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(responseKeys);
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value).flatMap(([key, nested]) => [key, ...responseKeys(nested)]);
}

describe("Day 27 User/Admin/Support persistence", () => {
  let testDatabase: IsolatedTestDatabase;
  let support: SupportWorkspaceService;
  let users: UserApiService;
  let userId: string;
  let adminId: string;
  let teamId: string;
  let firstAgentId: string;
  let secondAgentId: string;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
    const clients = { database: testDatabase.client } as RuntimeClients;
    support = new SupportWorkspaceService(clients);
    users = new UserApiService(clients);
  }, 30_000);

  beforeEach(async () => {
    userId = randomUUID();
    adminId = randomUUID();
    teamId = randomUUID();
    firstAgentId = randomUUID();
    secondAgentId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,email_verified_at,status,token_version,
          created_at,updated_at,version)
       VALUES ($1,270001,$2,$2,$3,'ACTIVE',1,$3,$3,0)`,
      [userId, `${userId}@example.test`, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO trader_profiles
         (user_id,first_name,last_name,country_code,marketing_consent,terms_accepted_at,
          privacy_accepted_at,risk_disclosure_accepted_at,created_at,updated_at)
       VALUES ($1,'Ada','Trader','IN',false,$2,$2,$2,$2,$2)`,
      [userId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,token_version,
          two_factor_enabled,created_at,updated_at,version)
       VALUES ($1,$2,$2,'Admin','SUPER_ADMIN','ACTIVE',1,true,$3,$3,0)`,
      [adminId, `${adminId}@admin.example.test`, NOW],
    );
    await testDatabase.client.query(
      "INSERT INTO support_teams (id,name,active,created_at,updated_at) VALUES ($1,$2,true,$3,$3)",
      [teamId, `Team ${teamId}`, NOW],
    );
    for (const [index, agentId] of [firstAgentId, secondAgentId].entries()) {
      await testDatabase.client.query(
        `INSERT INTO support_agents
           (id,email_normalized,email_original,display_name,team_id,status,token_version,
            created_at,updated_at,version)
         VALUES ($1,$2,$2,$3,$4,'ACTIVE',1,$5,$5,0)`,
        [agentId, `${agentId}@support.example.test`, `Agent ${index + 1}`, teamId, NOW],
      );
    }
  });

  afterEach(async () => resetDatabaseTables(testDatabase));

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  }, 30_000);

  async function createTicket() {
    return support.createTraderTicket({
      userId,
      category: "TRADING",
      subject: "Execution question",
      description: "Please explain the recorded execution.",
      clientMessageId: randomUUID(),
    });
  }

  it("creates an unassigned NEW ticket and hides internal notes from the Trader", async () => {
    const ticket = await createTicket();
    expect(ticket).toMatchObject({ userId, status: "NEW", assignedAgentId: null });
    await support.addSupportMessage({
      agentId: firstAgentId,
      ticketId: ticket.id,
      clientMessageId: randomUUID(),
      body: "Private investigation note",
      internal: true,
    });
    const traderView = await support.traderTicket(userId, ticket.id);
    expect(traderView.messages).toHaveLength(1);
    expect(JSON.stringify(traderView)).not.toContain("Private investigation note");
    const agentView = await support.supportTicket(firstAgentId, ticket.id);
    expect(agentView.messages).toHaveLength(2);
  });

  it("defaults ticket read/list to no customer PII and enables only bounded user context", async () => {
    const ticket = await createTicket();
    const ticketReadOnly = await support.supportTicket(firstAgentId, ticket.id);
    expect(ticketReadOnly.customer).toBeNull();
    expect(ticketReadOnly.userId).toBeNull();
    expect(ticketReadOnly.messages[0]?.authorId).toBeNull();
    expect(ticketReadOnly.statusEvents[0]?.actorId).toBeNull();
    expect(JSON.stringify(ticketReadOnly)).not.toContain(`${userId}@example.test`);
    expect(JSON.stringify(ticketReadOnly)).not.toContain("Ada");
    expect(JSON.stringify(ticketReadOnly)).not.toContain("Trader");

    const ticketListOnly = await support.listSupportTickets({
      agentId: firstAgentId,
      limit: 50,
    });
    expect(ticketListOnly).toHaveLength(1);
    expect(ticketListOnly[0]?.userId).toBeNull();
    expect(responseKeys(ticketListOnly)).not.toContain("customer");
    expect(JSON.stringify(ticketListOnly)).not.toContain(`${userId}@example.test`);

    await expect(
      support.listSupportTickets({ agentId: firstAgentId, userId, limit: 50 }),
    ).rejects.toMatchObject({ code: "SUPPORT_PERMISSION_DENIED" });
    await expect(
      support.listSupportTickets({
        agentId: firstAgentId,
        query: `${userId}@example.test`,
        limit: 50,
      }),
    ).rejects.toMatchObject({ code: "SUPPORT_PERMISSION_DENIED" });
    await expect(
      support.listSupportTickets({
        agentId: firstAgentId,
        query: "Execution question",
        limit: 50,
      }),
    ).resolves.toHaveLength(1);

    const contextSearch = await support.listSupportTickets({
      agentId: firstAgentId,
      query: `${userId}@example.test`,
      limit: 50,
      canReadUserContext: true,
    });
    expect(contextSearch.map((result) => result.id)).toEqual([ticket.id]);
    await expect(
      support.listSupportTickets({
        agentId: firstAgentId,
        userId,
        limit: 50,
        canReadUserContext: true,
      }),
    ).resolves.toHaveLength(1);

    const withContext = await support.supportTicket(firstAgentId, ticket.id, true);
    expect(withContext.userId).toBe(userId);
    expect(withContext.messages[0]?.authorId).toBe(userId);
    expect(withContext.statusEvents[0]?.actorId).toBe(userId);
    expect(withContext.customer).toEqual({
      id: userId,
      displayNumber: "270001",
      email: `${userId}@example.test`,
      status: "ACTIVE",
      firstName: "Ada",
      lastName: "Trader",
      countryCode: "IN",
    });
    expect(responseKeys(withContext.customer)).not.toEqual(
      expect.arrayContaining(["email_normalized", "first_name", "last_name", "country_code"]),
    );
  });

  it("maps Support, User security, Admin detail, and Admin sessions to explicit public DTOs", async () => {
    const ticket = await createTicket();
    await support.claim(firstAgentId, ticket.id);
    await support.escalate(
      firstAgentId,
      ticket.id,
      "Admin authority required",
      "Execution evidence reviewed",
    );
    const supportDetail = await support.supportTicket(firstAgentId, ticket.id, true);
    expect(Object.keys(supportDetail).sort()).toEqual(
      [
        "accountLifecycles",
        "assignedAgentId",
        "assignments",
        "category",
        "closedAt",
        "createdAt",
        "customer",
        "escalations",
        "firstResponseDueAt",
        "id",
        "messages",
        "nextResponseDueAt",
        "priority",
        "publicTicketId",
        "resolutionDueAt",
        "resolvedAt",
        "slaPausedAt",
        "status",
        "statusEvents",
        "subject",
        "teamId",
        "updatedAt",
        "userId",
        "version",
      ].sort(),
    );
    expect(Object.keys(supportDetail.assignments[0] ?? {}).sort()).toEqual(
      [
        "action",
        "actorAdminId",
        "actorAgentId",
        "createdAt",
        "fromAgentId",
        "id",
        "reason",
        "ticketId",
        "toAgentId",
      ].sort(),
    );
    expect(Object.keys(supportDetail.statusEvents[0] ?? {}).sort()).toEqual(
      [
        "actorId",
        "actorType",
        "createdAt",
        "fromStatus",
        "id",
        "reason",
        "ticketId",
        "toStatus",
      ].sort(),
    );
    expect(Object.keys(supportDetail.escalations[0] ?? {}).sort()).toEqual(
      [
        "createdAt",
        "createdByAgentId",
        "id",
        "reason",
        "resolution",
        "resolvedAt",
        "status",
        "summary",
        "targetKey",
        "targetType",
        "ticketId",
      ].sort(),
    );

    const sessionId = randomUUID();
    const sessionExpiry = await testDatabase.client.query<{
      expires_at: Date;
      idle_expires_at: Date;
    }>(
      `INSERT INTO trader_sessions
         (id,user_id,device_id,refresh_family_id,refresh_secret_hash,rotation_counter,token_version,
          created_ip,last_ip,user_agent,approx_country,approx_region,created_at,last_active_at,
          last_refresh_at,expires_at,idle_expires_at,version)
       VALUES ($1,$2,'browser',$3,'hash',0,1,'127.0.0.1','127.0.0.2','test-agent','IN',
               'KA',$4,$4,$4,CURRENT_TIMESTAMP + INTERVAL '1 day',
               CURRENT_TIMESTAMP + INTERVAL '1 day',0)
       RETURNING expires_at, idle_expires_at`,
      [sessionId, userId, randomUUID(), NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO security_events
         (id,principal_type,principal_id,event_type,success,metadata,created_at)
       VALUES ($1,'TRADER',$2,'PASSWORD_CHANGED',true,'{}'::jsonb,$3)`,
      [randomUUID(), userId, NOW],
    );

    expect(await users.security(userId)).toEqual({
      activeSessionCount: 1,
      recentSecurityEvents: [
        { eventType: "PASSWORD_CHANGED", success: true, createdAt: NOW.toISOString() },
      ],
    });
    const adminUser = await users.adminUser(userId);
    expect(adminUser.counts).toEqual({
      accounts: 0,
      challenges: 0,
      funded: 0,
      payments: 0,
      payouts: 0,
      supportTickets: 1,
      activeSessions: 1,
    });
    const sessions = await users.adminUserSessions(userId);
    expect(sessions).toEqual([
      {
        id: sessionId,
        deviceId: "browser",
        createdIp: "127.0.0.1/32",
        lastIp: "127.0.0.2/32",
        userAgent: "test-agent",
        approxCountry: "IN",
        approxRegion: "KA",
        createdAt: NOW.toISOString(),
        lastActiveAt: NOW.toISOString(),
        lastRefreshAt: NOW.toISOString(),
        expiresAt: sessionExpiry.rows[0]!.expires_at.toISOString(),
        idleExpiresAt: sessionExpiry.rows[0]!.idle_expires_at.toISOString(),
        revokedAt: null,
        revokeReason: null,
      },
    ]);

    const allKeys = responseKeys({ supportDetail, adminUser, sessions });
    expect(allKeys.filter((key) => key.includes("_"))).toEqual([]);
    expect(allKeys).not.toEqual(
      expect.arrayContaining([
        "email_normalized",
        "email_original",
        "token_version",
        "refresh_secret_hash",
        "metadata",
      ]),
    );
  });

  it("serializes concurrent claims and records NEW to OPEN exactly once", async () => {
    const ticket = await createTicket();
    const outcomes = await Promise.allSettled([
      support.claim(firstAgentId, ticket.id),
      support.claim(secondAgentId, ticket.id),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    const rejected = outcomes.find((outcome) => outcome.status === "rejected");
    expect(rejected).toMatchObject({ reason: { code: "TICKET_ALREADY_CLAIMED" } });
    const evidence = await testDatabase.client.query<{
      status: string;
      assignments: string;
      events: string;
    }>(
      `SELECT ticket.status,
        (SELECT COUNT(*) FROM ticket_assignments WHERE ticket_id=ticket.id AND action='CLAIM')::text AS assignments,
        (SELECT COUNT(*) FROM ticket_status_events WHERE ticket_id=ticket.id
          AND from_status='NEW' AND to_status='OPEN')::text AS events
       FROM support_tickets ticket WHERE ticket.id=$1`,
      [ticket.id],
    );
    expect(evidence.rows[0]).toEqual({ status: "OPEN", assignments: "1", events: "1" });
  });

  it("keeps lifecycle status unchanged across release, transfer, reassign, and override", async () => {
    const ticket = await createTicket();
    await support.claim(firstAgentId, ticket.id);
    await testDatabase.client.query(
      "UPDATE support_tickets SET status='WAITING_INTERNAL' WHERE id=$1",
      [ticket.id],
    );
    expect(await support.release(firstAgentId, ticket.id, "Shift ended")).toMatchObject({
      status: "WAITING_INTERNAL",
      assignedAgentId: null,
    });
    await support.changeOwner({
      agentId: firstAgentId,
      ticketId: ticket.id,
      toAgentId: firstAgentId,
      action: "REASSIGN",
      reason: "Queue reassignment",
    });
    await support.changeOwner({
      agentId: firstAgentId,
      ticketId: ticket.id,
      toAgentId: secondAgentId,
      action: "TRANSFER",
      reason: null,
    });
    const overridden = await support.changeOwner({
      agentId: firstAgentId,
      ticketId: ticket.id,
      toAgentId: firstAgentId,
      action: "OVERRIDE",
      reason: "Supervisor intervention",
    });
    expect(overridden).toMatchObject({ status: "WAITING_INTERNAL", assignedAgentId: firstAgentId });
    const actions = await testDatabase.client.query<{ action: string }>(
      "SELECT action FROM ticket_assignments WHERE ticket_id=$1 ORDER BY created_at,id",
      [ticket.id],
    );
    expect(actions.rows.map((row) => row.action)).toEqual([
      "CLAIM",
      "RELEASE",
      "REASSIGN",
      "TRANSFER",
      "OVERRIDE",
    ]);
  });

  it("escalates without changing ownership and resolves/reopens through durable status events", async () => {
    const ticket = await createTicket();
    await support.claim(firstAgentId, ticket.id);
    const escalated = await support.escalate(
      firstAgentId,
      ticket.id,
      "Admin authority required",
      "Execution evidence reviewed",
    );
    expect(escalated.ticket).toMatchObject({ status: "ESCALATED", assignedAgentId: firstAgentId });
    expect(await support.resolve(firstAgentId, ticket.id, "Explained to customer")).toMatchObject({
      status: "RESOLVED",
    });
    expect(
      await support.reopenSupportTicket(firstAgentId, ticket.id, "Customer follow-up"),
    ).toMatchObject({ status: "OPEN" });
    const histories = await testDatabase.client.query<{
      escalations: string;
      assignment_escalations: string;
      transitions: string;
    }>(
      `SELECT
        (SELECT COUNT(*) FROM support_escalations WHERE ticket_id=$1)::text AS escalations,
        (SELECT COUNT(*) FROM ticket_assignments WHERE ticket_id=$1 AND action='ESCALATE')::text AS assignment_escalations,
        (SELECT COUNT(*) FROM ticket_status_events WHERE ticket_id=$1)::text AS transitions`,
      [ticket.id],
    );
    expect(histories.rows[0]).toEqual({
      escalations: "1",
      assignment_escalations: "0",
      transitions: "5",
    });
  });

  it("uses durable message idempotency and rejects changed-content reuse", async () => {
    const ticket = await createTicket();
    await support.claim(firstAgentId, ticket.id);
    const key = randomUUID();
    const first = await support.addSupportMessage({
      agentId: firstAgentId,
      ticketId: ticket.id,
      clientMessageId: key,
      body: "Customer-facing answer",
      internal: false,
    });
    const replay = await support.addSupportMessage({
      agentId: firstAgentId,
      ticketId: ticket.id,
      clientMessageId: key,
      body: "Customer-facing answer",
      internal: false,
    });
    expect(replay).toEqual(first);
    await expect(
      support.addSupportMessage({
        agentId: firstAgentId,
        ticketId: ticket.id,
        clientMessageId: key,
        body: "Changed answer",
        internal: false,
      }),
    ).rejects.toMatchObject({ code: "TICKET_MESSAGE_IDEMPOTENCY_CONFLICT" });
  });

  it("updates only allowed Trader profile fields and returns safe user summaries", async () => {
    const profile = await users.updateProfile(userId, {
      firstName: "Grace",
      countryCode: "GB",
      marketingConsent: true,
    });
    expect(profile).toMatchObject({
      id: userId,
      profile: {
        firstName: "Grace",
        lastName: "Trader",
        countryCode: "GB",
        marketingConsent: true,
      },
    });
    expect(JSON.stringify(await users.me(userId))).not.toMatch(
      /password|refresh_secret|token_version/i,
    );
  });

  it("F-03: refuses to move the profile country into a restricted jurisdiction and keeps the old one", async () => {
    for (const countryCode of ["US", "ru", "KP"]) {
      await expect(users.updateProfile(userId, { countryCode })).rejects.toMatchObject({
        code: "JURISDICTION_RESTRICTED",
      });
    }
    expect((await users.me(userId)).profile?.countryCode).toBe("IN");
    // Other profile changes are unaffected.
    await expect(users.updateProfile(userId, { firstName: "Grace" })).resolves.toMatchObject({
      profile: { firstName: "Grace", countryCode: "IN" },
    });
  });

  it("counts only unrevoked unexpired sessions while retaining session history", async () => {
    const activeId = randomUUID();
    const expiredId = randomUUID();
    const revokedId = randomUUID();
    const sessions = await testDatabase.client.query<{
      id: string;
      expires_at: Date;
      revoked_at: Date | null;
    }>(
      `INSERT INTO trader_sessions
         (id,user_id,refresh_family_id,refresh_secret_hash,rotation_counter,token_version,
          created_at,last_active_at,expires_at,revoked_at,version)
       VALUES
         ($1,$4,$5,'hash',0,1,$8,$8,CURRENT_TIMESTAMP + INTERVAL '1 day',NULL,0),
         ($2,$4,$6,'hash',0,1,$8,$8,CURRENT_TIMESTAMP - INTERVAL '1 day',NULL,0),
         ($3,$4,$7,'hash',0,1,$8,$8,CURRENT_TIMESTAMP + INTERVAL '1 day',$8,0)
       RETURNING id, expires_at, revoked_at`,
      [activeId, expiredId, revokedId, userId, randomUUID(), randomUUID(), randomUUID(), NOW],
    );
    expect((await users.security(userId)).activeSessionCount).toBe(1);
    expect((await users.adminUser(userId)).counts.activeSessions).toBe(1);
    const history = await users.adminUserSessions(userId);
    expect(history.map((session) => session.id).sort()).toEqual(
      [activeId, expiredId, revokedId].sort(),
    );
    for (const row of sessions.rows) {
      expect(history.find((session) => session.id === row.id)).toMatchObject({
        createdAt: NOW.toISOString(),
        lastActiveAt: NOW.toISOString(),
        expiresAt: row.expires_at.toISOString(),
        revokedAt: row.revoked_at?.toISOString() ?? null,
      });
    }
  });

  it("suspends and reactivates a Trader atomically while revoking active sessions", async () => {
    const sessionId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO trader_sessions
         (id,user_id,refresh_family_id,refresh_secret_hash,rotation_counter,token_version,
          created_at,last_active_at,expires_at,version)
       VALUES ($1,$2,$3,'hash',0,1,$4,$4,CURRENT_TIMESTAMP + INTERVAL '1 day',0)`,
      [sessionId, userId, randomUUID(), NOW],
    );
    expect((await users.security(userId)).activeSessionCount).toBe(1);
    expect((await users.adminUser(userId)).counts.activeSessions).toBe(1);
    expect(await users.suspend(adminId, userId, "Verified security concern")).toMatchObject({
      status: "SUSPENDED",
    });
    const revoked = await testDatabase.client.query<{ revoked_at: Date | null }>(
      "SELECT revoked_at FROM trader_sessions WHERE id=$1",
      [sessionId],
    );
    expect(revoked.rows[0]?.revoked_at).not.toBeNull();
    expect((await users.security(userId)).activeSessionCount).toBe(0);
    expect((await users.adminUser(userId)).counts.activeSessions).toBe(0);
    expect(await users.reactivate(adminId, userId, "Review completed")).toMatchObject({
      status: "ACTIVE",
    });
    expect((await users.security(userId)).activeSessionCount).toBe(0);
    const events = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM security_events WHERE principal_id=$1",
      [userId],
    );
    expect(events.rows[0]?.count).toBe("2");
  });
});
