import { randomUUID } from "node:crypto";
import type { NewsEvent } from "@propfirm/contracts";
import { ManualNewsCalendar } from "../operations/manual-news-calendar.js";
import { riskClockCall, type IsolatedTestDatabase } from "./isolated-test-database.js";
export async function seedManualNewsAdmin(database: IsolatedTestDatabase) {
  const id = randomUUID();
  const now = await riskClockCall(database);
  await database.client.query(
    `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at) VALUES($1,$2,$2,'Synthetic calendar admin','ADMIN','ACTIVE',${now},${now})`,
    [id, id + "@news.test"],
  );
  return id;
}
/** Synthetic events are supplied explicitly by each test; no guessed event times. */
export async function publishManualNewsFixture(
  database: IsolatedTestDatabase,
  actor: string,
  events: NewsEvent[],
  weekStart = "2026-10-12T00:00:00.000Z",
) {
  const calendar = new ManualNewsCalendar(database.client);
  const old = (
    await database.client.query<{ version: string }>(
      "SELECT version::text FROM manual_news_weeks WHERE week_start=$1",
      [weekStart],
    )
  ).rows[0];
  const r = await calendar.save(
    { weekStart, version: old?.version ?? null, events, reason: "Synthetic manual news fixture" },
    actor,
  );
  return calendar.publish(
    weekStart,
    {
      version: r.version,
      contentHash: r.contentHash,
      confirm: true,
      reason: "Synthetic manual publication",
    },
    actor,
  );
}
