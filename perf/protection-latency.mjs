// Stop-loss and take-profit latency (ENG-GATE, measurement only; no threshold, never fails CI).
// Opens one BUY EURUSD position with SL and TP on each of ACCOUNTS seeded ACTIVE accounts through
// the real order API, then posts one harness tick at the TP level (half of the accounts) and one at
// the SL level (the other half), and measures, per position, triggering tick -> settled close.
//
// Clocks (read before trusting a number):
//  - Start = the harness tick's `receivedAt`, stamped by the Engine's wall clock, which the test
//    stack shifts by `stack.clockOffsetMs` (security-tests/lib/clock-offset.mjs). The script
//    subtracts that offset to get real time.
//  - End = `balance_mutations.recorded_at` of the close's TRADE_SETTLEMENT row: PostgreSQL
//    `clock_timestamp()` inside the close transaction (real time, same host), a few statements
//    before COMMIT. So the figure is tick received -> settlement written, not -> commit.
//  - `positions.closed_at` is NOT a usable end: a protective close on the capturing tick records the
//    triggering quote's provider time (position-protection-service.ts `occurredAt`), and harness
//    ticks set provider time = received time, so `closed_at - tick` is 0 by construction. It is
//    reported only as `closedAtMinusTickMs` to show that.
//  - `harnessRoundTripMs`: the harness POST returns after the accepted-tick pipeline ran, so it
//    bounds the time until every close on that tick has committed.
//
// After each trigger the quote is kept fresh at the trigger price, so a deferred close still finds
// an executable quote (perf/breach-latency.mjs stops its feed before its adverse tick).
// Needs MARKET_DATA_HARNESS_INGEST on the Engine and a weekday stack clock or the weekend recipe (see perf/README.md).
// SEED_PASSWORD=… node perf/protection-latency.mjs [--accounts 400] [--concurrency 32]
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    accounts: { type: "string", default: "400" },
    concurrency: { type: "string", default: "32" },
    stack: { type: "string", default: "security-tests/.state/stack.json" },
    "close-timeout": { type: "string", default: "120" },
    out: { type: "string", default: "" },
  },
});
const password = process.env.SEED_PASSWORD;
if (!password) throw new Error("Set SEED_PASSWORD to the password the seed used");
const stack = JSON.parse(readFileSync(values.stack, "utf8"));
const offsetMs = Number(stack.clockOffsetMs ?? 0);
const api = stack.urls.api.replace(/\/api\/v1\/?$/, "");
const psql = (sql) =>
  execFileSync("psql", [stack.databaseUrl, "-AtqX", "-v", "ON_ERROR_STOP=1", "-c", sql], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  }).trim();

// Same synthetic, test-only EURUSD session as perf/breach-latency.mjs (idempotent).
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

const BASE_BID = "1.08000";
// TP group: TP 1.08500 (50 pips up), SL far away. SL group: SL 1.07500 (50 pips down), TP far away.
// Volume is 0.1 lot per 10 000 of balance, so the SL loss is 0.5 % of balance, far from the
// 2 % daily floor: only the protective exit can close these positions.
const GROUPS = {
  takeProfit: { stopLoss: "1.06500", takeProfit: "1.08500", trigger: "1.08500" },
  stopLoss: { stopLoss: "1.07500", takeProfit: "1.09500", trigger: "1.07500" },
};

async function tick(bid) {
  const ask = (Number(bid) + 0.0001).toFixed(5);
  const sentAt = performance.now();
  const response = await fetch(`${stack.urls.engine}/internal/v1/harness/ticks`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${stack.secrets.internal}`,
    },
    body: JSON.stringify({ ticks: [{ symbol: "EURUSD", bid, ask }] }),
  });
  if (response.status !== 200) throw new Error(`harness tick → ${response.status}`);
  const receivedAt = (await response.json()).data.receivedAt;
  return { receivedAt, roundTripMs: Number((performance.now() - sentAt).toFixed(1)) };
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

const percentiles = (list) => {
  const sorted = [...list].sort((a, b) => a - b);
  const at = (p) =>
    sorted.length === 0
      ? null
      : Number(
          sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)].toFixed(1),
        );
  return { count: sorted.length, p50: at(50), p95: at(95), p99: at(99), max: at(100) };
};

// ACTIVE seeded accounts with no open exposure; highest ids first so breach-latency.mjs (lowest
// ids first) can run afterwards on the rest.
const rows = psql(`SELECT u.email_normalized, t.public_account_id, t.id, t.balance
                     FROM trading_accounts t JOIN users u ON u.id = t.user_id
                    WHERE t.status = 'ACTIVE' AND u.email_normalized LIKE 'seed-%'
                      AND NOT EXISTS (SELECT 1 FROM positions p
                                       WHERE p.trading_account_id = t.id AND p.status <> 'CLOSED')
                    ORDER BY t.id DESC LIMIT ${Number(values.accounts)}`)
  .split("\n")
  .filter(Boolean)
  .map((line, index) => {
    const [email, publicId, id, balance] = line.split("|");
    return {
      email,
      publicId,
      id,
      balance: Number(balance),
      group: index % 2 === 0 ? "takeProfit" : "stopLoss",
    };
  });
const owners = new Map();
for (const row of rows) owners.set(row.email, [...(owners.get(row.email) ?? []), row]);
console.log(`selected ${rows.length} accounts across ${owners.size} traders`);

await tick(BASE_BID);
let feedBid = BASE_BID;
const feed = setInterval(() => void tick(feedBid).catch(() => undefined), 1_000);
const refused = {};
const opened = [];
const machine = { cpus: cpus().length, loadavgAtStart: loadavg().map((v) => Number(v.toFixed(2))) };
try {
  await pool([...owners], Number(values.concurrency), async ([email, accounts]) => {
    const session = new Session();
    const login = await session.send("POST", "/api/v1/auth/login", { email, password });
    if (login.status !== 200 && login.status !== 201) {
      refused[`login ${login.status}`] = (refused[`login ${login.status}`] ?? 0) + accounts.length;
      return;
    }
    for (const account of accounts) {
      // Display-only volume arithmetic on a seeded balance; money is never computed here.
      const volume = Math.max(0.01, Math.floor(account.balance / 1000) / 100).toFixed(2);
      const levels = GROUPS[account.group];
      const order = await session.send(
        "POST",
        `/api/v1/trading/accounts/${account.publicId}/orders`,
        {
          orderType: "MARKET",
          side: "BUY",
          symbol: "EURUSD",
          requestedVolume: volume,
          stopLoss: levels.stopLoss,
          takeProfit: levels.takeProfit,
        },
        { "idempotency-key": crypto.randomUUID() },
      );
      if (order.status >= 200 && order.status < 300) opened.push(account);
      else {
        const code = `${order.status} ${order.json?.error?.code ?? order.json?.code ?? ""}`.trim();
        refused[code] = (refused[code] ?? 0) + 1;
      }
    }
  });
  console.log(JSON.stringify({ opened: opened.length, refused }));
  if (opened.length === 0) throw new Error("No positions opened; see refusal codes above");

  // Wait for the asynchronous fills with their protective levels.
  const ids = (list) => list.map((account) => `'${account.id}'`).join(",");
  const fillDeadline = Date.now() + 120_000;
  let filled = 0;
  while (Date.now() < fillDeadline) {
    filled = Number(
      psql(`SELECT count(DISTINCT trading_account_id) FROM positions
             WHERE status='OPEN' AND stop_loss IS NOT NULL AND take_profit IS NOT NULL
               AND trading_account_id IN (${ids(opened)})`),
    );
    if (filled === opened.length) break;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  console.log(JSON.stringify({ filled }));

  const phases = {};
  for (const [name, levels] of Object.entries(GROUPS)) {
    const members = opened.filter((account) => account.group === name);
    if (members.length === 0) continue;
    const positions = psql(`SELECT id FROM positions WHERE status='OPEN'
                              AND trading_account_id IN (${ids(members)})`)
      .split("\n")
      .filter(Boolean);
    if (positions.length === 0) continue;
    const positionList = positions.map((id) => `'${id}'`).join(",");
    feedBid = BASE_BID;
    await tick(BASE_BID);
    const trigger = await tick(levels.trigger);
    feedBid = levels.trigger; // keep the trigger price fresh until every close settles
    const closeDeadline = Date.now() + Number(values["close-timeout"]) * 1_000;
    let closed = 0;
    while (Date.now() < closeDeadline) {
      closed = Number(
        psql(`SELECT count(*) FROM positions WHERE status='CLOSED' AND id IN (${positionList})`),
      );
      if (closed === positions.length) break;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    const tickRealMs = Date.parse(trigger.receivedAt) - offsetMs;
    const measured = psql(`SELECT e.close_reason,
               extract(epoch FROM bm.recorded_at) * 1000 - ${tickRealMs},
               extract(epoch FROM p.closed_at - '${trigger.receivedAt}'::timestamptz) * 1000
          FROM positions p
          JOIN trade_executions e ON e.position_id = p.id AND e.execution_type <> 'OPEN'
          JOIN balance_mutations bm ON bm.source_event_id = e.id AND bm.source_type = 'TRADE_SETTLEMENT'
         WHERE p.id IN (${positionList})`)
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [reason, settledMs, closedAtMs] = line.split("|");
        return { reason, settledMs: Number(settledMs), closedAtMs: Number(closedAtMs) };
      });
    const reasons = {};
    for (const row of measured) reasons[row.reason] = (reasons[row.reason] ?? 0) + 1;
    phases[name] = {
      positions: positions.length,
      closed,
      reasons,
      harnessRoundTripMs: trigger.roundTripMs,
      tickToSettlementWrittenMs: percentiles(measured.map((row) => row.settledMs)),
      closedAtMinusTickMs: percentiles(measured.map((row) => row.closedAtMs)),
    };
    console.log(JSON.stringify({ [name]: phases[name] }));
  }

  const summary = {
    measuredAt: new Date().toISOString(),
    stackClockOffsetMs: offsetMs,
    accounts: opened.length,
    concurrency: Number(values.concurrency),
    refused,
    machine: { ...machine, loadavgAtEnd: loadavg().map((v) => Number(v.toFixed(2))) },
    clocks: {
      start: "harness receivedAt (Engine wall clock) minus stack.clockOffsetMs",
      end: "balance_mutations.recorded_at = PostgreSQL clock_timestamp() inside the close transaction",
      closedAt:
        "positions.closed_at = triggering quote provider time; 0 ms after the tick by construction",
    },
    phases,
  };
  console.log(JSON.stringify(summary, null, 2));
  const out =
    values.out ||
    `perf/results/protection-latency-${summary.measuredAt.replace(/[:.]/g, "-")}.json`;
  mkdirSync("perf/results", { recursive: true });
  writeFileSync(out, `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`written ${out}`);
} finally {
  clearInterval(feed);
}
