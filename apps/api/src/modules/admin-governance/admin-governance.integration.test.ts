import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import type { AuthTokenDeliveryMessage, AuthTokenDeliveryPort } from "../auth/shared/index.js";
import { AdminGovernanceService, type AdminActionContext } from "./admin-governance.service.js";

const ACTOR_ONE = "71000000-0000-4000-8000-000000000001";
const ACTOR_TWO = "71000000-0000-4000-8000-000000000002";
const TARGET = "71000000-0000-4000-8000-000000000003";
const SESSION = "71000000-0000-4000-8000-000000000004";
const FAMILY = "71000000-0000-4000-8000-000000000005";
const migrationsFolder = fileURLToPath(
  new URL("../../../../../packages/database/src/migrations", import.meta.url),
);

describe("Admin governance foundation against PostgreSQL", () => {
  let database: IsolatedTestDatabase;
  let service: AdminGovernanceService;
  const deliveries: AuthTokenDeliveryMessage[] = [];
  const delivery: AuthTokenDeliveryPort = {
    prepare(message) {
      deliveries.push(message);
      return "encrypted-fixture-message";
    },
  };
  const contextOne: AdminActionContext = {
    actorId: ACTOR_ONE,
    actorRole: "SUPER_ADMIN",
    sessionId: SESSION,
    requestId: "request-one",
    correlationId: "correlation-one",
  };
  const contextTwo: AdminActionContext = {
    actorId: ACTOR_TWO,
    actorRole: "SUPER_ADMIN",
    sessionId: randomUUID(),
    requestId: "request-two",
    correlationId: null,
  };

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    service = new AdminGovernanceService(
      { database: database.client } as unknown as RuntimeClients,
      delivery,
    );
    const now = new Date("2026-09-22T08:00:00.000Z");
    for (const [id, email, name, role] of [
      [ACTOR_ONE, "owner-one@example.test", "Owner One", "SUPER_ADMIN"],
      [ACTOR_TWO, "owner-two@example.test", "Owner Two", "SUPER_ADMIN"],
      [TARGET, "operator@example.test", "Operator", "ADMIN"],
    ] as const) {
      await database.client.query(
        `INSERT INTO admin_identities
           (id,email_normalized,email_original,display_name,role,status,token_version,
            two_factor_enabled,totp_secret_encrypted,created_at,updated_at,version)
         VALUES ($1,$2,$2,$3,$4,'ACTIVE',1,true,'encrypted',$5,$5,0)`,
        [id, email, name, role, now],
      );
    }
    await database.client.query(
      `INSERT INTO admin_sessions
         (id,admin_id,refresh_family_id,refresh_secret_hash,token_version,created_at,last_active_at,
          expires_at,idle_expires_at,version)
       VALUES ($1,$2,$3,'hash',1,$4,$4,$5,$5,0)`,
      [SESSION, TARGET, FAMILY, now, new Date("2026-10-22T08:00:00.000Z")],
    );
  }, 30_000);

  afterAll(async () => {
    if (database) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  it("creates an invited Admin without returning credentials and writes a safe immutable audit", async () => {
    const created = await service.createAdmin(contextOne, {
      email: "invited@example.test",
      displayName: "Invited Operator",
      role: "ADMIN",
      permissions: ["TRADER_360_READ"],
      reason: "Add regional operations coverage",
    });
    expect(created).toMatchObject({ status: "INVITED", invitationQueued: true });
    expect(created).not.toHaveProperty("password");
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({ kind: "ADMIN_INVITATION" });
    const queued = await database.client.query<{ payload: unknown; published_at: Date | null }>(
      "SELECT payload,published_at FROM outbox_messages WHERE event_type='AdminInvitationRequested' AND aggregate_id=$1",
      [created.adminId],
    );
    expect(queued.rows).toHaveLength(1);
    expect(queued.rows[0]?.published_at).toBeNull();
    expect(JSON.stringify(queued.rows[0]?.payload)).not.toContain(
      deliveries[0]?.secret ?? "missing",
    );
    const event = await database.client.query<
      { event_type: string; metadata: unknown } & Record<string, unknown>
    >("SELECT event_type,metadata FROM security_events WHERE event_type='ADMIN_CREATED'", []);
    expect(event.rows).toHaveLength(1);
    expect(JSON.stringify(event.rows[0]?.metadata)).not.toMatch(/password|token|secret|hash/i);
  });

  it("rejects self access changes and audits role, disable, enable, and session revoke mutations", async () => {
    await expect(
      service.changeAccess(contextOne, ACTOR_ONE, {
        role: "ADMIN",
        permissions: [],
        reason: "Self change",
      }),
    ).rejects.toMatchObject({ code: "ADMIN_SELF_ACCESS_CHANGE_DENIED" });

    await expect(
      service.changeAccess(contextOne, TARGET, {
        role: "ADMIN",
        permissions: ["TRADER_360_READ", "AUDIT_READ"],
        reason: "Expand read-only operations coverage",
      }),
    ).resolves.toMatchObject({ permissions: ["AUDIT_READ", "TRADER_360_READ"] });
    await expect(
      service.disableAdmin(contextOne, TARGET, { reason: "Temporary access hold" }),
    ).resolves.toMatchObject({ status: "SUSPENDED" });
    await expect(
      service.enableAdmin(contextOne, TARGET, { reason: "Access review completed" }),
    ).resolves.toMatchObject({ status: "ACTIVE" });
    await database.client.query(
      `UPDATE admin_sessions SET revoked_at=NULL,revoke_reason=NULL WHERE id=$1`,
      [SESSION],
    );
    await expect(
      service.revokeAdminSessions(contextOne, TARGET, { reason: "Rotate all active sessions" }),
    ).resolves.toMatchObject({ revokedSessions: 1 });

    const events = await database.client.query<
      { event_type: string; metadata: unknown } & Record<string, unknown>
    >(
      `SELECT event_type,metadata FROM security_events
        WHERE event_type=ANY($1::text[]) ORDER BY created_at`,
      [["ADMIN_ROLE_CHANGED", "ADMIN_DISABLED", "ADMIN_ENABLED", "ADMIN_SESSIONS_REVOKED"]],
    );
    expect(events.rows.map((row) => row.event_type)).toEqual([
      "ADMIN_ROLE_CHANGED",
      "ADMIN_DISABLED",
      "ADMIN_ENABLED",
      "ADMIN_SESSIONS_REVOKED",
    ]);
    expect(events.rows.every((row) => JSON.stringify(row.metadata).includes("request-one"))).toBe(
      true,
    );
  });

  it("prevents requester self-approval and allows a different Super Admin to approve", async () => {
    const requested = await service.requestGovernance(contextOne, {
      actionType: "ADMIN_ACCESS_REVIEW",
      targetType: "ADMIN_IDENTITY",
      targetId: TARGET,
      reason: "Review expanded access",
      payload: { proposedRole: "ADMIN", proposedPermissions: ["AUDIT_READ"] },
    });
    await expect(
      service.decideGovernance(contextOne, requested.id, {
        decision: "APPROVED",
        reason: "I approve my own request",
      }),
    ).rejects.toMatchObject({ code: "GOVERNANCE_SELF_APPROVAL_DENIED" });
    await expect(
      service.decideGovernance(contextTwo, requested.id, {
        decision: "APPROVED",
        reason: "Independent review completed",
      }),
    ).resolves.toEqual({
      id: requested.id,
      status: "APPROVED",
      executionStatus: "AWAITING_EXECUTION",
    });
  });

  it("prevents removal of the final active Super Admin", async () => {
    await database.client.query("UPDATE admin_identities SET status='SUSPENDED' WHERE id=$1", [
      ACTOR_TWO,
    ]);
    await expect(
      service.disableAdmin(contextOne, ACTOR_ONE, { reason: "Would lock out all administrators" }),
    ).rejects.toMatchObject({ code: "LAST_ACTIVE_SUPER_ADMIN" });
    await database.client.query("UPDATE admin_identities SET status='ACTIVE' WHERE id=$1", [
      ACTOR_TWO,
    ]);
  });

  it("searches audit records newest-first by action, entity, actor, and request metadata", async () => {
    const page = await service.listAudit({
      actor: "owner-one@example.test",
      action: "ADMIN_",
      entityType: "ADMIN_IDENTITY",
      entityId: TARGET,
      requestId: "correlation-one",
      limit: 50,
      offset: 0,
    });
    expect(page.items.map((item) => item.action)).toEqual([
      "ADMIN_SESSIONS_REVOKED",
      "ADMIN_ENABLED",
      "ADMIN_DISABLED",
      "ADMIN_ROLE_CHANGED",
    ]);
  });
});
