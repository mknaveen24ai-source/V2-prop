import {
  withTransaction,
  fundedNewsEntryCode,
  TradingEntitlementError,
  type DatabaseClient,
  type QueryResultRow,
} from "@propfirm/database";
import { symbolSpecification } from "@propfirm/shared/trading";
import type { NewsActionType, NewsInstrument } from "../domain/index.js";
import { DrizzleChallengeNewsViolationPersistence } from "./drizzle-news-violation-persistence.js";

interface RelevantEventRow extends QueryResultRow {
  readonly id: string;
}

export class NewsWindowRestrictedError extends Error {
  readonly code = "NEWS_RESTRICTED";
  constructor(
    readonly accountId: string,
    readonly disposition: "WARNING" | "BREACH",
    readonly violationNumber: number,
  ) {
    super("Trading on this symbol is restricted during a high-impact news window");
    this.name = "NewsWindowRestrictedError";
  }
}

export class DrizzleNewsWindowGuard {
  readonly #violations: DrizzleChallengeNewsViolationPersistence;

  constructor(private readonly database: DatabaseClient) {
    this.#violations = new DrizzleChallengeNewsViolationPersistence(database);
  }

  async observe(input: {
    readonly accountId: string;
    readonly symbol: string;
    readonly actionType: NewsActionType;
    readonly logicalActionId: string;
    readonly occurredAt: Date;
  }): Promise<Readonly<{
    disposition: "WARNING" | "BREACH";
    violationNumber: number;
    eventKey: string;
  }> | null> {
    const purpose = (
      await this.database.query<{ purpose: string }>(
        "SELECT purpose FROM trading_accounts WHERE id=$1",
        [input.accountId],
      )
    ).rows[0]?.purpose;
    // Evaluation news freedom is an operational override, without rewriting
    // purchased snapshots or historical disciplinary evidence.
    if (purpose !== "COMPETITION") return null;
    const specification = symbolSpecification(input.symbol);
    const instrument: NewsInstrument =
      specification.assetClass === "FOREX"
        ? {
            kind: "FOREX",
            symbol: input.symbol,
            baseCurrency: input.symbol.slice(0, 3),
            quoteCurrency: input.symbol.slice(3, 6),
          }
        : { kind: "MAPPED", symbol: input.symbol };
    const events = await this.database.query<RelevantEventRow>(
      `SELECT event.id FROM economic_events event
        WHERE event.provider='MANUAL_ADMIN' AND event.impact='HIGH'
          AND event.status <> 'CANCELLED'
          AND EXISTS(SELECT 1 FROM economic_event_revisions r JOIN manual_news_publications p ON p.publication_run_id=r.publication_run_id WHERE r.event_id=event.id AND r.superseded_at IS NULL AND r.status='SCHEDULED')
          AND event.scheduled_at BETWEEN $1::timestamptz - interval '3 minutes'
                                     AND $1::timestamptz + interval '3 minutes'
          AND (
            ($2::boolean AND event.currency IN ($3,$4))
            OR (NOT $2::boolean AND EXISTS (
              SELECT 1 FROM news_symbol_mappings mapping
               WHERE mapping.provider='FOREX_FACTORY' AND mapping.currency=event.currency
                 AND mapping.symbol=$5 AND mapping.active=true
            ))
          )
        ORDER BY event.scheduled_at,event.id LIMIT 1`,
      [
        input.occurredAt,
        instrument.kind === "FOREX",
        instrument.kind === "FOREX" ? instrument.baseCurrency : "",
        instrument.kind === "FOREX" ? instrument.quoteCurrency : "",
        input.symbol,
      ],
    );
    const event = events.rows[0];
    if (event === undefined) return null;
    const recorded = await this.#violations.record({
      tradingAccountId: input.accountId,
      economicEventId: event.id,
      actionType: input.actionType,
      logicalActionId: input.logicalActionId,
      occurredAt: input.occurredAt,
      instrument,
    });
    if (recorded.type !== "RECORDED") {
      throw new Error("News restriction changed during authoritative evaluation");
    }
    return Object.freeze({
      disposition: recorded.disposition,
      violationNumber: recorded.violationNumber,
      eventKey: recorded.eventKey,
    });
  }

  async enforce(input: {
    readonly accountId: string;
    readonly symbol: string;
    readonly actionType: NewsActionType;
    readonly logicalActionId: string;
    readonly occurredAt: Date;
  }): Promise<void> {
    const purpose = (
      await this.database.query<{ purpose: string }>(
        "SELECT purpose FROM trading_accounts WHERE id=$1",
        [input.accountId],
      )
    ).rows[0]?.purpose;
    if (purpose === "CHALLENGE") return;
    if (purpose === "FUNDED") {
      if (["MANUAL_CLOSE", "CANCEL_PENDING", "AUTOMATIC_SL_TP"].includes(input.actionType)) return;
      const code = await withTransaction(this.database.pool, (tx) =>
        fundedNewsEntryCode(tx, input.accountId),
      );
      if (code) throw new TradingEntitlementError(code);
      return;
    }
    const recorded = await this.observe(input);
    if (recorded === null) return;
    throw new NewsWindowRestrictedError(
      input.accountId,
      recorded.disposition,
      recorded.violationNumber,
    );
  }
}
