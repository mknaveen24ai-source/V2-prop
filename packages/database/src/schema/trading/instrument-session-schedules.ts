import { sql } from "drizzle-orm";
import { pgTable, uuid, text, timestamp, jsonb, index, check } from "drizzle-orm/pg-core";
import type { InstrumentSessionSchedule } from "../../operations/market-session-authority.js";

export const instrumentSessionSchedules = pgTable(
  "instrument_session_schedules",
  {
    id: uuid("id").primaryKey(),
    symbol: text("symbol").notNull(),
    document: jsonb("document").$type<InstrumentSessionSchedule>().notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("instrument_session_schedule_lookup").on(t.symbol, t.verifiedAt),
    check(
      "instrument_session_symbol_check",
      sql`${t.symbol} IN ('EURUSD','GBPUSD','USDJPY','USDCHF','AUDUSD','USDCAD','NZDUSD','EURGBP','EURJPY','GBPJPY','EURCHF','EURCAD','EURAUD','GBPAUD','GBPCAD','GBPCHF','AUDJPY','AUDCAD','CADJPY','CHFJPY','XAUUSD','XAGUSD','US30','US500','NAS100','GER40','UK100','JP225','FRA40','AUS200')`,
    ),
  ],
);
