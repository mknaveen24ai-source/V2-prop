// Breach latency: open a losing-side EURUSD position on ACCOUNTS seeded ACTIVE accounts through the
// real order API, then post one harness tick that moves price ~1 % against them and time
// tick (Engine stamp) → risk_breaches.detected_at → account no longer ACTIVE.
// Needs MARKET_DATA_HARNESS_INGEST on the Engine and a weekday stack clock (orders are refused
// while the stack clock is in the weekend). SEED_PASSWORD=… node perf/breach-latency.mjs [--accounts 2000]
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    accounts: { type: "string", default: "2000" },
    concurrency: { type: "string", default: "32" },
    stack: { type: "string", default: "security-tests/.state/stack.json" },
  },
});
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
      const order = await session.send(
        "POST",
        `/api/v1/trading/accounts/${account.publicId}/orders`,
        { orderType: "MARKET", side: "BUY", symbol: "EURUSD", requestedVolume: volume },
        { "idempotency-key": crypto.randomUUID() },
      );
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
console.log(JSON.stringify({ opened: opened.length, refused }));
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
console.log(JSON.stringify({ filled }));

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
const disabled = result.map((row) => row.disabledMs).filter((value) => value !== null);
const summary = {
  positions: opened.length,
  breached: detected.length,
  disabled: disabled.length,
  detectedMs: {
    p50: percentile(detected, 50),
    p95: percentile(detected, 95),
    p99: percentile(detected, 99),
    max: percentile(detected, 100),
  },
  disabledMs: {
    p50: percentile(disabled, 50),
    p95: percentile(disabled, 95),
    p99: percentile(disabled, 99),
    max: percentile(disabled, 100),
  },
};
console.log(JSON.stringify(summary, null, 2));
process.exitCode = disabled.length === opened.length ? 0 : 1;
