import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as schema from "./index.js";

const SQL = readFileSync(
  fileURLToPath(new URL("../migrations/0066_lifecycle_adoption_authority.sql", import.meta.url)),
  "utf8",
);
const tableSql = (name: string): string =>
  SQL.slice(
    SQL.indexOf(`CREATE TABLE "${name}"`),
    SQL.indexOf(");\n", SQL.indexOf(`CREATE TABLE "${name}"`)),
  );
const columns = (name: string): string[] =>
  [...tableSql(name).matchAll(/^\t"([a-z0-9_]+)" /gm)].map((match) => match[1] as string);

describe("migration 0066 and its Drizzle schema agree", () => {
  it.each([
    ["lifecycle_authority_state", schema.lifecycleAuthorityState],
    ["legacy_billing_dispositions", schema.legacyBillingDispositions],
  ] as const)("%s columns and CHECK names match the migration", (name, table) => {
    const config = getTableConfig(table);
    expect(config.name).toBe(name);
    expect(config.columns.map((column) => column.name).sort()).toEqual(columns(name).sort());
    const checks = config.checks.map((check) => check.name).sort();
    const sqlChecks = [...tableSql(name).matchAll(/CONSTRAINT "([a-z0-9_]+_check)" CHECK/g)].map(
      (match) => match[1] as string,
    );
    expect(checks).toEqual(sqlChecks.sort());
  });

  it("the phase and disposition vocabularies equal their CHECK lists", () => {
    const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(", ");
    expect(SQL).toContain(`"phase" IN (${list(schema.LIFECYCLE_AUTHORITY_PHASES)})`);
    expect(SQL).toContain(`"disposition" IN (${list(schema.LEGACY_BILLING_DISPOSITIONS)})`);
  });

  it("both tables are exported from the schema index and the dispositions table is insert-only in SQL", () => {
    expect(schema.lifecycleAuthorityState).toBeDefined();
    expect(schema.legacyBillingDispositions).toBeDefined();
    expect(SQL).toMatch(
      /legacy_billing_dispositions_append_only BEFORE UPDATE OR DELETE[\s\S]*guard_append_only_audit/,
    );
    expect(SQL).toMatch(/legacy_billing_dispositions_no_truncate BEFORE TRUNCATE/);
  });
});
