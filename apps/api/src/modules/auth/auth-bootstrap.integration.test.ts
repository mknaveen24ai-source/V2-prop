import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { loadApiConfig } from "@propfirm/config/server";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  setAuthorityStateForTest,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppModule } from "../../app.module.js";
import { configureApiApplication } from "../../application.js";
import { UserApiService } from "../users/application/user-api.service.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../../../packages/database/src/migrations", import.meta.url),
);
const input = {
  firstName: "Bootstrap",
  lastName: "Fixture",
  email: "bootstrap@example.test",
  country: "GB",
  password: "synthetic bootstrap regression password",
  passwordConfirmation: "synthetic bootstrap regression password",
  acceptTerms: true,
  acceptPrivacy: true,
  acceptRiskDisclosure: true,
  acceptMarketing: false,
};

describe("fresh migration registration over the actual API", () => {
  let database: IsolatedTestDatabase;
  let app: INestApplication | undefined;
  let url: string;

  beforeEach(async () => {
    const config = loadDatabaseToolingConfig();
    // No reset helper or manual counter seed: every case starts with all normal migrations.
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(config),
      migrationsFolder,
    });
    // The API refuses to boot unless the owner generation is LIVE (Phase 9 design 3).
    await setAuthorityStateForTest(database, "LIVE");
    const databaseUrl = new URL(config.databaseUrl);
    databaseUrl.pathname = "/" + database.databaseName;
    vi.stubEnv("DATABASE_URL", databaseUrl.toString());
    app = await NestFactory.create(AppModule, {
      logger: false,
      abortOnError: false,
      rawBody: true,
    });
    configureApiApplication(app, loadApiConfig());
    await app.listen(0, "127.0.0.1");
    url = await app.getUrl();
  }, 30_000);

  afterEach(async () => {
    try {
      if (app) {
        await app.close();
        app = undefined;
      }
    } finally {
      vi.unstubAllEnvs();
      if (database) {
        await database.close();
        await database.destroy();
      }
    }
  });

  async function register(email: string = input.email) {
    return fetch(url + "/api/v1/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...input, email }),
    });
  }

  async function assertConsistent(count: number) {
    for (const table of [
      "users",
      "trader_profiles",
      "trader_credentials",
      "email_verification_tokens",
      "outbox_messages",
    ]) {
      // S-11 existing-account notices are asserted separately where a test expects one.
      const filter =
        table === "outbox_messages" ? " WHERE event_type<>'TraderRegistrationAttempted'" : "";
      expect(
        (await database.client.query(`SELECT count(*)::text AS n FROM ${table}${filter}`, [])).rows,
      ).toEqual([{ n: String(count) }]);
    }
    expect(
      (await database.client.query("SELECT count(*)::text AS n FROM trader_sessions", [])).rows,
    ).toEqual([{ n: "0" }]);
    expect(
      (
        await database.client.query(
          "SELECT next_value FROM display_id_counters WHERE namespace='USER'",
          [],
        )
      ).rows,
    ).toEqual([{ next_value: String(count + 1) }]);
  }

  it("registers the first user with public display 1, verification outbox and no session", async () => {
    expect(
      (
        await database.client.query(
          "SELECT count(*)::text AS n FROM drizzle.__drizzle_migrations",
          [],
        )
      ).rows,
    ).toEqual([{ n: "67" }]);
    const response = await register();
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ data: { accepted: true } });
    expect(response.headers.has("set-cookie")).toBe(false);
    await assertConsistent(1);
    expect((await database.client.query("SELECT display_number FROM users", [])).rows).toEqual([
      { display_number: "1" },
    ]);
    const saved = (await database.client.query<{ id: string }>("SELECT id FROM users", []))
      .rows[0]!;
    expect(await app!.get(UserApiService).me(saved.id)).toMatchObject({
      id: saved.id,
      displayNumber: "1",
    });
    expect(
      (await database.client.query("SELECT event_type FROM outbox_messages", [])).rows,
    ).toEqual([{ event_type: "TraderEmailVerificationRequested" }]);
    const me = await fetch(url + "/api/v1/me");
    expect(me.status).toBe(401);
  });

  it("allocates unique increasing display numbers for sequential registrations", async () => {
    for (let i = 0; i < 3; i++)
      expect((await register(`sequence-${i}@example.test`)).status).toBe(201);
    await assertConsistent(3);
    expect(
      (await database.client.query("SELECT display_number FROM users ORDER BY display_number", []))
        .rows,
    ).toEqual([1, 2, 3].map((n) => ({ display_number: String(n) })));
  });

  it("serializes eight concurrent real registration requests with complete durable records", async () => {
    const responses = await Promise.all(
      Array.from({ length: 8 }, (_, i) => register(`concurrent-${i}@example.test`)),
    );
    expect(responses.map((response) => response.status)).toEqual(Array(8).fill(201));
    expect(responses.every((response) => !response.headers.has("set-cookie"))).toBe(true);
    await assertConsistent(8);
    expect(
      (await database.client.query("SELECT display_number FROM users ORDER BY display_number", []))
        .rows,
    ).toEqual(Array.from({ length: 8 }, (_, i) => ({ display_number: String(i + 1) })));
    expect(
      (
        await database.client.query(
          `SELECT count(*)::text AS n FROM users u
         JOIN trader_profiles p ON p.user_id=u.id
         JOIN trader_credentials c ON c.user_id=u.id
         JOIN email_verification_tokens t ON t.user_id=u.id
         JOIN outbox_messages o ON o.aggregate_id=u.id`,
          [],
        )
      ).rows,
    ).toEqual([{ n: "8" }]);
  });

  it("rolls back a concurrent duplicate email without consuming a display number", async () => {
    const responses = await Promise.all([register(), register("BOOTSTRAP@example.test")]);
    // S-11: the duplicate is answered exactly like a new account; the owner is emailed instead.
    expect(responses.map((response) => response.status)).toEqual([201, 201]);
    const [first, second] = (await Promise.all(responses.map((response) => response.json()))) as {
      data: unknown;
    }[];
    expect(second?.data).toEqual(first?.data);
    await assertConsistent(1);
    expect(
      (
        await database.client.query(
          "SELECT count(*)::text AS n FROM outbox_messages WHERE event_type='TraderRegistrationAttempted'",
          [],
        )
      ).rows,
    ).toEqual([{ n: "1" }]);
  });

  it("keeps missing-counter failures generic and creates no partial state", async () => {
    await database.client.query("DELETE FROM display_id_counters WHERE namespace='USER'", []);
    const response = await register();
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: { code: "INTERNAL_ERROR" } });
    expect((await database.client.query("SELECT * FROM users", [])).rows).toEqual([]);
    for (const table of [
      "trader_profiles",
      "trader_credentials",
      "email_verification_tokens",
      "trader_sessions",
      "outbox_messages",
    ]) {
      expect((await database.client.query(`SELECT * FROM ${table}`, [])).rows).toEqual([]);
    }
  });

  it("rolls back the counter, user and credentials when the verification outbox insert fails", async () => {
    await database.client.query(
      `CREATE FUNCTION reject_bootstrap_outbox() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'synthetic outbox failure'; END $$;
       CREATE TRIGGER reject_bootstrap_outbox BEFORE INSERT ON outbox_messages
       FOR EACH ROW EXECUTE FUNCTION reject_bootstrap_outbox()`,
      [],
    );
    expect((await register()).status).toBe(500);
    await assertConsistent(0);
    await database.client.query("DROP TRIGGER reject_bootstrap_outbox ON outbox_messages", []);
    expect((await register()).status).toBe(201);
    await assertConsistent(1);
  });

  it("rejects invalid registration input before allocating an ID", async () => {
    const response = await fetch(url + "/api/v1/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...input, email: randomUUID() }),
    });
    expect(response.status).toBe(400);
    await assertConsistent(0);
  });
});
