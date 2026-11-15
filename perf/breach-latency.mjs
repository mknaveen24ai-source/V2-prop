// Breach latency (FI-03): open a losing-side EURUSD position on ACCOUNTS seeded ACTIVE accounts
// through the real order API, then post one harness tick that moves price ~1 % against them.
//
// Two independent measurements are reported:
//  - `metric`: the Engine's own histograms, scraped before and after the adverse tick (so only
//    this run's observations count): prop_venturas_engine_breach_latency_seconds{stage="detected"}
//    (tick received -> decision), {stage="disabled"} (tick received -> the breach claim has
//    COMMITTED and the account refuses orders) and prop_venturas_engine_breach_liquidation_seconds
//    (durable detected_at -> account flat). Percentiles are bucket-interpolated (error <= the
//    bucket width, 0.25 s around 1-2 s). `disabled` is the stage the BreachDisableLatencyHigh
//    alert watches (p95 > 2 s).
//  - `db`: exact figures read from PostgreSQL. `detectedMs` = risk_breaches.detected_at minus the
//    tick stamp. `statusStampMs` = trading_accounts.updated_at minus the tick stamp; the claim
//    writes the DECISION stamp there, so it is NOT the commit time (Phase 02 reported it as
//    "disabled" and so missed the claim transaction). It is kept only as a cross-check.
//
// Needs MARKET_DATA_HARNESS_INGEST on the Engine and a weekday stack clock (orders are refused
// while the stack clock is in the weekend).
// SEED_PASSWORD=… node perf/breach-latency.mjs [--accounts 2000] [--liquidation-timeout 300]
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  deltaHistogram,
  maxBucketSeconds,
  parseHistogram,
  summarizeMilliseconds,
} from "./lib/histogram.mjs";

const { values } = parseArgs({
  options: {
    accounts: { type: "string", default: "2000" },
    concurrency: { type: "string", default: "32" },
    stack: { type: "string", default: "security-tests/.state/stack.json" },
    // Seconds to wait for the 2 s recovery poll to flatten every breached account.
    "liquidation-timeout": { type: "string", default: "300" },
  },
});
const ALERT_THRESHOLD_MS = 2_000;
const NEAR_THRESHOLD_MS = 1_600;
const LATENCY_METRIC = "prop_venturas_engine_breach_latency_seconds";
const LIQUIDATION_METRIC = "prop_venturas_engine_breach_liquidation_seconds";
const password = process.env.SEED_PASSWORD;
if (!password) throw new Error("Set SEED_PASSWORD to the password the seed used");
const stack = JSON.parse(readFileSync(values.stack, "utf8"));
const api = stack.urls.api.replace(/\/api\/v1\/?$/, "");
const psql = (sql) =>
  execFileSync("psql", [stack.databaseUrl, "-AtqX", "-v", "ON_ERROR_STOP=1", "-c", sql], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).trim();

// Orders need a published, verified EURUSD session schedule (admin-published in real use).
// Insert a synthetic test-only one for the stack's current Monday–Friday week if none exists.
psql(`WITH week AS (
        SELECT date_trunc('week', prop_venturas_risk_now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS monday
      ) INSERT INTO instrument_session_schedules(id,symbol,document,verified_at)
      SELECT gen_random_uuid(),'EURUSD',jsonb_build_object(
               'symbol','EURUSD','timeZone','UTC','authority','PERF HARNESS ONLY',
               'reference','Synthetic fixture never operational','approvedBy','TEST_ONLY',
               'verifiedAt',to_char(monday,'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
               'validFrom',to_char(monday,'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
               'validUntil',to_char(monday + interval '7 days','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
               'suspended',false,
               'sessions',jsonb_build_array(jsonb_build_object(
                 'opensAt',to_char(monday,'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                 'closesAt',to_char(monday + interval '4 days 22 hours','YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                 'fridayClose',true))),
             monday
        FROM week
       WHERE NOT EXISTS (SELECT 1 FROM instrument_session_schedules
                          WHERE symbol='EURUSD' AND verified_at >= (SELECT monday FROM week))`);

const BASE_BID = 1.08;
async function tick(bid) {
  const response = await fetch(`${stack.urls.engine}/internal/v1/harness/ticks`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${stack.secrets.internal}`,
    },
    body: JSON.stringify({
      ticks: [{ symbol: "EURUSD", bid: bid.toFixed(5), ask: (bid + 0.0001).toFixed(5) }],
    }),
  });
  if (response.status !== 200) throw new Error(`harness tick → ${response.status}`);
  return (await response.json()).data.receivedAt;
}

/** The three FI-03 histograms from the Engine's internal metrics listener (null = not exposed). */
async function scrapeMetrics() {
  const response = await fetch(`${stack.urls.engineMetrics}/metrics`);
  if (response.status !== 200) throw new Error(`engine /metrics → ${response.status}`);
  const text = await response.text();
  return {
    detected: parseHistogram(text, LATENCY_METRIC, { stage: "detected" }),
    disabled: parseHistogram(text, LATENCY_METRIC, { stage: "disabled" }),
    liquidation: parseHistogram(text, LIQUIDATION_METRIC),
  };
}

class Session {
  #cookies = new Map();
  async send(method, path, body, headers = {}) {
    const response = await fetch(`${api}${path}`, {
      method,
      headers: {
        origin: stack.origins.trader,
        "content-type": "application/json",
        cookie: [...this.#cookies].map(([k, v]) => `${k}=${v}`).join("; "),
        ...(this.#cookies.has("pf_csrf") ? { "x-csrf-token": this.#cookies.get("pf_csrf") } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair] = line.split(";");
      const at = pair.indexOf("=");
      if (at > 0) this.#cookies.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
    }
    return { status: response.status, json: await response.json().catch(() => undefined) };
  }
}

async function pool(items, limit, work) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await work(items[next++]);
    }),
  );
}

// ACTIVE challenge accounts with no open exposure, grouped by owner.
const rows = psql(`SELECT u.email_normalized, t.public_account_id, t.id, t.balance
                     FROM trading_accounts t JOIN users u ON u.id = t.user_id
                    WHERE t.status = 'ACTIVE' AND u.email_normalized LIKE 'seed-%'
                      AND NOT EXISTS (SELECT 1 FROM positions p
                                       WHERE p.trading_account_id = t.id AND p.status <> 'CLOSED')
                    ORDER BY t.id LIMIT ${Number(values.accounts)}`)
  .split("\n")
  .filter(Boolean)
  .map((line) => {
    const [email, publicId, id, balance] = line.split("|");
    return { email, publicId, id, balance: Number(balance) };
  });
const owners = new Map();
for (const row of rows) owners.set(row.email, [...(owners.get(row.email) ?? []), row]);
console.log(`selected ${rows.length} accounts across ${owners.size} traders`);

// Keep the quote fresh while positions open.
await tick(BASE_BID);
const keepFresh = setInterval(() => void tick(BASE_BID).catch(() => undefined), 1_000);
const refused = {};
const opened = [];
// PF-07: API round trip of every order request (accepted or refused), in milliseconds.
const orderMs = [];
const exactPercentiles = (list) => {
  const sorted = [...list].sort((a, b) => a - b);
  const at = (p) =>
    sorted.length === 0
      ? null
      : Number(
          sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)].toFixed(1),
        );
  return { count: sorted.length, p50: at(50), p95: at(95), p99: at(99), max: at(100) };
};
try {
  await pool([...owners], Number(values.concurrency), async ([email, accounts]) => {
    const session = new Session();
    const login = await session.send("POST", "/api/v1/auth/login", { email, password });
    if (login.status !== 200 && login.status !== 201) {
      refused[`login ${login.status}`] = (refused[`login ${login.status}`] ?? 0) + accounts.length;
      return;
    }
    for (const account of accounts) {
      // ~1 lot per 10k balance: a 1 % adverse move costs ~10 % of balance.
      const volume = Math.max(0.01, Math.floor(account.balance / 100) / 100).toFixed(2);
      const sentAt = performance.now();
      const order = await session.send(
        "POST",
        `/api/v1/trading/accounts/${account.publicId}/orders`,
        { orderType: "MARKET", side: "BUY", symbol: "EURUSD", requestedVolume: volume },
        { "idempotency-key": crypto.randomUUID() },
      );
      orderMs.push(performance.now() - sentAt);
      // Market orders are accepted (202) and filled asynchronously by the Engine.
      if (order.status >= 200 && order.status < 300) opened.push(account);
      else {
        const code = `${order.status} ${order.json?.error?.code ?? order.json?.code ?? ""}`.trim();
        refused[code] = (refused[code] ?? 0) + 1;
      }
    }
  });
} finally {
  clearInterval(keepFresh);
}
const orderLatencyMs = exactPercentiles(orderMs);
console.log(JSON.stringify({ opened: opened.length, refused, orderLatencyMs }));
if (opened.length === 0) {
  process.exitCode = 1;
  throw new Error("No positions opened; see refusal codes above");
}

// Wait for the fills before moving the price.
const placed = opened.map((account) => `'${account.id}'`).join(",");
const fillDeadline = Date.now() + 120_000;
let filled = 0;
while (Date.now() < fillDeadline) {
  await tick(BASE_BID);
  filled = Number(
    psql(`SELECT count(DISTINCT trading_account_id) FROM positions
           WHERE status='OPEN' AND trading_account_id IN (${placed})`),
  );
  if (filled === opened.length) break;
  await new Promise((resolve) => setTimeout(resolve, 1_000));
}
const openPositions = Number(
  psql(`SELECT count(*) FROM positions
         WHERE status='OPEN' AND trading_account_id IN (${placed})`),
);
console.log(JSON.stringify({ filled, openPositions }));

// The Engine histograms are process-local and cumulative: take the baseline right before the move.
const metricsBefore = await scrapeMetrics();
if (metricsBefore.disabled === null || metricsBefore.detected === null) {
  process.exitCode = 1;
  throw new Error(
    `${LATENCY_METRIC} is not exposed by ${stack.urls.engineMetrics}/metrics; ` +
      "is the Engine built from a tree with the FI-03 recorder wired in main.ts?",
  );
}

// One adverse tick (~-102 bps, inside the Engine's 1000 bps jump limit).
await tick(BASE_BID);
const spikeAt = await tick(BASE_BID - 0.011);
const ids = opened.map((account) => `'${account.id}'`).join(",");
const measure = () =>
  psql(`SELECT t.id,
               extract(epoch FROM min(b.detected_at) - '${spikeAt}'::timestamptz) * 1000,
               t.status,
               extract(epoch FROM t.updated_at - '${spikeAt}'::timestamptz) * 1000
          FROM trading_accounts t LEFT JOIN risk_breaches b
            ON b.trading_account_id = t.id AND b.detected_at >= '${spikeAt}'::timestamptz
         WHERE t.id IN (${ids}) GROUP BY t.id, t.status, t.updated_at`)
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [id, detectedMs, status, updatedMs] = line.split("|");
      return {
        id,
        detectedMs: detectedMs === "" ? null : Number(detectedMs),
        disabledMs: status !== "ACTIVE" && updatedMs !== "" ? Number(updatedMs) : null,
      };
    });
const deadline = Date.now() + 120_000;
let result = measure();
while (Date.now() < deadline && result.some((row) => row.disabledMs === null)) {
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  result = measure();
}
const percentile = (list, p) => {
  if (list.length === 0) return null;
  const sorted = [...list].sort((a, b) => a - b);
  return Number(
    sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)].toFixed(1),
  );
};
const detected = result.map((row) => row.detectedMs).filter((value) => value !== null);
const statusStamped = result.map((row) => row.disabledMs).filter((value) => value !== null);
const dbFigures = (list) => ({
  p50: percentile(list, 50),
  p95: percentile(list, 95),
  p99: percentile(list, 99),
  max: percentile(list, 100),
});

// Engine histograms: the harness tick returned after the whole pipeline ran, so every claim has
// committed and been observed; poll briefly anyway for the scrape to agree with the database.
const breached = detected.length;
const sinceBefore = async () => {
  const after = await scrapeMetrics();
  return {
    detected: deltaHistogram(metricsBefore.detected, after.detected),
    disabled: deltaHistogram(metricsBefore.disabled, after.disabled),
    liquidation: deltaHistogram(metricsBefore.liquidation, after.liquidation),
  };
};
let metric = await sinceBefore();
const disabledDeadline = Date.now() + 60_000;
while ((metric.disabled?.count ?? 0) < breached && Date.now() < disabledDeadline) {
  await new Promise((resolve) => setTimeout(resolve, 1_000));
  metric = await sinceBefore();
}
// Breach -> flat: the Engine's 2 s recovery poll cancels orders, closes each position and
// finalizes the account. Wait (bounded) until every breached account is flat.
const liquidationStarted = Date.now();
const liquidationDeadline = liquidationStarted + Number(values["liquidation-timeout"]) * 1_000;
while ((metric.liquidation?.count ?? 0) < breached && Date.now() < liquidationDeadline) {
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  metric = await sinceBefore();
}
const disabledStage = summarizeMilliseconds(metric.disabled);
const slowestBucket = maxBucketSeconds(metric.disabled);
const exactlyOnce = metric.disabled?.count === breached && metric.detected?.count === breached;
const summary = {
  orders: { concurrency: Number(values.concurrency), refused, latencyMs: orderLatencyMs },
  accounts: opened.length,
  positions: openPositions,
  breachedAccounts: breached,
  metric: {
    detected: summarizeMilliseconds(metric.detected),
    disabled: {
      ...disabledStage,
      slowestBucketUpperBoundMs: slowestBucket === null ? null : slowestBucket * 1_000,
    },
    liquidation: summarizeMilliseconds(metric.liquidation),
    liquidationComplete: (metric.liquidation?.count ?? 0) >= breached,
    // One observation per breached account per stage, none for anything else (D4 exactly-once).
    observedExactlyOncePerBreachedAccount: exactlyOnce,
  },
  db: {
    detectedMs: dbFigures(detected),
    statusStampMs: { count: statusStamped.length, ...dbFigures(statusStamped) },
    note: "statusStamp = trading_accounts.updated_at = the decision stamp, not the claim commit time",
  },
  alert: {
    thresholdMs: ALERT_THRESHOLD_MS,
    disabledP95Ms: disabledStage.p95Ms ?? null,
    wouldFire: (disabledStage.p95Ms ?? 0) > ALERT_THRESHOLD_MS,
    nearThreshold: (disabledStage.p95Ms ?? 0) >= NEAR_THRESHOLD_MS,
  },
};
console.log(JSON.stringify(summary, null, 2));
if (summary.alert.nearThreshold)
  console.error(
    `WARNING: tick -> disabled p95 ${summary.alert.disabledP95Ms} ms is within 20 % of the ` +
      `${ALERT_THRESHOLD_MS} ms alert threshold (D-64: report to the lead before relying on it)`,
  );
if (!exactlyOnce)
  console.error(
    `metric count mismatch: ${breached} breached accounts, detected=${metric.detected?.count}, ` +
      `disabled=${metric.disabled?.count}`,
  );
process.exitCode = statusStamped.length === opened.length && exactlyOnce ? 0 : 1;
