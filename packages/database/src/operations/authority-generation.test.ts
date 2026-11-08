import { describe, expect, it } from "vitest";
import {
  assertAuthorityLive,
  assertAuthorityState,
  AuthorityGenerationMismatchError,
  AuthorityStateUnreadableError,
  isAuthorityGenerationError,
  readAuthorityState,
  ROLLING_AUTHORITY_GENERATION,
} from "./authority-generation.js";

type Rows = Record<string, unknown>[];
function queryable(result: Rows | Error) {
  const calls: { text: string; parameters: readonly unknown[] }[] = [];
  return {
    calls,
    query: ((text: string, parameters: readonly unknown[]) => {
      calls.push({ text, parameters });
      return result instanceof Error ? Promise.reject(result) : Promise.resolve({ rows: result });
    }) as never,
  };
}
const row = (over: Record<string, unknown> = {}): Rows => [
  {
    generation: 0,
    phase: "PREPARING",
    manifest_sha256: null,
    watermark: null,
    frozen_at: null,
    switched_at: null,
    version: "0",
    ...over,
  },
];
const LIVE = {
  generation: 1,
  phase: "LIVE",
  manifest_sha256: "ab".repeat(32),
  watermark: { rows: {} },
  frozen_at: "2026-11-02T00:00:00.000000Z",
  switched_at: "2026-11-02T06:00:00.000000Z",
  version: "4",
};

describe("authority generation library", () => {
  it("pins the rolling generation at 1", () => {
    expect(ROLLING_AUTHORITY_GENERATION).toBe(1);
  });

  it("reads the singleton row with exact text instants and a bigint version", async () => {
    const q = queryable(row(LIVE));
    const state = await readAuthorityState(q);
    expect(state).toEqual({
      generation: 1,
      phase: "LIVE",
      manifestSha256: "ab".repeat(32),
      watermark: { rows: {} },
      frozenAtText: "2026-11-02T00:00:00.000000Z",
      switchedAtText: "2026-11-02T06:00:00.000000Z",
      version: 4n,
    });
    expect(q.calls).toHaveLength(1);
    expect(q.calls[0]?.text).toContain("public.lifecycle_authority_state");
    expect(q.calls[0]?.parameters).toEqual([]);
  });

  it("assertAuthorityLive passes only for LIVE at the rolling generation", async () => {
    await expect(assertAuthorityLive(queryable(row(LIVE)))).resolves.toMatchObject({
      phase: "LIVE",
    });
    for (const state of [
      row(),
      row({ phase: "FROZEN", generation: 0 }),
      row({ ...LIVE, generation: 2 }),
    ]) {
      const error = await assertAuthorityLive(queryable(state)).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(AuthorityGenerationMismatchError);
      expect((error as AuthorityGenerationMismatchError).code).toBe(
        "AUTHORITY_GENERATION_MISMATCH",
      );
      expect(isAuthorityGenerationError(error)).toBe(true);
    }
  });

  it("assertAuthorityState requires exactly the expected phase", async () => {
    await expect(assertAuthorityState(queryable(row()), "PREPARING")).resolves.toMatchObject({
      phase: "PREPARING",
    });
    await expect(assertAuthorityState(queryable(row(LIVE)), "LIVE")).resolves.toMatchObject({
      phase: "LIVE",
    });
    await expect(assertAuthorityState(queryable(row()), "FROZEN")).rejects.toMatchObject({
      code: "AUTHORITY_GENERATION_MISMATCH",
      expected: "FROZEN",
      actualPhase: "PREPARING",
      actualGeneration: 0,
    });
    await expect(assertAuthorityState(queryable(row(LIVE)), "PREPARING")).rejects.toMatchObject({
      code: "AUTHORITY_GENERATION_MISMATCH",
    });
  });

  it("fails closed with AUTHORITY_STATE_UNREADABLE on a query error or a malformed row", async () => {
    const cause = new Error("connection reset");
    const failed = await readAuthorityState(queryable(cause)).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(AuthorityStateUnreadableError);
    expect((failed as AuthorityStateUnreadableError).code).toBe("AUTHORITY_STATE_UNREADABLE");
    expect((failed as Error).cause).toBe(cause);
    for (const bad of [
      [],
      row({ phase: "OPEN" }),
      row({ phase: 7 }),
      row({ generation: "0" }),
      row({ generation: 0.5 }),
      row({ version: "-1" }),
      row({ version: 3 }),
      row({ watermark: [] }),
      row({ watermark: "x" }),
      row({ frozen_at: 5 }),
    ]) {
      await expect(readAuthorityState(queryable(bad))).rejects.toMatchObject({
        code: "AUTHORITY_STATE_UNREADABLE",
      });
    }
    await expect(assertAuthorityLive(queryable(cause))).rejects.toMatchObject({
      code: "AUTHORITY_STATE_UNREADABLE",
    });
    expect(isAuthorityGenerationError(new Error("other"))).toBe(false);
  });
});
