import { randomUUID } from "node:crypto";
import type { DatabaseClient } from "@propfirm/database";
import type { NormalizedEconomicEvent, ProviderEconomicEvent } from "./domain.js";
import type { EconomicCalendarPersistence, EconomicCalendarProvider } from "./ports.js";

export class PostgresEconomicCalendarPersistence implements EconomicCalendarPersistence {
  constructor(private readonly database: DatabaseClient) {}
  async upsert(events: readonly NormalizedEconomicEvent[], observedAt: Date): Promise<number> {
    let changed = 0;
    for (const event of events) {
      const result = await this.database.query(
        `INSERT INTO economic_events
           (id,provider,provider_event_id,title,currency,impact,scheduled_at,status,
            source_payload_hash,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10)
         ON CONFLICT (provider,provider_event_id) DO UPDATE
             SET title=EXCLUDED.title,currency=EXCLUDED.currency,impact=EXCLUDED.impact,
                 scheduled_at=EXCLUDED.scheduled_at,status=EXCLUDED.status,
                 source_payload_hash=EXCLUDED.source_payload_hash,updated_at=EXCLUDED.updated_at
           WHERE economic_events.source_payload_hash<>EXCLUDED.source_payload_hash`,
        [
          randomUUID(),
          event.provider,
          event.providerEventId,
          event.title,
          event.currency,
          event.impact,
          event.scheduledAt,
          event.status,
          event.sourcePayloadHash,
          observedAt,
        ],
      );
      changed += result.rowCount ?? 0;
    }
    return changed;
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
