import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "../identity/users.js";
import { affiliateCodes } from "./affiliate-codes.js";
import { affiliateProfiles } from "./affiliate-profiles.js";
import { challengeOrders } from "./challenge-orders.js";

export const affiliateAttributions = pgTable(
  "affiliate_attributions",
  {
    id: uuid("id").primaryKey(),
    affiliateId: uuid("affiliate_id")
      .notNull()
      .references(() => affiliateProfiles.id, { onDelete: "no action", onUpdate: "no action" }),
    affiliateCodeId: uuid("affiliate_code_id")
      .notNull()
      .references(() => affiliateCodes.id, { onDelete: "no action", onUpdate: "no action" }),
    challengeOrderId: uuid("challenge_order_id")
      .notNull()
      .unique()
      .references(() => challengeOrders.id, { onDelete: "no action", onUpdate: "no action" }),
    buyerUserId: uuid("buyer_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "no action", onUpdate: "no action" }),
    codeUsed: text("code_used").notNull(),
    attributedAt: timestamp("attributed_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("affiliate_attributions_affiliate_attributed_idx").on(
      table.affiliateId,
      table.attributedAt,
    ),
  ],
);

export type AffiliateAttribution = typeof affiliateAttributions.$inferSelect;
export type NewAffiliateAttribution = typeof affiliateAttributions.$inferInsert;
