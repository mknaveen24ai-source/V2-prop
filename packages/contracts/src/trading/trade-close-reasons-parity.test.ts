import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TRADER_TRADE_CLOSE_REASONS } from "./index.js";

const MIGRATION = fileURLToPath(
  new URL("../../../database/src/migrations/0062_lifecycle_close_reasons.sql", import.meta.url),
);

function checkReasons(): string[] {
  const sql = readFileSync(MIGRATION, "utf8");
  const add = /ADD CONSTRAINT "trade_executions_close_reason_check" CHECK \(([^;]*)\);/.exec(sql);
  expect(add, "0062 must re-add trade_executions_close_reason_check").not.toBeNull();
  const list = /IN \(([^)]*)\)/.exec(add![1] as string);
  expect(list, "the CHECK must list its reasons").not.toBeNull();
  return [...(list![1] as string).matchAll(/'([A-Z_]+)'/g)].map((match) => match[1] as string);
}

describe("trade close reasons", () => {
  it("equal the 0062 trade_executions CHECK set exactly", () => {
    const fromSql = checkReasons();
    expect(fromSql).toHaveLength(10);
    expect(new Set(TRADER_TRADE_CLOSE_REASONS)).toEqual(new Set(fromSql));
    expect(TRADER_TRADE_CLOSE_REASONS).toHaveLength(fromSql.length);
  });
});
