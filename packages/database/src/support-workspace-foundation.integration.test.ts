import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import { applyMigrations } from "./migrations/migrate.js";

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const NOW = new Date("2026-09-02T12:00:00.000Z");
const TICKET_TABLES = [
  "support_escalations",
  "support_messages",
  "support_teams",
  "support_tickets",
  "ticket_assignments",
  "ticket_status_events",
] as const;

async function createPre0017MigrationsFolder(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "propfirm-pre-0017-"));
  const metaFolder = join(folder, "meta");
  await mkdir(metaFolder);
  const journal = JSON.parse(
    await readFile(join(migrationsFolder, "meta", "_journal.json"), "utf8"),
  ) as {
    readonly entries: readonly { readonly tag: string }[];
  };
  const entries = journal.entries.slice(0, 17);
  await writeFile(
    join(metaFolder, "_journal.json"),
    `${JSON.stringify({ ...journal, entries }, null, 2)}\n`,
  );
  await Promise.all(
    entries.map((entry) =>
      copyFile(join(migrationsFolder, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`)),
    ),
  );
  return folder;
}

describe("Support workspace persistence foundation", () => {
  let testDatabase: IsolatedTestDatabase;
  let userId: string;
  let teamId: string;
  let firstAgentId: string;
  let secondAgentId: string;
  let ticketId: string;

  beforeAll(async () => {
    const config = loadDatabaseToolingConfig();
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
  }, 30_000);

  beforeEach(async () => {
    userId = randomUUID();
    teamId = randomUUID();
    firstAgentId = randomUUID();
    secondAgentId = randomUUID();
    ticketId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO users
         (id,display_number,email_normalized,email_original,status,token_version,
          created_at,updated_at,version)
       VALUES ($1,270001,$2,$2,'ACTIVE',1,$3,$3,0)`,
      [userId, `${userId}@example.test`, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO support_teams (id,name,active,created_at,updated_at)
       VALUES ($1,$2,true,$3,$3)`,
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
    await testDatabase.client.query(
      `INSERT INTO support_tickets
         (id,public_ticket_id,user_id,category,priority,status,assigned_agent_id,team_id,
          subject,created_at,updated_at,version)
       VALUES ($1,$2,$3,'TRADING','NORMAL','NEW',NULL,$4,'Execution question',$5,$5,0)`,
      [ticketId, `TK-${ticketId}`, userId, teamId, NOW],
    );
  });

  afterEach(async () => resetDatabaseTables(testDatabase));

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  });

  it("applies exactly 35 migrations and 114 application tables with the six Support tables", async () => {
    const migrations = await testDatabase.client.query<{ count: string }>(
      "SELECT COUNT(*) AS count FROM drizzle.__drizzle_migrations",
      [],
    );
    const tables = await testDatabase.client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`,
      [],
    );
    expect(migrations.rows[0]?.count).toBe("35");
    expect(tables.rowCount).toBe(114);
    expect(tables.rows.map((row) => row.table_name)).toEqual(
      expect.arrayContaining([...TICKET_TABLES]),
    );
  });

  it("upgrades populated and null-team 0016 agents without rewriting legacy team IDs", async () => {
    const pre0017Folder = await createPre0017MigrationsFolder();
    let upgradeDatabase: IsolatedTestDatabase | undefined;
    try {
      const config = loadDatabaseToolingConfig();
      upgradeDatabase = await createIsolatedTestDatabase({
        authorization: authorizeDestructiveTestDatabase(config),
        migrationsFolder: pre0017Folder,
      });
      const legacyAgentId = randomUUID();
      const nullTeamAgentId = randomUUID();
      const legacyTeamId = randomUUID();
      await upgradeDatabase.client.query(
        `INSERT INTO support_agents
           (id,email_normalized,email_original,display_name,team_id,status,token_version,
            created_at,updated_at,version)
         VALUES
           ($1,$2,$2,'Legacy assigned agent',$3,'ACTIVE',1,$4,$4,0),
           ($5,$6,$6,'Legacy unassigned agent',NULL,'ACTIVE',1,$4,$4,0)`,
        [
          legacyAgentId,
          `${legacyAgentId}@support.example.test`,
          legacyTeamId,
          NOW,
          nullTeamAgentId,
          `${nullTeamAgentId}@support.example.test`,
        ],
      );

      await applyMigrations({ database: upgradeDatabase.client.db, migrationsFolder });

      const agents = await upgradeDatabase.client.query<{ id: string; team_id: string | null }>(
        "SELECT id,team_id FROM support_agents WHERE id=ANY($1::uuid[]) ORDER BY id",
        [[legacyAgentId, nullTeamAgentId]],
      );
      expect(agents.rows.find((row) => row.id === legacyAgentId)?.team_id).toBe(legacyTeamId);
      expect(agents.rows.find((row) => row.id === nullTeamAgentId)?.team_id).toBeNull();

      const placeholder = await upgradeDatabase.client.query<{
        active: boolean;
        id: string;
        name: string;
      }>("SELECT id,name,active FROM support_teams WHERE id=$1", [legacyTeamId]);
      expect(placeholder.rows).toEqual([
        {
          id: legacyTeamId,
          name: `Legacy migration placeholder team ${legacyTeamId}`,
          active: false,
        },
      ]);

      const missingTeamId = randomUUID();
      await expect(
        upgradeDatabase.client.query("UPDATE support_agents SET team_id=$2 WHERE id=$1", [
          nullTeamAgentId,
          missingTeamId,
        ]),
      ).rejects.toMatchObject({ code: "23503" });
      const migrations = await upgradeDatabase.client.query<{ count: string }>(
        "SELECT COUNT(*) AS count FROM drizzle.__drizzle_migrations",
        [],
      );
      expect(migrations.rows[0]?.count).toBe("35");
    } finally {
      if (upgradeDatabase !== undefined) {
        await upgradeDatabase.close();
        await upgradeDatabase.destroy();
      }
      await rm(pre0017Folder, { recursive: true, force: true });
    }
  }, 30_000);

  it("installs NO ACTION foreign keys including the existing support_agents team relation", async () => {
    const foreignKeys = await testDatabase.client.query<{
      table_name: string;
      column_name: string;
      foreign_table_name: string;
      confdeltype: string;
      confupdtype: string;
    }>(
      `SELECT source.relname AS table_name,attribute.attname AS column_name,
              target.relname AS foreign_table_name,constraint_row.confdeltype,
              constraint_row.confupdtype
         FROM pg_constraint constraint_row
         JOIN pg_class source ON source.oid=constraint_row.conrelid
         JOIN pg_class target ON target.oid=constraint_row.confrelid
         JOIN LATERAL unnest(constraint_row.conkey) WITH ORDINALITY key(attnum,ord) ON true
         JOIN pg_attribute attribute ON attribute.attrelid=source.oid AND attribute.attnum=key.attnum
        WHERE constraint_row.contype='f'
          AND source.relname = ANY($1::text[])
        ORDER BY source.relname,attribute.attname`,
      [[...TICKET_TABLES, "support_agents"]],
    );
    expect(foreignKeys.rows).toContainEqual({
      table_name: "support_agents",
      column_name: "team_id",
      foreign_table_name: "support_teams",
      confdeltype: "a",
      confupdtype: "a",
    });
    expect(
      foreignKeys.rows.every((row) => row.confdeltype === "a" && row.confupdtype === "a"),
    ).toBe(true);
    expect(foreignKeys.rowCount).toBe(13);
  });

  it.each([
    ["category", "UNKNOWN"],
    ["priority", "CRITICAL"],
    ["status", "REOPENED"],
  ])("rejects invalid ticket %s values", async (column, value) => {
    await expect(
      testDatabase.client.query(`UPDATE support_tickets SET ${column}=$2 WHERE id=$1`, [
        ticketId,
        value,
      ]),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("keeps internal notes distinct and idempotent messages duplicate-safe", async () => {
    const clientMessageId = randomUUID();
    await testDatabase.client.query(
      `INSERT INTO support_messages
         (id,ticket_id,client_message_id,author_type,author_id,visibility,body,created_at)
       VALUES ($1,$2,$3,'SUPPORT',$4,'INTERNAL_NOTE','Investigating',$5)`,
      [randomUUID(), ticketId, clientMessageId, firstAgentId, NOW],
    );
    await expect(
      testDatabase.client.query(
        `INSERT INTO support_messages
           (id,ticket_id,client_message_id,author_type,author_id,visibility,body,created_at)
         VALUES ($1,$2,$3,'SUPPORT',$4,'INTERNAL_NOTE','Retry',$5)`,
        [randomUUID(), ticketId, clientMessageId, firstAgentId, NOW],
      ),
    ).rejects.toMatchObject({ code: "23505" });
    await expect(
      testDatabase.client.query(
        `INSERT INTO support_messages
           (id,ticket_id,author_type,author_id,visibility,body,created_at)
         VALUES ($1,$2,'TRADER',$3,'INTERNAL_NOTE','Must remain private',$4)`,
        [randomUUID(), ticketId, userId, NOW],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });

  it("allows exactly one PostgreSQL-authoritative concurrent claim winner", async () => {
    const claim = async (agentId: string) => {
      const client = await testDatabase.client.pool.connect();
      try {
        await client.query("BEGIN");
        const updated = await client.query<{ from_status: string }>(
          `UPDATE support_tickets
              SET assigned_agent_id=$2,status=CASE WHEN status='NEW' THEN 'OPEN' ELSE status END,
                  updated_at=$3,version=version+1
            WHERE id=$1 AND assigned_agent_id IS NULL
          RETURNING CASE WHEN status='OPEN' THEN 'NEW' ELSE status END AS from_status`,
          [ticketId, agentId, NOW],
        );
        if (updated.rowCount !== 1) {
          await client.query("ROLLBACK");
          return false;
        }
        await client.query(
          `INSERT INTO ticket_assignments
             (id,ticket_id,action,to_agent_id,actor_agent_id,created_at)
           VALUES ($1,$2,'CLAIM',$3,$3,$4)`,
          [randomUUID(), ticketId, agentId, NOW],
        );
        await client.query(
          `INSERT INTO ticket_status_events
             (id,ticket_id,from_status,to_status,actor_type,actor_id,created_at)
           VALUES ($1,$2,'NEW','OPEN','SUPPORT',$3,$4)`,
          [randomUUID(), ticketId, agentId, NOW],
        );
        await client.query("COMMIT");
        return true;
      } catch (error: unknown) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    };

    const outcomes = await Promise.all([claim(firstAgentId), claim(secondAgentId)]);
    expect(outcomes.filter(Boolean)).toHaveLength(1);
    const state = await testDatabase.client.query<{
      assigned_agent_id: string;
      status: string;
      assignments: string;
      status_events: string;
    }>(
      `SELECT ticket.assigned_agent_id,ticket.status,
              (SELECT COUNT(*) FROM ticket_assignments WHERE ticket_id=ticket.id)::text AS assignments,
              (SELECT COUNT(*) FROM ticket_status_events WHERE ticket_id=ticket.id)::text AS status_events
         FROM support_tickets ticket WHERE ticket.id=$1`,
      [ticketId],
    );
    expect([firstAgentId, secondAgentId]).toContain(state.rows[0]?.assigned_agent_id);
    expect(state.rows[0]).toMatchObject({ status: "OPEN", assignments: "1", status_events: "1" });
  });

  it("retains lifecycle status through release and transfer while preserving assignment history", async () => {
    await testDatabase.client.query(
      "UPDATE support_tickets SET assigned_agent_id=$2,status='WAITING_INTERNAL' WHERE id=$1",
      [ticketId, firstAgentId],
    );
    await testDatabase.client.query(
      `WITH released AS (
         UPDATE support_tickets SET assigned_agent_id=NULL,updated_at=$3,version=version+1
          WHERE id=$1 AND assigned_agent_id=$2 RETURNING assigned_agent_id
       )
       INSERT INTO ticket_assignments
         (id,ticket_id,action,from_agent_id,actor_agent_id,created_at)
       SELECT $4,$1,'RELEASE',$2,$2,$3 FROM released`,
      [ticketId, firstAgentId, NOW, randomUUID()],
    );
    const transferAt = new Date(NOW.getTime() + 1_000);
    await testDatabase.client.query(
      `WITH transferred AS (
         UPDATE support_tickets SET assigned_agent_id=$3,updated_at=$4,version=version+1
          WHERE id=$1 AND assigned_agent_id IS NULL RETURNING assigned_agent_id
       )
       INSERT INTO ticket_assignments
         (id,ticket_id,action,from_agent_id,to_agent_id,actor_agent_id,created_at)
       SELECT $5,$1,'TRANSFER',NULL,$3,$2,$4 FROM transferred`,
      [ticketId, firstAgentId, secondAgentId, transferAt, randomUUID()],
    );
    const state = await testDatabase.client.query<{ assigned_agent_id: string; status: string }>(
      "SELECT assigned_agent_id,status FROM support_tickets WHERE id=$1",
      [ticketId],
    );
    const actions = await testDatabase.client.query<{ action: string }>(
      "SELECT action FROM ticket_assignments WHERE ticket_id=$1 ORDER BY created_at,id",
      [ticketId],
    );
    expect(state.rows[0]).toEqual({ assigned_agent_id: secondAgentId, status: "WAITING_INTERNAL" });
    expect(actions.rows.map((row) => row.action)).toEqual(["RELEASE", "TRANSFER"]);
  });

  it("retains status and escalation history and rejects invalid relations", async () => {
    await testDatabase.client.query(
      `INSERT INTO support_escalations
         (id,ticket_id,target_type,target_key,reason,summary,status,created_by_agent_id,created_at)
       VALUES ($1,$2,'SUPER_ADMIN','SUPER_ADMIN','Provider evidence needed','Execution dispute','OPEN',$3,$4)`,
      [randomUUID(), ticketId, firstAgentId, NOW],
    );
    await testDatabase.client.query(
      `INSERT INTO ticket_status_events
         (id,ticket_id,from_status,to_status,actor_type,actor_id,reason,created_at)
       VALUES ($1,$2,'NEW','ESCALATED','SUPPORT',$3,'Provider evidence needed',$4)`,
      [randomUUID(), ticketId, firstAgentId, NOW],
    );
    await testDatabase.client.query(
      "UPDATE support_tickets SET status='ESCALATED',updated_at=$2,version=version+1 WHERE id=$1",
      [ticketId, NOW],
    );
    await expect(
      testDatabase.client.query(
        `INSERT INTO support_escalations
           (id,ticket_id,target_type,target_key,reason,summary,status,created_by_agent_id,created_at)
         VALUES ($1,$2,'SUPER_ADMIN','SUPER_ADMIN','Reason','Summary','OPEN',$3,$4)`,
        [randomUUID(), randomUUID(), firstAgentId, NOW],
      ),
    ).rejects.toMatchObject({ code: "23503" });
    await expect(
      testDatabase.client.query("DELETE FROM support_tickets WHERE id=$1", [ticketId]),
    ).rejects.toMatchObject({ code: "23503" });
    const evidence = await testDatabase.client.query<{
      status_events: string;
      escalations: string;
    }>(
      `SELECT
         (SELECT COUNT(*) FROM ticket_status_events WHERE ticket_id=$1)::text AS status_events,
         (SELECT COUNT(*) FROM support_escalations WHERE ticket_id=$1)::text AS escalations`,
      [ticketId],
    );
    expect(evidence.rows[0]).toEqual({ status_events: "1", escalations: "1" });
  });
});
