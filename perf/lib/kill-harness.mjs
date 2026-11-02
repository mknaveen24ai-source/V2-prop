// Stack, API, Engine and Docker helpers for perf/engine-kill-test.mjs (R-01 option b).
// Everything here talks to the DISPOSABLE security stack (security-tests/stack.mjs, PG pf-sec-pg,
// Engine container pf-sec-engine). It never touches the docker-compose.yml dev containers.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
// `pg` and `ws` live in security-tests (a pnpm workspace member); perf/ has no package.json.
const requireFromSecurityTests = createRequire(resolve(root, "security-tests/package.json"));

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
export const loadPg = () => requireFromSecurityTests("pg");
export const loadWs = () => requireFromSecurityTests("ws");

export function loadStack(path = resolve(root, "security-tests/.state/stack.json")) {
  return JSON.parse(readFileSync(path, "utf8"));
}

const PROTECTED = /^(propfirm-v2-|propfirm_|prop-)/;
/** The kill test may only kill containers it owns: pf-sec-*, never the dev containers. */
export function assertDisposableContainer(name) {
  if (!/^pf-sec-/.test(name) || PROTECTED.test(name))
    throw new Error(`Refusing to touch container ${name}: only pf-sec-* containers are allowed`);
}

export async function docker(...args) {
  const { stdout } = await execFileAsync("docker", args, { maxBuffer: 256 * 1024 * 1024 });
  return stdout;
}

export async function inspectContainer(name) {
  assertDisposableContainer(name);
  const [info] = JSON.parse(await docker("inspect", name));
  return {
    running: info.State.Running,
    restarting: info.State.Restarting,
    restartCount: info.RestartCount,
    startedAt: info.State.StartedAt,
    finishedAt: info.State.FinishedAt,
    exitCode: info.State.ExitCode,
    health: info.State.Health?.Status ?? null,
    image: info.Config.Image,
    restartPolicy: info.HostConfig.RestartPolicy?.Name ?? "",
  };
}

/** SIGKILL, exactly like an OOM kill or a crash: no handler runs, the continuity epoch stays OPEN. */
export async function killContainer(name) {
  assertDisposableContainer(name);
  await docker("kill", "--signal=KILL", name);
}

export async function containerLogsSince(name, sinceIso) {
  assertDisposableContainer(name);
  return docker("logs", "--since", sinceIso, name).catch(() => "");
}

export function createHarness({ stack, password, symbol = "EURUSD", baseBid = 1.08 }) {
  const pg = loadPg();
  const pool = new pg.Pool({ connectionString: stack.databaseUrl, max: 6 });
  const api = stack.urls.api.replace(/\/api\/v1\/?$/, "");
  const query = async (text, params = []) => (await pool.query(text, params)).rows;

  /** One harness tick; the Engine answers with its own receive stamp. */
  async function tick(bid) {
    const response = await fetch(`${stack.urls.engine}/internal/v1/harness/ticks`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${stack.secrets.internal}`,
      },
      body: JSON.stringify({
        ticks: [{ symbol, bid: bid.toFixed(5), ask: (bid + 0.0001).toFixed(5) }],
      }),
      signal: AbortSignal.timeout(2_000),
    });
    if (response.status !== 200) throw new Error(`harness tick -> ${response.status}`);
    return (await response.json()).data.receivedAt;
  }

  /** Keeps the quote fresh like a live feed; failures while the Engine is down are expected. */
  class Ticker {
    #timer;
    bid = baseBid;
    constructor(intervalMs = 250) {
      this.intervalMs = intervalMs;
    }
    start() {
      this.#timer ??= setInterval(
        () => void tick(this.bid).catch(() => undefined),
        this.intervalMs,
      );
      return this;
    }
    stop() {
      clearInterval(this.#timer);
      this.#timer = undefined;
    }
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
        signal: AbortSignal.timeout(10_000),
      });
      for (const line of response.headers.getSetCookie()) {
        const [pair] = line.split(";");
        const at = pair.indexOf("=");
        if (at > 0) this.#cookies.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
      }
      return { status: response.status, json: await response.json().catch(() => undefined) };
    }
    async login(email) {
      const result = await this.send("POST", "/api/v1/auth/login", { email, password });
      if (result.status !== 200 && result.status !== 201)
        throw new Error(`login ${email} -> ${result.status}`);
    }
    placeMarketOrder(publicId, volume, key, side = "BUY") {
      return this.send(
        "POST",
        `/api/v1/trading/accounts/${publicId}/orders`,
        { orderType: "MARKET", side, symbol, requestedVolume: volume },
        { "idempotency-key": key },
      );
    }
    async ticket() {
      const result = await this.send("POST", "/api/v1/realtime/ticket", {});
      if (result.status === 401) return { unauthorized: true };
      const token = result.json?.data?.ticket;
      if (result.status !== 200 || !token) throw new Error(`ticket -> ${result.status}`);
      return { ticket: token };
    }
  }

  /** A published, verified session schedule is needed before any order (same fixture as
   * perf/breach-latency.mjs, test-only). */
  async function ensureSessionSchedule() {
    await query(`WITH week AS (
        SELECT date_trunc('week', prop_venturas_risk_now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS monday
      ) INSERT INTO instrument_session_schedules(id,symbol,document,verified_at)
      SELECT gen_random_uuid(),'${symbol}',jsonb_build_object(
               'symbol','${symbol}','timeZone','UTC','authority','PERF HARNESS ONLY',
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
                          WHERE symbol='${symbol}' AND verified_at >= (SELECT monday FROM week))`);
  }

  /** ACTIVE seeded accounts that were never used: no position, order or hold. */
  async function freshAccounts(limit) {
    const rows = await query(
      `SELECT u.email_normalized AS email, t.public_account_id AS "publicId", t.id, t.balance::float8 AS balance
         FROM trading_accounts t JOIN users u ON u.id = t.user_id
        WHERE t.status = 'ACTIVE' AND u.email_normalized LIKE 'seed-%'
          AND NOT EXISTS (SELECT 1 FROM positions p WHERE p.trading_account_id = t.id)
          AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.trading_account_id = t.id)
          AND NOT EXISTS (SELECT 1 FROM account_risk_holds h WHERE h.trading_account_id = t.id)
        ORDER BY t.id LIMIT $1`,
      [limit],
    );
    return rows;
  }

  const volumeFor = (balance) => Math.max(0.01, Math.floor(balance / 100) / 100).toFixed(2);

  async function pooled(items, limit, work) {
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (next < items.length) await work(items[next++]);
      }),
    );
  }

  /** One session per trader (seeded users own several accounts). */
  async function loginOwners(accounts, concurrency = 16) {
    const owners = new Map();
    for (const account of accounts)
      owners.set(account.email, [...(owners.get(account.email) ?? []), account]);
    const sessions = new Map();
    await pooled([...owners.keys()], concurrency, async (email) => {
      const session = new Session();
      await session.login(email);
      sessions.set(email, session);
    });
    return { owners, sessions };
  }

  /** Opens one BUY position per account through the real order API. */
  async function openPositions(accounts, sessions, runName, concurrency = 16) {
    const opened = [];
    const refused = {};
    await pooled(accounts, concurrency, async (account) => {
      const session = sessions.get(account.email);
      const order = await session.placeMarketOrder(
        account.publicId,
        volumeFor(account.balance),
        `${runName}-open-${account.id}`,
      );
      if (order.status >= 200 && order.status < 300) opened.push(account);
      else {
        const code = `${order.status} ${order.json?.error?.code ?? order.json?.code ?? ""}`.trim();
        refused[code] = (refused[code] ?? 0) + 1;
      }
    });
    return { opened, refused };
  }

  async function waitFilled(accountIds, timeoutMs = 120_000) {
    const deadline = Date.now() + timeoutMs;
    let filled = 0;
    while (Date.now() < deadline) {
      await tick(baseBid).catch(() => undefined);
      const [{ count }] = await query(
        `SELECT count(DISTINCT trading_account_id)::int AS count FROM positions
          WHERE status = 'OPEN' AND trading_account_id = ANY($1::uuid[])`,
        [accountIds],
      );
      filled = count;
      if (filled === accountIds.length) break;
      await sleep(500);
    }
    return filled;
  }

  /** `/live` + `/ready` every `intervalMs`; a refused connection is a `null` status. */
  class Poller {
    samples = [];
    #running = false;
    constructor(intervalMs = 100) {
      this.intervalMs = intervalMs;
    }
    start() {
      this.#running = true;
      void this.#loop();
      return this;
    }
    stop() {
      this.#running = false;
    }
    async #probe(path) {
      try {
        const response = await fetch(`${stack.urls.engine}${path}`, {
          signal: AbortSignal.timeout(1_000),
        });
        const body = await response.json().catch(() => undefined);
        return { status: response.status, body };
      } catch {
        return { status: null, body: undefined };
      }
    }
    async #loop() {
      while (this.#running) {
        const started = Date.now();
        const [live, ready] = await Promise.all([this.#probe("/live"), this.#probe("/ready")]);
        this.samples.push({
          t: started,
          live: live.status,
          ready: ready.status,
          phase: ready.body?.phase ?? null,
          tradingAdmission: ready.body?.readiness?.tradingAdmission ?? null,
          riskContinuity: ready.body?.readiness?.riskContinuity ?? null,
          riskHoldAccounts: ready.body?.readiness?.riskHoldAccounts ?? null,
        });
        const wait = this.intervalMs - (Date.now() - started);
        if (wait > 0) await sleep(wait);
      }
    }
  }

  async function waitForReady(timeoutMs = 600_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const response = await fetch(`${stack.urls.engine}/ready`, {
          signal: AbortSignal.timeout(1_000),
        });
        if (response.status === 200) return true;
      } catch {
        /* not up yet */
      }
      await tick(baseBid).catch(() => undefined);
      await sleep(250);
    }
    return false;
  }

  return {
    stack,
    api,
    symbol,
    baseBid,
    pool,
    query,
    tick,
    Ticker,
    Session,
    ensureSessionSchedule,
    freshAccounts,
    volumeFor,
    loginOwners,
    openPositions,
    waitFilled,
    Poller,
    waitForReady,
    close: () => pool.end(),
  };
}
