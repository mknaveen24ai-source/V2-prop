import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as contracts from "@propfirm/contracts/payments";
import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as schema from "./index.js";

const SQL = readFileSync(
  fileURLToPath(new URL("../migrations/0067_nowpayments_incoming_provider.sql", import.meta.url)),
  "utf8",
);
const list = (values: readonly string[]): string => values.map((value) => `'${value}'`).join(", ");
const inboxTableSql = SQL.slice(
  SQL.indexOf('CREATE TABLE "payment_provider_inbox"'),
  SQL.indexOf(");\n", SQL.indexOf('CREATE TABLE "payment_provider_inbox"')),
);

describe("migration 0067, its Drizzle mirrors and the payment contracts agree", () => {
  it("payment_provider_inbox columns, CHECK names and unique names match the migration", () => {
    const config = getTableConfig(schema.paymentProviderInbox);
    expect(config.name).toBe("payment_provider_inbox");
    const sqlColumns = [...inboxTableSql.matchAll(/^\t"([a-z0-9_]+)" /gm)].map(
      (match) => match[1] as string,
    );
    expect(config.columns.map((column) => column.name).sort()).toEqual(sqlColumns.sort());
    const sqlChecks = [...inboxTableSql.matchAll(/CONSTRAINT "([a-z0-9_]+_check)" CHECK/g)].map(
      (match) => match[1] as string,
    );
    expect(config.checks.map((check) => check.name).sort()).toEqual(sqlChecks.sort());
    const sqlUniques = [...inboxTableSql.matchAll(/CONSTRAINT "([a-z0-9_]+_unique)" UNIQUE/g)].map(
      (match) => match[1] as string,
    );
    expect(config.uniqueConstraints.map((unique) => unique.name).sort()).toEqual(sqlUniques.sort());
    for (const index of config.indexes)
      expect(SQL, index.config.name).toContain(`CREATE INDEX "${index.config.name}"`);
  });

  it("the inbox vocabularies equal their CHECK lists and the contract lists", () => {
    expect(SQL).toContain(`"provider" IN (${list(schema.PAYMENT_INBOX_PROVIDERS)})`);
    expect(SQL).toContain(`"state" IN (${list(schema.PAYMENT_INBOX_STATES)})`);
    expect(SQL).toContain(`IN (${list(schema.PAYMENT_INBOX_SIGNATURE_PROFILES)})`);
    expect([...schema.PAYMENT_INBOX_PROVIDERS]).toEqual([...contracts.PAYMENT_INBOX_PROVIDER_IDS]);
    expect([...schema.PAYMENT_INBOX_STATES]).toEqual([...contracts.PAYMENT_INBOX_STATE_IDS]);
    expect([...schema.PAYMENT_INBOX_SIGNATURE_PROFILES]).toEqual([
      ...contracts.NOWPAYMENTS_IPN_SIGNATURE_PROFILE_IDS,
    ]);
    expect([...schema.PAYMENT_STATUSES]).toEqual([...contracts.PAYMENT_STATUS_IDS]);
  });

  it("the widened provider and trigger CHECKs equal the contract lists", () => {
    expect(SQL).toContain(`CHECK ("provider" IN (${list(contracts.PAYMENT_EVIDENCE_PROVIDERS)}))`);
    expect(SQL).toContain(
      `CHECK ("trigger" IN (${list(contracts.PAYMENT_RECONCILIATION_TRIGGERS)}))`,
    );
  });

  it("the new payments and invoice columns exist in the Drizzle mirrors", () => {
    const payments = getTableConfig(schema.payments).columns.map((column) => column.name);
    for (const name of [
      "checkout_deadline_at",
      "provider_expires_at",
      "quote_expires_at",
      "intent_fingerprint",
      "reconciliation_consecutive_failures",
      "reconciliation_success_count",
      "last_reconciliation_success_at",
    ]) {
      expect(payments, name).toContain(name);
      expect(SQL, name).toContain(`ALTER TABLE "payments" ADD COLUMN "${name}"`);
    }
    const invoices = getTableConfig(schema.paymentProviderInvoices).columns.map(
      (column) => column.name,
    );
    for (const name of [
      "provider_invoice_id",
      "network",
      "required_crypto_amount_first_seen",
      "required_crypto_amount_latest",
      "outcome_amount",
      "outcome_currency",
      "actually_paid_fiat",
      "origin_type",
      "provider_created_at",
      "provider_updated_at",
      "provider_expiry_estimate_at",
      "evidence_hash",
    ]) {
      expect(invoices, name).toContain(name);
      expect(SQL, name).toContain(`ADD COLUMN "${name}"`);
    }
  });
});
