// Pure analysis helpers for perf/engine-kill-test.mjs (R-01 option b). No I/O, no clocks: every
// function takes data and returns data, so the pass/fail logic is unit-tested without a stack
// (perf/lib/kill-analysis.test.mjs, run with `node --test perf/lib/kill-analysis.test.mjs`).

/** The web client's exact schedule (apps/web/src/lib/trading-realtime.ts) and jitter. */
export const REALTIME_RECONNECT_DELAYS_MS = Object.freeze([1000, 2000, 4000, 8000, 16000, 30000]);

/** Delay before reconnect attempt number `attempt` (0-based), jitter 0.9..1.1 like the client. */
export function reconnectDelayMs(attempt, random = Math.random) {
  const index = Math.min(attempt, REALTIME_RECONNECT_DELAYS_MS.length - 1);
  return Math.round(REALTIME_RECONNECT_DELAYS_MS[index] * (0.9 + random() * 0.2));
}

/**
 * Worst-case wait between the Engine becoming ready and a client's next reconnect attempt. The
 * client's attempts are spaced by the (jittered) schedule, so the gap that contains the ready
 * instant bounds the wait; because jitter makes the exact attempt index uncertain, the larger of
 * the two neighbouring gaps is used. Never more than 1.1 x 30 s = 33 s.
 */
export function reconnectWaitBoundAfterReadyMs(readyAfterKillMs) {
  let cumulative = 0;
  for (let index = 0; ; index += 1) {
    const delay =
      REALTIME_RECONNECT_DELAYS_MS[Math.min(index, REALTIME_RECONNECT_DELAYS_MS.length - 1)];
    cumulative += delay;
    if (cumulative * 1.1 >= readyAfterKillMs) {
      const next =
        REALTIME_RECONNECT_DELAYS_MS[Math.min(index + 1, REALTIME_RECONNECT_DELAYS_MS.length - 1)];
      return Math.round(1.1 * Math.max(delay, next));
    }
  }
}

export function percentile(values, p) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

export function summarize(values) {
  const finite = values.filter((value) => Number.isFinite(value));
  return {
    n: finite.length,
    min: percentile(finite, 0),
    p50: percentile(finite, 50),
    p95: percentile(finite, 95),
    p99: percentile(finite, 99),
    max: percentile(finite, 100),
  };
}

/**
 * Turns the 100 ms `/live` + `/ready` poll samples into the restart timeline, relative to `t0`
 * (the instant `docker kill` was issued). A sample is
 * `{ t, live: status|null, ready: status|null, phase, tradingAdmission, riskContinuity, riskHoldAccounts }`.
 * "Back" times only count after an outage was observed, so a sample taken before the process
 * died is never mistaken for the restart.
 */
export function analyzeTimeline(samples, t0) {
  const after = samples.filter((sample) => sample.t >= t0).sort((a, b) => a.t - b.t);
  const outageIndex = after.findIndex((sample) => sample.live !== 200);
  const result = {
    outageObservedAtMs: outageIndex === -1 ? null : after[outageIndex].t - t0,
    liveAtMs: null,
    readyAtMs: null,
    admissionAtMs: null,
    phases: [],
    lastReadyBody: null,
  };
  if (outageIndex === -1) return result;
  const seenPhases = new Set();
  for (const sample of after.slice(outageIndex)) {
    if (sample.phase && !seenPhases.has(sample.phase)) {
      seenPhases.add(sample.phase);
      result.phases.push({ phase: sample.phase, firstSeenMs: sample.t - t0 });
    }
    if (result.liveAtMs === null && sample.live === 200) result.liveAtMs = sample.t - t0;
    if (result.readyAtMs === null && sample.ready === 200) {
      result.readyAtMs = sample.t - t0;
      result.lastReadyBody = {
        tradingAdmission: sample.tradingAdmission,
        riskContinuity: sample.riskContinuity,
        riskHoldAccounts: sample.riskHoldAccounts,
      };
    }
    if (
      result.readyAtMs !== null &&
      result.admissionAtMs === null &&
      sample.ready === 200 &&
      sample.tradingAdmission &&
      sample.tradingAdmission !== "UNAVAILABLE"
    ) {
      result.admissionAtMs = sample.t - t0;
    }
  }
  return result;
}

/**
 * The no-missed-breach / no-duplicate decision for one run, from database facts:
 *  - exposed:   accounts with open exposure or working orders just before the kill
 *  - superset:  accounts with ANY exposure or activity within a generous window before the kill
 *  - holds:     accounts with a pending risk hold (any epoch)
 *  - epochHolds accounts held by THIS restart's continuity hold (the predecessor epoch's holds)
 *  - breachCounts: Map/obj account -> risk_breaches rows detected since the kill
 *  - closingCounts: Map/obj position -> closing executions (LIQUIDATION/CLOSE) since the kill
 * "Missed" means exposed, not held and not breached: a released account with live exposure.
 */
export function classifyAccounts({
  exposed,
  superset,
  holds,
  epochHolds,
  breachCounts,
  closingCounts = {},
  duplicateOpenOrders = [],
}) {
  const count = (source, key) =>
    source instanceof Map ? (source.get(key) ?? 0) : (source[key] ?? 0);
  const held = new Set(holds);
  const exposedSet = new Set(exposed);
  const supersetSet = new Set(superset);
  const categories = { BREACHED_ONCE: 0, HELD_ONLY: 0, HELD_AND_BREACHED: 0 };
  const missed = [];
  const duplicateBreaches = [];
  for (const account of exposedSet) {
    const breaches = count(breachCounts, account);
    const isHeld = held.has(account);
    if (breaches > 1) duplicateBreaches.push({ account, breaches });
    if (breaches === 0 && !isHeld) missed.push(account);
    else if (breaches >= 1 && isHeld) categories.HELD_AND_BREACHED += 1;
    else if (breaches >= 1) categories.BREACHED_ONCE += 1;
    else categories.HELD_ONLY += 1;
  }
  const closingEntries =
    closingCounts instanceof Map ? [...closingCounts.entries()] : Object.entries(closingCounts);
  const duplicateLiquidations = closingEntries
    .filter(([, executions]) => executions > 1)
    .map(([position, executions]) => ({ position, executions }));
  const unexplainedHolds = [...new Set(epochHolds)].filter((account) => !supersetSet.has(account));
  return {
    exposed: exposedSet.size,
    categories,
    missed,
    duplicateBreaches,
    duplicateLiquidations,
    duplicateOpenOrders,
    unexplainedHolds,
    ok:
      missed.length === 0 &&
      duplicateBreaches.length === 0 &&
      duplicateLiquidations.length === 0 &&
      duplicateOpenOrders.length === 0 &&
      unexplainedHolds.length === 0,
  };
}

/** Named checks, so the report says exactly what failed. */
export function check(name, ok, detail) {
  return { name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) };
}

/** Worst case over runs (the brief asks for the worst, not the mean). Values are in ms. */
export function worstCase(runs, metric) {
  const values = runs.map((run) => run.metrics?.[metric]).filter((value) => Number.isFinite(value));
  return values.length === 0 ? null : Math.max(...values);
}

export const KILL_METRICS = Object.freeze([
  "killToLiveMs",
  "killToReadyMs",
  "killToAdmissionMs",
  "killToFirstOrderMs",
  "wsReconnectMaxMs",
  "wsAfterReadyP95Ms",
]);

/**
 * D-12 criteria. `readyBudgetMs` is the founder's per-incident budget (< 5 min = Engine ready AND
 * traders reconnected, D-68), `wsAfterReadyP95BudgetMs` the proposed client tail (60 s).
 */
export function summarizeRuns(
  runs,
  { readyBudgetMs = 300_000, wsAfterReadyP95BudgetMs = 60_000 } = {},
) {
  const worst = Object.fromEntries(KILL_METRICS.map((metric) => [metric, worstCase(runs, metric)]));
  const checks = [
    check(
      "every run's own assertions passed",
      runs.every((run) => run.ok),
      runs.filter((run) => !run.ok).map((run) => run.name),
    ),
    check(
      "worst kill -> traders reconnected inside the D-12 budget",
      worst.wsReconnectMaxMs === null || worst.wsReconnectMaxMs <= readyBudgetMs,
      { worstMs: worst.wsReconnectMaxMs, budgetMs: readyBudgetMs },
    ),
    check(
      "worst kill -> ready inside the D-12 budget",
      worst.killToReadyMs !== null && worst.killToReadyMs <= readyBudgetMs,
      { worstMs: worst.killToReadyMs, budgetMs: readyBudgetMs },
    ),
    check(
      "worst WS reconnect p95 after ready inside budget",
      worst.wsAfterReadyP95Ms === null || worst.wsAfterReadyP95Ms <= wsAfterReadyP95BudgetMs,
      { worstMs: worst.wsAfterReadyP95Ms, budgetMs: wsAfterReadyP95BudgetMs },
    ),
  ];
  return { worstCase: worst, checks, ok: checks.every((item) => item.ok) };
}

/** Structured log lines (one JSON object per line) of the kinds the Engine emits on restart. */
export function parseEngineLog(text) {
  const events = [];
  for (const line of text.split("\n")) {
    const start = line.indexOf("{");
    if (start === -1) continue;
    try {
      const value = JSON.parse(line.slice(start));
      if (typeof value.event === "string") events.push(value);
    } catch {
      /* not a structured line */
    }
  }
  return events;
}

export function eventsNamed(events, name) {
  return events.filter((event) => event.event === name);
}
