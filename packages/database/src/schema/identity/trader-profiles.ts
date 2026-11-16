import { boolean, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./users.js";

export const traderProfiles = pgTable("trader_profiles", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id),
  firstName: text("first_name").notNull(),
  lastName: text("last_name").notNull(),
  // DB-02 (0069): KYC-keyring ciphertext (`v1:<kid>:...`) and keyed search hashes of the names.
  firstNameEncrypted: text("first_name_encrypted"),
  lastNameEncrypted: text("last_name_encrypted"),
  firstNameSearchHmac: text("first_name_search_hmac"),
  lastNameSearchHmac: text("last_name_search_hmac"),
  countryCode: text("country_code").notNull(),
  phoneEncrypted: text("phone_encrypted"),
  marketingConsent: boolean("marketing_consent").default(false).notNull(),
  termsAcceptedAt: timestamp("terms_accepted_at", { withTimezone: true }).notNull(),
  privacyAcceptedAt: timestamp("privacy_accepted_at", { withTimezone: true }).notNull(),
  riskDisclosureAcceptedAt: timestamp("risk_disclosure_accepted_at", {
    withTimezone: true,
  }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
});

export type TraderProfile = typeof traderProfiles.$inferSelect;
export type NewTraderProfile = typeof traderProfiles.$inferInsert;
