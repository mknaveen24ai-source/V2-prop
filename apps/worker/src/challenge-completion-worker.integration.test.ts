import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ChallengeCompletionApiClient } from "./challenge-completion-api.client.js";
import { ChallengeCompletionWorker } from "./challenge-completion-worker.js";

const migrationsFolder = fileURLToPath(
  new URL("../../../packages/database/src/migrations", import.meta.url),
);
const now = new Date("2026-11-16T10:00:00.000Z");

describe("challenge completion outbox claim against PostgreSQL (PF-06B)", () => {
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

  it("claims each of 8 rows exactly once with 4 concurrent lanes", async () => {
    const ids: string[] = [];
    for (let index = 0; index < 8; index += 1) {
      const id = randomUUID();
      ids.push(id);
      await database.client.query(
        `INSERT INTO outbox_messages
           (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
         VALUES ($1,'ChallengeSettlementEvaluated','ChallengeAttempt',$2,$3::jsonb,$4,$4,0)`,
        [id, randomUUID(), JSON.stringify({ attemptId: randomUUID() }), now],
      );
    }
    const worker = new ChallengeCompletionWorker(
      database.client,
      {} as unknown as ChallengeCompletionApiClient,
    );
    const claim = (
      worker as unknown as { claim(at: Date): Promise<{ id: string } | undefined> }
    ).claim.bind(worker);
    const claimed: string[] = [];
    for (let round = 0; round < 10; round += 1) {
      const batch = await Promise.all([claim(now), claim(now), claim(now), claim(now)]);
      for (const row of batch) if (row !== undefined) claimed.push(row.id);
      if (batch.every((row) => row === undefined)) break;
    }
    expect(claimed).toHaveLength(8);
    expect(new Set(claimed).size).toBe(8);
    expect([...claimed].sort()).toEqual([...ids].sort());
    const rows = (
      await database.client.query(
        "SELECT attempt_count FROM outbox_messages WHERE id = ANY($1::uuid[])",
        [ids],
      )
    ).rows as { attempt_count: number }[];
    expect(rows.every((row) => row.attempt_count === 1)).toBe(true);
  });
});
