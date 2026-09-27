import { randomUUID } from "node:crypto";
import type { DatabaseClient } from "@propfirm/database";
import type { NormalizedEconomicEvent, ProviderEconomicEvent } from "./domain.js";
import type { EconomicCalendarPersistence, EconomicCalendarProvider } from "./ports.js";

export class PostgresEconomicCalendarPersistence implements EconomicCalendarPersistence {
  constructor(private readonly database: DatabaseClient) {}
  async upsert(events: readonly NormalizedEconomicEvent[], observedAt: Date): Promise<number> {
    if (events.length === 0) return 0;
    const result = await this.database.query(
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
  async fetchWindow(from: Date, to: Date): Promise<readonly ProviderEconomicEvent[]> {
    const url = new URL(this.endpoint);
    url.searchParams.set("from", from.toISOString());
    url.searchParams.set("to", to.toISOString());
    const response = await this.request(url, { headers: { accept: "application/json" } });
    if (!response.ok) throw new Error(`Economic calendar provider returned ${response.status}`);
    const payload: unknown = await response.json();
    if (!Array.isArray(payload)) throw new TypeError("Economic calendar payload must be an array");
    return payload as ProviderEconomicEvent[];
  }
}

export class FakeEconomicCalendarProvider implements EconomicCalendarProvider {
  readonly name = "FOREX_FACTORY" as const;
  constructor(private readonly events: readonly ProviderEconomicEvent[]) {}
  fetchWindow(): Promise<readonly ProviderEconomicEvent[]> {
    return Promise.resolve(this.events);
  }
}
