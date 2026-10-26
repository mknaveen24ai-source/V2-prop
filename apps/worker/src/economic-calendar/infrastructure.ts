import { randomUUID } from "node:crypto";
import { withTransaction, type DatabaseClient, type DatabaseTransaction } from "@propfirm/database";
import type { NormalizedEconomicEvent, ProviderEconomicEvent } from "./domain.js";
import type {
  EconomicCalendarPersistence,
  EconomicCalendarProvider,
  VerifiedCalendarWindow,
} from "./ports.js";

export class PostgresEconomicCalendarPersistence implements EconomicCalendarPersistence {
  constructor(
    private readonly database: DatabaseClient,
    private readonly transaction?: DatabaseTransaction,
  ) {}

  async withOwnership<Result>(
    operation: (persistence: EconomicCalendarPersistence) => Promise<Result>,
  ): Promise<Result | null> {
    const outcome = await withTransaction(this.database.pool, async (transaction) => {
      if (
        (
          await transaction.query<{ retired: boolean }>(
            "SELECT to_regclass('public.manual_news_control') IS NOT NULL AS retired",
            [],
          )
        ).rows[0]?.retired
      )
        throw new Error("NEWS_EXTERNAL_PROVIDER_RETIRED");
      const gate = await transaction.query<{ acquired: boolean }>(
        "SELECT pg_try_advisory_xact_lock(hashtext(current_database()),hashtext('economic-calendar-ingestion')) AS acquired",
        [],
      );
      if (!gate.rows[0]?.acquired) return { value: null };
      const started = (
        await transaction.query<{ at: Date }>("SELECT public.prop_venturas_risk_now() AS at", [])
      ).rows[0]!.at;
      await transaction.query("SAVEPOINT calendar_processing", []);
      try {
        return {
          value: await operation(
            new PostgresEconomicCalendarPersistence(this.database, transaction),
          ),
        };
      } catch (error: unknown) {
        await transaction.query("ROLLBACK TO SAVEPOINT calendar_processing", []);
        await transaction.query(
          "SELECT pg_advisory_xact_lock(hashtext('funded-news-calendar'))",
          [],
        );
        const id = randomUUID();
        await transaction.query(
          `INSERT INTO calendar_sync_runs(id,provider,started_at,finished_at,verified,evidence)
          VALUES($1,'FOREX_FACTORY',$2,public.prop_venturas_risk_now(),false,'{"code":"CALENDAR_SYNC_UNVERIFIED"}')`,
          [id, started],
        );
        await transaction.query(
          `INSERT INTO calendar_authority(provider,verified,last_run_id,last_error) VALUES('FOREX_FACTORY',false,$1,'CALENDAR_SYNC_UNVERIFIED')
          ON CONFLICT(provider) DO UPDATE SET verified=false,last_run_id=$1,last_error='CALENDAR_SYNC_UNVERIFIED'`,
          [id],
        );
        console.error(JSON.stringify({ event: "CALENDAR_AUTHORITY_UNVERIFIED", runId: id }));
        return { error };
      }
    });
    if ("error" in outcome) throw outcome.error;
    return outcome.value;
  }

  async verify(
    events: readonly NormalizedEconomicEvent[],
    window: VerifiedCalendarWindow,
  ): Promise<number> {
    if (!this.transaction) throw new Error("CALENDAR_OWNERSHIP_REQUIRED");
    const tx = this.transaction;
    await tx.query("SELECT pg_advisory_xact_lock(hashtext('funded-news-calendar'))", []);
    const at = (await tx.query<{ at: Date }>("SELECT public.prop_venturas_risk_now() AS at", []))
      .rows[0]!.at;
    const from = new Date(window.coverageFrom),
      until = new Date(window.coverageUntil);
    if (from.getTime() > at.getTime() - 180000 || until.getTime() <= at.getTime() + 180000)
      throw new Error("CALENDAR_COVERAGE_UNVERIFIED");
    const id = randomUUID();
    const previous = await tx.query<{
      id: string;
      source_payload_hash: string;
      scheduled_at: Date;
      status: string;
    }>(
      "SELECT id,source_payload_hash,scheduled_at,status FROM economic_events WHERE provider='FOREX_FACTORY' AND scheduled_at>=$1 AND scheduled_at<$2",
      [from, until],
    );
    const changed = await this.upsert(events, at);
    // A complete window explicitly withdraws missing/downgraded events. Never
    // infer cancellation from a failed or incomplete response.
    await tx.query(
      `UPDATE economic_events SET status='CANCELLED',source_payload_hash=md5(source_payload_hash||':withdrawn:'||$4),updated_at=$3
      WHERE provider='FOREX_FACTORY' AND scheduled_at>=$1 AND scheduled_at<$2 AND status<>'CANCELLED' AND NOT(provider_event_id=ANY($5::text[]))`,
      [from, until, at, id, events.map((e) => e.providerEventId)],
    );
    await tx.query(
      `INSERT INTO calendar_sync_runs(id,provider,started_at,finished_at,verified,coverage_from,coverage_until,evidence)
      VALUES($1,'FOREX_FACTORY',$2,$2,true,$3,$4,$5::jsonb)`,
      [
        id,
        at,
        from,
        until,
        JSON.stringify({
          complete: true,
          accepted: events.length,
          previous: previous.rows,
          hashes: events.map((e) => e.sourcePayloadHash),
        }),
      ],
    );
    // Close the previous verified effective interval atomically with publication.
    // Historical intervals retain their actual verification time. A return to an
    // old payload opens a new interval; repeated current payloads open none.
    await tx.query(
      `UPDATE economic_event_revisions r SET superseded_at=$1
       FROM economic_events e WHERE r.event_id=e.id AND e.provider='FOREX_FACTORY'
       AND r.superseded_at IS NULL AND (r.source_payload_hash<>e.source_payload_hash OR r.publication_run_id IS NULL)`,
      [at],
    );
    await tx.query(
      `INSERT INTO economic_event_revisions(id,event_id,source_payload_hash,scheduled_at,window_start,window_end,discovered_at,status,publication_run_id,evidence)
      SELECT gen_random_uuid(),e.id,e.source_payload_hash,e.scheduled_at,e.scheduled_at-interval '3 minutes',e.scheduled_at+interval '3 minutes',$3,e.status,$4::uuid,
        jsonb_build_object('runId',$4::uuid::text,'provider',e.provider,'providerEventId',e.provider_event_id,'title',e.title,'currency',e.currency,
          'discoveryLatencyMilliseconds',GREATEST(0,extract(epoch FROM ($3::timestamptz-(e.scheduled_at-interval '3 minutes')))*1000),
          'elapsedAtDiscovery',$3::timestamptz>=e.scheduled_at+interval '3 minutes')
      FROM economic_events e WHERE e.provider='FOREX_FACTORY' AND e.impact='HIGH' AND e.scheduled_at>=$1 AND e.scheduled_at<$2
      AND NOT EXISTS(SELECT 1 FROM economic_event_revisions r WHERE r.event_id=e.id AND r.superseded_at IS NULL)`,
      [from, until, at, id],
    );
    await tx.query(
      `INSERT INTO calendar_authority(provider,verified,last_verified_at,coverage_from,coverage_until,last_run_id,last_error)
      VALUES('FOREX_FACTORY',true,$1,$2,$3,$4,NULL) ON CONFLICT(provider) DO UPDATE SET verified=true,last_verified_at=$1,coverage_from=$2,coverage_until=$3,last_run_id=$4,last_error=NULL`,
      [at, from, until, id],
    );
    return changed;
  }

  async upsert(events: readonly NormalizedEconomicEvent[], observedAt: Date): Promise<number> {
    if (events.length === 0) return 0;
    const result = await (this.transaction ?? this.database).query(
      `INSERT INTO economic_events
           (id,provider,provider_event_id,title,currency,impact,scheduled_at,status,
            source_payload_hash,created_at,updated_at)
         SELECT incoming.id,incoming.provider,incoming.provider_event_id,incoming.title,
                incoming.currency,incoming.impact,incoming.scheduled_at,incoming.status,
                incoming.source_payload_hash,$10,$10
           FROM UNNEST(
             $1::uuid[],$2::text[],$3::text[],$4::text[],$5::text[],$6::text[],
             $7::timestamptz[],$8::text[],$9::text[]
           ) AS incoming(
             id,provider,provider_event_id,title,currency,impact,scheduled_at,status,
             source_payload_hash
           )
         ON CONFLICT (provider,provider_event_id) DO UPDATE
             SET title=EXCLUDED.title,currency=EXCLUDED.currency,impact=EXCLUDED.impact,
                 scheduled_at=EXCLUDED.scheduled_at,status=EXCLUDED.status,
                 source_payload_hash=EXCLUDED.source_payload_hash,updated_at=EXCLUDED.updated_at
           WHERE economic_events.source_payload_hash<>EXCLUDED.source_payload_hash`,
      [
        events.map(() => randomUUID()),
        events.map((event) => event.provider),
        events.map((event) => event.providerEventId),
        events.map((event) => event.title),
        events.map((event) => event.currency),
        events.map((event) => event.impact),
        events.map((event) => event.scheduledAt),
        events.map((event) => event.status),
        events.map((event) => event.sourcePayloadHash),
        observedAt,
      ],
    );
    return result.rowCount ?? 0;
  }
}

/** Configuration-dependent structured JSON adapter; no feed URL is embedded in code. */
export class ConfiguredForexFactoryJsonProvider implements EconomicCalendarProvider {
  readonly name = "FOREX_FACTORY" as const;
  constructor(
    private readonly endpoint: string,
    private readonly request: typeof fetch = fetch,
  ) {
    new URL(endpoint);
  }
  async fetchWindow(from: Date, to: Date): Promise<VerifiedCalendarWindow> {
    const url = new URL(this.endpoint);
    url.searchParams.set("from", from.toISOString());
    url.searchParams.set("to", to.toISOString());
    const response = await this.request(url, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`Economic calendar provider returned ${response.status}`);
    const payload: unknown = await response.json();
    if (!payload || typeof payload !== "object" || Array.isArray(payload))
      throw new TypeError("Calendar requires an explicit complete coverage envelope");
    return payload as VerifiedCalendarWindow;
  }
}

export class FakeEconomicCalendarProvider implements EconomicCalendarProvider {
  readonly name = "FOREX_FACTORY" as const;
  constructor(private readonly events: readonly ProviderEconomicEvent[]) {}
  fetchWindow(from: Date, to: Date): Promise<VerifiedCalendarWindow> {
    return Promise.resolve({
      provider: "FOREX_FACTORY",
      complete: true,
      coverageFrom: from.toISOString(),
      coverageUntil: to.toISOString(),
      events: this.events,
    });
  }
}
