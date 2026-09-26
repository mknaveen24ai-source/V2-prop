import { sql } from "drizzle-orm";
import { boolean, check, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

export const newsSymbolMappings = pgTable(
  "news_symbol_mappings",
  {
    id: uuid("id").primaryKey(),
    provider: text("provider").notNull(),
    currency: text("currency").notNull(),
    symbol: text("symbol").notNull(),
    active: boolean("active").default(true).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("news_symbol_mappings_provider_currency_symbol_unique").on(
      table.provider,
      table.currency,
      table.symbol,
    ),
    check("news_symbol_mappings_provider_check", sql`${table.provider} = 'FOREX_FACTORY'`),
    check("news_symbol_mappings_currency_check", sql`length(btrim(${table.currency})) = 3`),
    check("news_symbol_mappings_symbol_check", sql`length(btrim(${table.symbol})) > 0`),
  ],
);

export type NewsSymbolMapping = typeof newsSymbolMappings.$inferSelect;
export type NewNewsSymbolMapping = typeof newsSymbolMappings.$inferInsert;
