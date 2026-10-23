import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { loadWorkerConfig } from "@propfirm/config/server";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { encryptAuthEmail, type AuthEmailMessage } from "@propfirm/shared/auth-email";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AuthEmailWorker } from "./auth-email-worker.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../packages/database/src/migrations", import.meta.url),
);
const config = {
  ...loadWorkerConfig().authEmail,
  provider: "resend" as const,
  from: "security@example.test",
  apiKey: "re_fixture_only",
};
const now = new Date("2026-09-25T10:00:00.000Z");

function tokenHash(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

describe("auth email outbox delivery against PostgreSQL", () => {
  let database: IsolatedTestDatabase;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
  }, 30_000);

  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  it("retries provider failure with the same event id and skips superseded tokens", async () => {
    const userId = randomUUID();
    const tokenId = randomUUID();
    const outboxId = randomUUID();
    const secret = "test-token-with-at-least-thirty-two-characters";
    const expiresAt = new Date(now.getTime() + 60_000);
    const message: AuthEmailMessage = {
      kind: "EMAIL_VERIFICATION",
      recipientEmail: "queued@example.test",
      secret,
      expiresAt: expiresAt.toISOString(),
    };
    await database.client.query(
      `INSERT INTO users (id,display_number,email_normalized,email_original,status,created_at,updated_at,version)
       VALUES ($1,1,'queued@example.test','queued@example.test','ACTIVE',$2,$2,0)`,
      [userId, now],
    );
    await database.client.query(
      `INSERT INTO email_verification_tokens
         (id,user_id,token_hash,created_at,expires_at) VALUES ($1,$2,$3,$4,$5)`,
      [tokenId, userId, tokenHash(secret), now, expiresAt],
    );
    await database.client.query(
      `INSERT INTO outbox_messages
         (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
       VALUES ($1,'TraderEmailVerificationRequested','User',$2,$3::jsonb,$4,$4,0)`,
      [
        outboxId,
        userId,
        JSON.stringify({
          tokenId,
          encryptedMessage: encryptAuthEmail(message, config.encryptionKeyBase64),
        }),
        now,
      ],
    );
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error(`provider echoed ${secret}`))
      .mockResolvedValue(undefined);
    const worker = new AuthEmailWorker(database.client, config, send);

    expect(await worker.runOnce(now)).toBe(1);
    const failed = await database.client.query<{
      attempt_count: number;
      last_error_code: string;
      published_at: Date | null;
      payload: unknown;
    }>(
      "SELECT attempt_count,last_error_code,published_at,payload FROM outbox_messages WHERE id=$1",
      [outboxId],
    );
    expect(failed.rows[0]).toMatchObject({
      attempt_count: 1,
      last_error_code: "AUTH_DELIVERY_UNAVAILABLE",
      published_at: null,
    });
    expect(JSON.stringify(failed.rows[0]?.payload)).not.toContain(secret);
    expect(send).toHaveBeenCalledWith(message, config, outboxId);

    expect(await worker.runOnce(new Date(now.getTime() + 10_000))).toBe(1);
    const delivered = await database.client.query<{
      attempt_count: number;
      published_at: Date | null;
      last_error_code: string | null;
    }>("SELECT attempt_count,published_at,last_error_code FROM outbox_messages WHERE id=$1", [
      outboxId,
    ]);
    expect(delivered.rows[0]?.attempt_count).toBe(2);
    expect(delivered.rows[0]?.published_at).not.toBeNull();
    expect(delivered.rows[0]?.last_error_code).toBeNull();
    expect(send).toHaveBeenCalledTimes(2);

    const staleId = randomUUID();
    await database.client.query(
      "UPDATE email_verification_tokens SET superseded_at=$2 WHERE id=$1",
      [tokenId, now],
    );
    await database.client.query(
      `INSERT INTO outbox_messages
         (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
       VALUES ($1,'TraderEmailVerificationRequested','User',$2,$3::jsonb,$4,$4,0)`,
      [
        staleId,
        userId,
        JSON.stringify({
          tokenId,
          encryptedMessage: encryptAuthEmail(message, config.encryptionKeyBase64),
        }),
        now,
      ],
    );
    expect(await worker.runOnce(now)).toBe(1);
    const stale = await database.client.query<{
      last_error_code: string;
      published_at: Date | null;
    }>("SELECT last_error_code,published_at FROM outbox_messages WHERE id=$1", [staleId]);
    expect(stale.rows[0]?.last_error_code).toBe("AUTH_EMAIL_TOKEN_INACTIVE");
    expect(stale.rows[0]?.published_at).not.toBeNull();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("delivers a queued Admin invitation through the Admin token table", async () => {
    const adminId = randomUUID();
    const invitationId = randomUUID();
    const outboxId = randomUUID();
    const secret = "admin-invite-token-with-at-least-32-characters";
    const expiresAt = new Date(now.getTime() + 60_000);
    const message: AuthEmailMessage = {
      kind: "ADMIN_INVITATION",
      recipientEmail: "admin@example.test",
      secret,
      expiresAt: expiresAt.toISOString(),
    };
    await database.client.query(
      `INSERT INTO admin_identities
         (id,email_normalized,email_original,display_name,role,status,token_version,two_factor_enabled,created_at,updated_at,version)
       VALUES ($1,'admin@example.test','admin@example.test','Invited Admin','ADMIN','INVITED',1,false,$2,$2,0)`,
      [adminId, now],
    );
    await database.client.query(
      `INSERT INTO admin_invitations
         (id,admin_id,token_hash,created_by_admin_id,created_at,expires_at)
       VALUES ($1,$2,$3,$2,$4,$5)`,
      [invitationId, adminId, tokenHash(secret), now, expiresAt],
    );
    await database.client.query(
      `INSERT INTO outbox_messages
         (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
       VALUES ($1,'AdminInvitationRequested','AdminIdentity',$2,$3::jsonb,$4,$4,0)`,
      [
        outboxId,
        adminId,
        JSON.stringify({
          tokenId: invitationId,
          encryptedMessage: encryptAuthEmail(message, config.encryptionKeyBase64),
        }),
        now,
      ],
    );
    const send = vi.fn().mockResolvedValue(undefined);
    expect(await new AuthEmailWorker(database.client, config, send).runOnce(now)).toBe(1);
    expect(send).toHaveBeenCalledWith(message, config, outboxId);
    const result = await database.client.query<{ published_at: Date | null }>(
      "SELECT published_at FROM outbox_messages WHERE id=$1",
      [outboxId],
    );
    expect(result.rows[0]?.published_at).not.toBeNull();
  });

  it("S-11: delivers a tokenless existing-account notice and drops one that went stale", async () => {
    const userId = randomUUID();
    await database.client.query(
      `INSERT INTO users (id,display_number,email_normalized,email_original,status,created_at,updated_at,version)
       VALUES ($1,3,'owner@example.test','owner@example.test','ACTIVE',$2,$2,0)`,
      [userId, now],
    );
    const notice = (expiresAt: Date): AuthEmailMessage => ({
      kind: "ACCOUNT_EXISTS",
      recipientEmail: "owner@example.test",
      secret: "",
      expiresAt: expiresAt.toISOString(),
    });
    const fresh = notice(new Date(now.getTime() + 60_000));
    const [freshId, staleId] = [randomUUID(), randomUUID()];
    for (const [id, message, createdAt] of [
      [freshId, fresh, now],
      [staleId, notice(new Date(now.getTime() - 1)), new Date(now.getTime() - 1_000)],
    ] as const) {
      await database.client.query(
        `INSERT INTO outbox_messages
           (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
         VALUES ($1,'TraderRegistrationAttempted','User',$2,$3::jsonb,$4,$4,0)`,
        [
          id,
          userId,
          JSON.stringify({
            userId,
            encryptedMessage: encryptAuthEmail(message, config.encryptionKeyBase64),
          }),
          createdAt,
        ],
      );
    }
    const send = vi.fn().mockResolvedValue(undefined);
    expect(await new AuthEmailWorker(database.client, config, send).runOnce(now)).toBe(2);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(fresh, config, freshId);
    const result = await database.client.query<{ id: string; last_error_code: string | null }>(
      "SELECT id::text,last_error_code FROM outbox_messages WHERE id = ANY($1::uuid[]) ORDER BY id",
      [[freshId, staleId]],
    );
    expect(Object.fromEntries(result.rows.map((row) => [row.id, row.last_error_code]))).toEqual({
      [freshId]: null,
      [staleId]: "AUTH_EMAIL_TOKEN_INACTIVE",
    });
  });
});
