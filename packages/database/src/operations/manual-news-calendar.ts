import { createHash, randomUUID } from "node:crypto";
import type { NewsEvent, NewsDraft, NewsPublish } from "@propfirm/contracts";
import { newsDraftSchema, newsBlackouts, newsPublishSchema } from "@propfirm/contracts";
import type { DatabaseClient } from "../client/index.js";
import { withTransaction, type DatabaseTransaction } from "../transactions/index.js";
/** O-02: lets the API write its admin audit event inside the same transaction as the calendar
 * change. Optional; the calendar stays usable without it. */
export type ManualNewsInTransaction = (
  transaction: DatabaseTransaction,
  change: {
    readonly action: "DRAFT_SAVED" | "PUBLISHED";
    readonly weekStart: string;
    readonly version: string;
    readonly reason: string;
  },
) => Promise<void>;
interface Week extends Record<string, unknown> {
  week_start: Date;
  version: string;
  published_version: string | null;
  events: NewsEvent[];
  updated_at: Date;
  updated_by: string;
}
function review(w: Week) {
  const events = [...w.events].sort(
    (a, b) => a.scheduledAt.localeCompare(b.scheduledAt) || a.id.localeCompare(b.id),
  );
  const weekStart = w.week_start.toISOString();
  const contentHash = createHash("sha256")
    .update(JSON.stringify({ weekStart, version: w.version, events }))
    .digest("hex");
  return {
    weekStart,
    version: w.version,
    publishedVersion: w.published_version,
    events: newsBlackouts(events),
    contentHash,
  };
}
/** Publication locks week then calendar exclusively; never financial accounts.
 * Exposure writers retain account -> shared calendar ordering. */
export class ManualNewsCalendar {
  constructor(readonly database: DatabaseClient) {}
  async list(offset = 0) {
    await this.database.query("SELECT public.assert_manual_news_authority()", []);
    return (
      await this.database.query<Week>(
        "SELECT * FROM manual_news_weeks ORDER BY week_start DESC LIMIT 52 OFFSET $1",
        [offset],
      )
    ).rows.map(review);
  }
  async review(weekStart: string) {
    await this.database.query("SELECT public.assert_manual_news_authority()", []);
    const w = (
      await this.database.query<Week>("SELECT * FROM manual_news_weeks WHERE week_start=$1", [
        weekStart,
      ])
    ).rows[0];
    if (!w) throw new Error("NEWS_WEEK_NOT_FOUND");
    return review(w);
  }
  async upcoming() {
    await this.database.query("SELECT public.assert_manual_news_authority()", []);
    const rows = await this.database.query<{
      id: string;
      title: string;
      currency: string;
      impact: NewsEvent["impact"];
      scheduled_at: Date;
      status: NewsEvent["status"];
    }>(
      `SELECT e.id,e.title,e.currency,e.impact,e.scheduled_at,e.status FROM economic_events e JOIN economic_event_revisions r ON r.event_id=e.id AND r.superseded_at IS NULL JOIN manual_news_publications p ON p.publication_run_id=r.publication_run_id WHERE e.provider='MANUAL_ADMIN' AND e.status='SCHEDULED' AND e.scheduled_at+interval '3 minutes'>public.prop_venturas_risk_now() ORDER BY e.scheduled_at,e.id LIMIT 100`,
      [],
    );
    return newsBlackouts(
      rows.rows.map((e) => ({
        id: e.id,
        title: e.title,
        currency: e.currency,
        impact: e.impact,
        scheduledAt: e.scheduled_at.toISOString(),
        status: e.status,
      })),
    );
  }
  async history(weekStart: string, offset = 0) {
    await this.database.query("SELECT public.assert_manual_news_authority()", []);
    return (
      await this.database.query(
        "SELECT * FROM manual_news_audit WHERE week_start=$1 ORDER BY version DESC,created_at DESC,id LIMIT 100 OFFSET $2",
        [weekStart, offset],
      )
    ).rows;
  }
  async save(raw: NewsDraft, actor: string, inTransaction?: ManualNewsInTransaction) {
    const input = newsDraftSchema.parse(raw);
    return withTransaction(this.database.pool, async (tx) => {
      await tx.query("SELECT public.assert_manual_news_authority()", []);
      // Serialize absent-week creation as well as existing-week writes.
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('manual-news-week'),hashtext($1))", [
        input.weekStart,
      ]);
      const old = (
        await tx.query<Week>("SELECT * FROM manual_news_weeks WHERE week_start=$1 FOR UPDATE", [
          input.weekStart,
        ])
      ).rows[0];
      if ((old?.version ?? null) !== input.version) throw new Error("NEWS_VERSION_CONFLICT");
      const events = [...input.events];
      // Withdrawing a published identity creates an explicit audited cancellation.
      if (old?.published_version) {
        const p = (
          await tx.query<{ events: NewsEvent[] }>(
            "SELECT events FROM manual_news_publications WHERE week_start=$1 AND version=$2",
            [input.weekStart, old.published_version],
          )
        ).rows[0];
        if (!p) throw new Error("NEWS_CALENDAR_UNAVAILABLE");
        for (const e of p.events)
          if (!events.some((x) => x.id === e.id)) events.push({ ...e, status: "CANCELLED" });
      }
      if (events.length > 250) throw new Error("NEWS_EVENT_LIMIT");
      const version = (BigInt(old?.version ?? "0") + 1n).toString();
      const w = (
        await tx.query<Week>(
          `INSERT INTO manual_news_weeks(week_start,version,events,updated_by,updated_at) VALUES($1,$2,$3::jsonb,$4,public.prop_venturas_risk_now())
        ON CONFLICT(week_start) DO UPDATE SET version=$2,events=$3::jsonb,updated_by=$4,updated_at=public.prop_venturas_risk_now() RETURNING *`,
          [input.weekStart, version, JSON.stringify(events), actor],
        )
      ).rows[0]!;
      await tx.query(
        `INSERT INTO manual_news_audit(id,week_start,version,action,actor_id,reason,evidence,created_at) VALUES($1,$2,$3,'DRAFT_SAVED',$4,$5,$6::jsonb,public.prop_venturas_risk_now())`,
        [
          randomUUID(),
          input.weekStart,
          version,
          actor,
          input.reason,
          JSON.stringify({ before: old?.events ?? null, after: events }),
        ],
      );
      await inTransaction?.(tx, {
        action: "DRAFT_SAVED",
        weekStart: input.weekStart,
        version,
        reason: input.reason,
      });
      return review(w);
    });
  }
  async publish(
    weekStart: string,
    raw: NewsPublish,
    actor: string,
    inTransaction?: ManualNewsInTransaction,
  ) {
    const input = newsPublishSchema.parse(raw);
    return withTransaction(this.database.pool, async (tx) => {
      const w = (
        await tx.query<Week>("SELECT * FROM manual_news_weeks WHERE week_start=$1 FOR UPDATE", [
          weekStart,
        ])
      ).rows[0];
      if (!w) throw new Error("NEWS_WEEK_NOT_FOUND");
      const r = review(w);
      if (
        w.version !== input.version ||
        r.contentHash !== input.contentHash ||
        w.published_version === w.version
      )
        throw new Error("NEWS_VERSION_CONFLICT");
      await tx.query("SELECT pg_advisory_xact_lock(hashtext('funded-news-calendar'))", []);
      await tx.query("SELECT public.assert_manual_news_authority()", []);
      const at = (await tx.query<{ at: Date }>("SELECT public.prop_venturas_risk_now() AS at", []))
        .rows[0]!.at;
      const existing = (
        await tx.query<{
          id: string;
          provider: string;
          provider_event_id: string;
          source_payload_hash: string;
          revision_id: string | null;
        }>(
          `SELECT e.id,e.provider,e.provider_event_id,e.source_payload_hash,r.id AS revision_id FROM economic_events e LEFT JOIN economic_event_revisions r ON r.event_id=e.id AND r.superseded_at IS NULL WHERE e.id=ANY($1::uuid[])`,
          [w.events.map((e) => e.id)],
        )
      ).rows;
      const changes = w.events.flatMap((e) => {
        const old = existing.find((x) => x.id === e.id),
          key = `${weekStart}/${e.id}`;
        if (old && (old.provider !== "MANUAL_ADMIN" || old.provider_event_id !== key))
          throw new Error("NEWS_EVENT_ID_CONFLICT");
        const hash = createHash("sha256").update(JSON.stringify(e)).digest("hex");
        return old?.source_payload_hash === hash
          ? []
          : [{ event: e, hash, previous: old?.revision_id }];
      });
      const ended = changes.flatMap((c) => (c.previous ? [c.previous] : []));
      const runId = randomUUID(),
        publicationId = randomUUID();
      await tx.query(
        `INSERT INTO calendar_sync_runs(id,provider,started_at,finished_at,verified,coverage_from,coverage_until,evidence) VALUES($1,'MANUAL_ADMIN',$2,$2,true,$3,$3::timestamptz+interval '7 days',$4::jsonb||jsonb_build_object('boundary',jsonb_build_object(
          'revisionIds',to_jsonb($5::uuid[]),
          'positionIds',COALESCE((SELECT jsonb_agg(p.id::text) FROM positions p JOIN trading_accounts a ON a.id=p.trading_account_id WHERE a.purpose='FUNDED' AND p.status IN ('OPEN','CLOSING')),'[]'::jsonb),
          'orderIds',COALESCE((SELECT jsonb_agg(o.id::text) FROM orders o JOIN trading_accounts a ON a.id=o.trading_account_id WHERE a.purpose='FUNDED' AND o.status IN ('PENDING','ACCEPTED','TRIGGERED')),'[]'::jsonb))))`,
        [
          runId,
          at,
          weekStart,
          JSON.stringify({ publicationId, contentHash: r.contentHash, actor }),
          ended,
        ],
      );
      await tx.query(
        `INSERT INTO manual_news_publications(id,week_start,version,events,content_hash,publication_run_id,actor_id,reason,published_at) VALUES($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9)`,
        [
          publicationId,
          weekStart,
          w.version,
          JSON.stringify(w.events),
          r.contentHash,
          runId,
          actor,
          input.reason,
          at,
        ],
      );
      for (const { event: e, hash } of changes) {
        const key = `${weekStart}/${e.id}`;
        await tx.query(
          `INSERT INTO economic_events(id,provider,provider_event_id,title,currency,impact,scheduled_at,status,source_payload_hash,created_at,updated_at) VALUES($1,'MANUAL_ADMIN',$2,$3,$4,$5,$6,$7,$8,$9,$9)
        ON CONFLICT(id) DO UPDATE SET title=$3,currency=$4,impact=$5,scheduled_at=$6,status=$7,source_payload_hash=$8,updated_at=$9`,
          [e.id, key, e.title, e.currency, e.impact, e.scheduledAt, e.status, hash, at],
        );
        await tx.query(
          "UPDATE economic_event_revisions SET superseded_at=$2 WHERE event_id=$1 AND superseded_at IS NULL",
          [e.id, at],
        );
        await tx.query(
          `INSERT INTO economic_event_revisions(id,event_id,source_payload_hash,scheduled_at,window_start,window_end,discovered_at,publication_run_id,status,evidence)
        VALUES($1,$2,$3,$4,$4::timestamptz-interval '3 minutes',$4::timestamptz+interval '3 minutes',$5,$6,$7,$8::jsonb)`,
          [
            randomUUID(),
            e.id,
            hash,
            e.scheduledAt,
            at,
            runId,
            e.status,
            JSON.stringify({
              ...e,
              publicationId,
              weekStart,
              version: w.version,
              elapsedAtDiscovery: Date.parse(e.scheduledAt) + 180000 <= at.getTime(),
            }),
          ],
        );
      }
      await tx.query("UPDATE manual_news_weeks SET published_version=version WHERE week_start=$1", [
        weekStart,
      ]);
      await tx.query(
        `INSERT INTO manual_news_audit(id,week_start,version,action,actor_id,reason,evidence,created_at) VALUES($1,$2,$3,'PUBLISHED',$4,$5,$6::jsonb,$7)`,
        [
          randomUUID(),
          weekStart,
          w.version,
          actor,
          input.reason,
          JSON.stringify({ publicationId, contentHash: r.contentHash, events: r.events }),
          at,
        ],
      );
      await inTransaction?.(tx, {
        action: "PUBLISHED",
        weekStart,
        version: w.version,
        reason: input.reason,
      });
      return { ...r, publishedVersion: w.version };
    });
  }
}
