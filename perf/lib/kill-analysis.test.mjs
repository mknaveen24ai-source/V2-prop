// node --test perf/lib/kill-analysis.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  REALTIME_RECONNECT_DELAYS_MS,
  analyzeTimeline,
  classifyAccounts,
  eventsNamed,
  parseEngineLog,
  percentile,
  reconnectDelayMs,
  reconnectWaitBoundAfterReadyMs,
  summarize,
  summarizeRuns,
  worstCase,
} from "./kill-analysis.mjs";

test("reconnect schedule is the web client's 1/2/4/8/16/30 s with +-10 % jitter", () => {
  assert.deepEqual([...REALTIME_RECONNECT_DELAYS_MS], [1000, 2000, 4000, 8000, 16000, 30000]);
  assert.equal(
    reconnectDelayMs(0, () => 0),
    900,
  );
  assert.equal(
    reconnectDelayMs(0, () => 0.5),
    1000,
  );
  assert.equal(
    reconnectDelayMs(0, () => 1),
    1100,
  );
  assert.equal(
    reconnectDelayMs(5, () => 1),
    33_000,
  );
  // The schedule caps at 30 s.
  assert.equal(
    reconnectDelayMs(50, () => 0.5),
    30_000,
  );
});

test("the wait after ready is bounded by the gap that contains the ready instant", () => {
  assert.equal(reconnectWaitBoundAfterReadyMs(2_000), 4_400);
  // From the 31 s mark on the gaps are 30 s: a client waits at most 1.1 x 30 s.
  assert.equal(reconnectWaitBoundAfterReadyMs(90_000), 33_000);
  assert.equal(reconnectWaitBoundAfterReadyMs(10 * 60_000), 33_000);
  for (const ready of [500, 5_000, 20_000, 70_000, 150_000]) {
    assert.ok(reconnectWaitBoundAfterReadyMs(ready) <= 33_000, String(ready));
  }
});

test("percentile and summarize use nearest rank and ignore non-finite values", () => {
  assert.equal(percentile([], 50), null);
  assert.equal(percentile([5, 1, 3, 2, 4], 50), 3);
  assert.equal(percentile([5, 1, 3, 2, 4], 100), 5);
  assert.equal(
    percentile(
      Array.from({ length: 20 }, (_, i) => i + 1),
      95,
    ),
    19,
  );
  assert.deepEqual(summarize([1, Number.NaN, 3]), { n: 2, min: 1, p50: 1, p95: 3, p99: 3, max: 3 });
});

const sample = (t, live, ready, phase, tradingAdmission) => ({
  t,
  live,
  ready,
  phase,
  tradingAdmission,
});

test("timeline: live, ready and admission are measured from the kill and only after an outage", () => {
  const t0 = 10_000;
  const samples = [
    sample(9_900, 200, 200, "READY", "AVAILABLE"), // before the kill
    sample(10_000, 200, 200, "READY", "AVAILABLE"), // the process had not died yet
    sample(10_100, null, null, null, null),
    sample(10_200, null, null, null, null),
    sample(15_000, 200, 503, "HYDRATING", null),
    sample(25_000, 200, 503, "RECONCILING", null),
    sample(40_000, 200, 503, "STARTING_MARKET_DATA", null),
    sample(41_000, 200, 200, "READY", "UNAVAILABLE"),
    sample(41_100, 200, 200, "READY", "UNAVAILABLE"),
    sample(42_000, 200, 200, "READY", "PARTIAL"),
  ];
  const timeline = analyzeTimeline(samples, t0);
  assert.equal(timeline.outageObservedAtMs, 100);
  assert.equal(timeline.liveAtMs, 5_000);
  assert.equal(timeline.readyAtMs, 31_000);
  assert.equal(timeline.admissionAtMs, 32_000);
  assert.deepEqual(
    timeline.phases.map((entry) => entry.phase),
    ["HYDRATING", "RECONCILING", "STARTING_MARKET_DATA", "READY"],
  );
  assert.equal(timeline.phases[0].firstSeenMs, 5_000);
});

test("timeline: a run in which no outage was observed reports no restart times", () => {
  const samples = [
    sample(10_000, 200, 200, "READY", "AVAILABLE"),
    sample(10_100, 200, 200, "READY", "AVAILABLE"),
  ];
  const timeline = analyzeTimeline(samples, 10_000);
  assert.equal(timeline.outageObservedAtMs, null);
  assert.equal(timeline.readyAtMs, null);
});

const base = {
  exposed: ["a", "b", "c", "d"],
  superset: ["a", "b", "c", "d", "e"],
  holds: ["a", "b", "x"],
  epochHolds: ["a", "b"],
  breachCounts: { c: 1, d: 1 },
};

test("classify: every exposed account breached exactly once or held passes", () => {
  const result = classifyAccounts(base);
  assert.equal(result.ok, true);
  assert.deepEqual(result.categories, { BREACHED_ONCE: 2, HELD_ONLY: 2, HELD_AND_BREACHED: 0 });
  assert.equal(result.exposed, 4);
});

test("classify: an exposed account that is neither held nor breached is a missed breach", () => {
  const result = classifyAccounts({ ...base, holds: ["a"], breachCounts: { c: 1, d: 1 } });
  assert.equal(result.ok, false);
  assert.deepEqual(result.missed, ["b"]);
});

test("classify: a breach recorded twice is a duplicate; two closing executions are a duplicate liquidation", () => {
  const dup = classifyAccounts({ ...base, breachCounts: { c: 2, d: 1 } });
  assert.deepEqual(dup.duplicateBreaches, [{ account: "c", breaches: 2 }]);
  assert.equal(dup.ok, false);
  const liquidation = classifyAccounts({ ...base, closingCounts: { "p-1": 1, "p-2": 2 } });
  assert.deepEqual(liquidation.duplicateLiquidations, [{ position: "p-2", executions: 2 }]);
  assert.equal(liquidation.ok, false);
  const orders = classifyAccounts({ ...base, duplicateOpenOrders: ["o-1"] });
  assert.equal(orders.ok, false);
});

test("classify: a hold on an account with no exposure or recent activity is unexplained collateral", () => {
  const result = classifyAccounts({ ...base, epochHolds: ["a", "b", "zzz"] });
  assert.deepEqual(result.unexplainedHolds, ["zzz"]);
  assert.equal(result.ok, false);
});

test("classify: held and breached counts separately and Map inputs work", () => {
  const result = classifyAccounts({
    exposed: ["a"],
    superset: ["a"],
    holds: ["a"],
    epochHolds: ["a"],
    breachCounts: new Map([["a", 1]]),
    closingCounts: new Map([["p", 1]]),
  });
  assert.equal(result.categories.HELD_AND_BREACHED, 1);
  assert.equal(result.ok, true);
});

test("worst case is the maximum over runs, not the mean", () => {
  const runs = [
    { name: "R1", ok: true, metrics: { killToReadyMs: 30_000 } },
    { name: "R2", ok: true, metrics: { killToReadyMs: 90_000 } },
    { name: "R3", ok: true, metrics: {} },
  ];
  assert.equal(worstCase(runs, "killToReadyMs"), 90_000);
  assert.equal(worstCase(runs, "killToLiveMs"), null);
});

test("summary fails when a run failed, ready is missing, or the D-12 budget is exceeded", () => {
  const good = {
    name: "R1",
    ok: true,
    metrics: { killToReadyMs: 60_000, wsReconnectMaxMs: 90_000, wsAfterReadyP95Ms: 20_000 },
  };
  assert.equal(summarizeRuns([good]).ok, true);
  assert.equal(summarizeRuns([{ ...good, ok: false }]).ok, false);
  assert.equal(
    summarizeRuns([{ ...good, metrics: { ...good.metrics, killToReadyMs: 300_001 } }]).ok,
    false,
  );
  assert.equal(
    summarizeRuns([{ ...good, metrics: { ...good.metrics, wsReconnectMaxMs: 301_000 } }]).ok,
    false,
  );
  assert.equal(
    summarizeRuns([{ ...good, metrics: { ...good.metrics, wsAfterReadyP95Ms: 61_000 } }]).ok,
    false,
  );
  assert.equal(summarizeRuns([{ ...good, metrics: {} }]).ok, false);
});

test("Engine log parsing keeps structured events only", () => {
  const text = [
    "plain text line",
    '{"event":"ENGINE_RISK_CONTINUITY_OPENED","predecessorState":"UNCLEAN","heldAccounts":12}',
    '2026-10-26T12:00:00Z {"event":"ENGINE_EXIT_REQUESTED","reason":"OWNERSHIP_LOST"}',
    "{not json",
    '{"noEvent":true}',
  ].join("\n");
  const events = parseEngineLog(text);
  assert.equal(events.length, 2);
  assert.deepEqual(eventsNamed(events, "ENGINE_RISK_CONTINUITY_OPENED")[0].heldAccounts, 12);
  assert.equal(eventsNamed(events, "ENGINE_EXIT_REQUESTED")[0].reason, "OWNERSHIP_LOST");
});
