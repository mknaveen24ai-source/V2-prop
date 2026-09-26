import { sql } from "drizzle-orm";
import { check, numeric, pgTable, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { positions } from "../trading/positions.js";
import { challengeTradingIdeas } from "./challenge-trading-ideas.js";

export const challengeIdeaPositionEvidence = pgTable(
  "challenge_idea_position_evidence",
  {
    id: uuid("id").primaryKey(),
    tradingIdeaId: uuid("trading_idea_id")
      .notNull()
      .references(() => challengeTradingIdeas.id, { onDelete: "no action", onUpdate: "no action" }),
    positionId: uuid("position_id")
      .notNull()
      .references(() => positions.id, { onDelete: "no action", onUpdate: "no action" }),
    entryPrice: numeric("entry_price", { precision: 24, scale: 8, mode: "string" }).notNull(),
    stopLoss: numeric("stop_loss", { precision: 24, scale: 8, mode: "string" }),
    initialVolume: numeric("initial_volume", { precision: 24, scale: 8, mode: "string" }).notNull(),
    plannedLoss: numeric("planned_loss", { precision: 24, scale: 8, mode: "string" }).notNull(),
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("challenge_idea_position_evidence_position_unique").on(table.positionId),
    check("challenge_idea_position_evidence_entry_check", sql`${table.entryPrice} > 0`),
    check("challenge_idea_position_evidence_volume_check", sql`${table.initialVolume} > 0`),
    check("challenge_idea_position_evidence_loss_check", sql`${table.plannedLoss} >= 0`),
  ],
);

export type ChallengeIdeaPositionEvidence = typeof challengeIdeaPositionEvidence.$inferSelect;
export type NewChallengeIdeaPositionEvidence = typeof challengeIdeaPositionEvidence.$inferInsert;
