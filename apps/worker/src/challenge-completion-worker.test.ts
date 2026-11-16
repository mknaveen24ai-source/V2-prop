import { describe, expect, it, vi } from "vitest";
import type { DatabaseClient } from "@propfirm/database";
import type {
  ChallengeCompletionApiClient,
  CompletionEvaluationResult,
} from "./challenge-completion-api.client.js";
import { ChallengeCompletionWorker } from "./challenge-completion-worker.js";

interface FakeRow {
  id: string;
  attempt_id: string | null;
  attempt_count: number;
}

const fakeState: { rows: FakeRow[]; claimedIds: string[] } = { rows: [], claimedIds: [] };

// The claim query is replaced by an in-memory queue that hands each row out once, like
// FOR UPDATE SKIP LOCKED does. Everything the Worker does after the claim runs unchanged.
vi.mock("@propfirm/database", () => ({
  withTransaction: async (
    _pool: unknown,
    operation: (transaction: {
      query: (text: string) => Promise<{ rows: FakeRow[] }>;
    }) => Promise<unknown>,
  ) => {
    await Promise.resolve();
    return operation({
      query: (text: string) => {
        if (text.includes("SELECT id,attempt_count")) {
          const next = fakeState.rows.shift();
          if (next !== undefined) fakeState.claimedIds.push(next.id);
          return Promise.resolve({ rows: next === undefined ? [] : [next] });
        }
        return Promise.resolve({ rows: [] });
      },
    });
  },
}));

const now = new Date("2026-11-16T10:00:00.000Z");

function queue(count: number): void {
  fakeState.claimedIds = [];
  fakeState.rows = Array.from({ length: count }, (_, index) => ({
    id: `row-${index.toString()}`,
    attempt_id: `attempt-${index.toString()}`,
    attempt_count: 0,
  }));
}

function recorder() {
  const published: string[] = [];
  const retried: string[] = [];
  const database = {
    pool: {},
    query: (text: string, parameters: readonly unknown[]) => {
      (text.includes("published_at=$3") ? published : retried).push(parameters[0] as string);
      return Promise.resolve({ rows: [] });
    },
  } as unknown as DatabaseClient;
  return { database, published, retried };
}

function slowClient(
  milliseconds: number,
  behaviour: (attemptId: string) => CompletionEvaluationResult | Error = () => "REQUESTED",
) {
  const state = { active: 0, peak: 0, calls: [] as string[] };
  const client: ChallengeCompletionApiClient = {
    evaluate: async (attemptId) => {
      state.active += 1;
      state.peak = Math.max(state.peak, state.active);
      state.calls.push(attemptId);
      await new Promise((resolve) => setTimeout(resolve, milliseconds));
      state.active -= 1;
      const outcome = behaviour(attemptId);
      if (outcome instanceof Error) throw outcome;
      return outcome;
    },
  };
  return { client, state };
}

describe("ChallengeCompletionWorker concurrency", () => {
  it("never has more than the bound in flight and handles every trigger once", async () => {
    queue(20);
    const { database, published } = recorder();
    const { client, state } = slowClient(10);
    const handled = await new ChallengeCompletionWorker(database, client, 1_000, 4).runOnce(
      now,
      100,
    );
    expect(handled).toBe(20);
    expect(state.peak).toBe(4);
    expect(new Set(state.calls).size).toBe(20);
    expect(new Set(fakeState.claimedIds).size).toBe(20);
    expect(published).toHaveLength(20);
    expect(new Set(published).size).toBe(20);
  });

  it("uses a bound of 4 by default", async () => {
    queue(30);
    const { database } = recorder();
    const { client, state } = slowClient(10);
    await new ChallengeCompletionWorker(database, client).runOnce(now, 100);
    expect(state.peak).toBe(4);
  });

  it("claims at most `limit` triggers per run", async () => {
    queue(40);
    const { database, published } = recorder();
    const { client } = slowClient(5);
    const handled = await new ChallengeCompletionWorker(database, client, 1_000, 4).runOnce(
      now,
      10,
    );
    expect(handled).toBe(10);
    expect(fakeState.claimedIds).toHaveLength(10);
    expect(published).toHaveLength(10);
    expect(fakeState.rows).toHaveLength(30);
  });

  it("records a failing or throwing evaluation as a retry and still handles the others", async () => {
    queue(8);
    const { database, published, retried } = recorder();
    const { client } = slowClient(5, (attemptId) => {
      if (attemptId === "attempt-2") return new Error("API_500");
      if (attemptId === "attempt-5") return "UNRESOLVED_DEADLINE_TIE";
      return "QUALIFIED";
    });
    const handled = await new ChallengeCompletionWorker(database, client, 1_000, 4).runOnce(
      now,
      100,
    );
    expect(handled).toBe(8);
    expect(published).toHaveLength(6);
    expect([...retried].sort()).toEqual(["row-2", "row-5"]);
  });

  it("an invalid payload is retried without calling the API", async () => {
    queue(0);
    fakeState.rows = [{ id: "row-bad", attempt_id: null, attempt_count: 3 }];
    const { database, published, retried } = recorder();
    const { client, state } = slowClient(1);
    await new ChallengeCompletionWorker(database, client, 1_000, 4).runOnce(now);
    expect(state.calls).toHaveLength(0);
    expect(published).toHaveLength(0);
    expect(retried).toEqual(["row-bad"]);
  });

  it("stop() lets in-flight triggers finish and claims no more", async () => {
    queue(50);
    const { database, published } = recorder();
    const { client, state } = slowClient(150);
    const worker = new ChallengeCompletionWorker(database, client, 1_000, 4);
    const run = worker.runOnce(now, 100);
    await vi.waitFor(
      () => {
        expect(state.active).toBe(4);
      },
      { interval: 5 },
    );
    await worker.stop();
    const handled = await run;
    expect(state.active).toBe(0);
    expect(handled).toBe(4);
    expect(published).toHaveLength(4);
    expect(fakeState.claimedIds).toHaveLength(4);
    expect(fakeState.rows).toHaveLength(46);
  });

  it("an empty outbox ends the run at once", async () => {
    queue(0);
    const { database } = recorder();
    const { client, state } = slowClient(5);
    const handled = await new ChallengeCompletionWorker(database, client, 1_000, 4).runOnce(now);
    expect(handled).toBe(0);
    expect(state.calls).toHaveLength(0);
  });

  it("with a bound of 1 it works one trigger at a time, in claim order", async () => {
    queue(6);
    const { database } = recorder();
    const { client, state } = slowClient(5);
    await new ChallengeCompletionWorker(database, client, 1_000, 1).runOnce(now, 100);
    expect(state.peak).toBe(1);
    expect(state.calls).toEqual(Array.from({ length: 6 }, (_, i) => `attempt-${i.toString()}`));
  });

  it("a database failure in one lane ends the run without leaving work behind it", async () => {
    queue(10);
    const { database } = recorder();
    (database as unknown as { query: () => Promise<never> }).query = () =>
      Promise.reject(new Error("DB_DOWN"));
    const { client, state } = slowClient(5);
    await expect(
      new ChallengeCompletionWorker(database, client, 1_000, 4).runOnce(now, 100),
    ).rejects.toThrow("DB_DOWN");
    expect(state.active).toBe(0);
    expect(fakeState.claimedIds.length).toBeLessThan(10);
  });

  it("drains 20 slow triggers far faster than one at a time", async () => {
    queue(20);
    const { database } = recorder();
    const { client } = slowClient(50);
    const started = performance.now();
    await new ChallengeCompletionWorker(database, client, 1_000, 4).runOnce(now, 100);
    // One at a time takes at least 20 x 50 = 1,000 ms; four at once takes about 250 ms.
    expect(performance.now() - started).toBeLessThan(900);
  });
});
