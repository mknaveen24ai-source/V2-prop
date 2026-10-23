import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { AdminBreakGlassService } from "./admin-break-glass.service.js";
import type { AdminActionContext } from "./admin-governance.service.js";

const OWNER = "72000000-0000-4000-8000-000000000001";
const OPERATOR = "72000000-0000-4000-8000-000000000002";
const migrationsFolder = fileURLToPath(
  new URL("../../../../../packages/database/src/migrations", import.meta.url),
);

describe("[Rule 8] break-glass elevation against PostgreSQL", () => {
  let database: IsolatedTestDatabase;
  let service: AdminBreakGlassService;
  let owner: AdminActionContext;

  const session = async (adminId: string): Promise<string> => {
    const id = randomUUID();
    const now = new Date();
    await database.client.query(
      `INSERT INTO admin_sessions
         (id,admin_id,refresh_family_id,refresh_secret_hash,token_version,created_at,last_active_at,
          expires_at,idle_expires_at,version)
       VALUES ($1,$2,$3,'hash',1,$4,$4,$5,$5,0)`,
      [id, adminId, randomUUID(), now, new Date(now.getTime() + 3_600_000)],
    );
    return id;
  };
  const context = (actorId: string, sessionId: string): AdminActionContext => ({
    actorId,
    actorRole: actorId === OWNER ? "SUPER_ADMIN" : "ADMIN",
    sessionId,
    requestId: randomUUID(),
    correlationId: null,
  });
  const halted = async () =>
    (
      await database.client.query<{ halted: boolean }>(
        "SELECT halted FROM global_order_halt WHERE id=1",
        [],
      )
    ).rows[0]?.halted;
  const halt = (actor: AdminActionContext) =>
    service.setOrderHalt(actor, {
      halted: true,
      reason: "Regression guard",
      idempotencyKey: randomUUID(),
    });

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    service = new AdminBreakGlassService({
      database: database.client,
    } as unknown as RuntimeClients);
    const now = new Date();
    for (const [id, email, role] of [
      [OWNER, "owner@example.test", "SUPER_ADMIN"],
      [OPERATOR, "operator@example.test", "ADMIN"],
    ] as const) {
      await database.client.query(
        `INSERT INTO admin_identities
           (id,email_normalized,email_original,display_name,role,status,token_version,
            two_factor_enabled,totp_secret_encrypted,created_at,updated_at,version)
         VALUES ($1,$2,$2,$2,$3,'ACTIVE',1,true,'encrypted',$4,$4,0)`,
        [id, email, role, now],
      );
    }
  }, 30_000);

  beforeEach(async () => {
    owner = context(OWNER, await session(OWNER));
  });

  afterAll(async () => {
    if (database) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  it("refuses privileged actions without elevation and refuses elevation to a non-Super Admin", async () => {
    await expect(service.requireActive(owner)).rejects.toMatchObject({
      code: "BREAK_GLASS_REQUIRED",
    });
    await expect(halt(owner)).rejects.toMatchObject({ code: "BREAK_GLASS_REQUIRED" });
    await expect(
      service.activate(context(OPERATOR, await session(OPERATOR)), "Operator escalation"),
    ).rejects.toMatchObject({ code: "BREAK_GLASS_SESSION_INVALID" });
    expect(await halted()).toBe(false);
  });

  it("allows one active elevation per session, then refuses after revoke", async () => {
    const elevation = await service.activate(owner, "Incident response");
    await expect(service.requireActive(owner)).resolves.toBe(elevation.breakGlassId);
    await expect(service.activate(owner, "Second elevation")).rejects.toMatchObject({
      code: "BREAK_GLASS_ALREADY_ACTIVE",
    });
    // Elevation is bound to the session that activated it.
    await expect(service.requireActive(context(OWNER, await session(OWNER)))).rejects.toMatchObject(
      { code: "BREAK_GLASS_REQUIRED" },
    );

    await service.revoke(owner, "Incident closed");
    await expect(service.requireActive(owner)).rejects.toMatchObject({
      code: "BREAK_GLASS_REQUIRED",
    });
    await expect(halt(owner)).rejects.toMatchObject({ code: "BREAK_GLASS_REQUIRED" });
    expect(await halted()).toBe(false);
  });

  it("refuses an expired elevation and one whose session token version is stale", async () => {
    const past = Date.now() - 3_600_000;
    await database.client.query(
      `INSERT INTO admin_break_glass_sessions
         (id,admin_id,admin_session_id,reason,request_id,activated_at,expires_at)
       VALUES ($1,$2,$3,'Expired elevation','request',$4,$5)`,
      [randomUUID(), OWNER, owner.sessionId, new Date(past), new Date(past + 900_000)],
    );
    await expect(service.requireActive(owner)).rejects.toMatchObject({
      code: "BREAK_GLASS_REQUIRED",
    });
    await expect(halt(owner)).rejects.toMatchObject({ code: "BREAK_GLASS_REQUIRED" });

    await service.activate(owner, "Fresh elevation");
    await database.client.query("UPDATE admin_sessions SET token_version=0 WHERE id=$1", [
      owner.sessionId,
    ]);
    await expect(service.requireActive(owner)).rejects.toMatchObject({
      code: "BREAK_GLASS_REQUIRED",
    });
    expect(await halted()).toBe(false);
  });
});
