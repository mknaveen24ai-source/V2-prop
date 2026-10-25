// S-04 / FE-01 browser check: loads the main routes of every app through its real host (Caddy
// for Trader/Admin/Support, the marketing preview server for marketing) in headless Chrome and
// fails on any Content-Security-Policy violation, script error or failed first-party request.
// Usage: build the SPAs as deployed (NEXT_PUBLIC_API_URL empty, deploy/SAME-ORIGIN-API.md), then
// SEC_REAL_SPA=true node stack.mjs up, start the marketing preview on MARKETING_URL and run
// node browser-csp.mjs
// Against the edge image (Phase 04): SEC_EDGE_IMAGE=prop-venturas/edge:local node stack.mjs up, then
// MARKETING_URL=http://marketing.localhost:18083 node browser-csp.mjs (Caddy serves marketing).
// No dependencies: drives Chrome over the DevTools protocol with Node's built-in WebSocket.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loginTrader, state } from "./lib/stack.mjs";

const CHROME = process.env.CHROME_BIN ?? "/usr/bin/google-chrome";
const PORT = Number(process.env.CDP_PORT ?? 9333);
const MARKETING = process.env.MARKETING_URL ?? "http://127.0.0.1:4174";
const SETTLE_MS = Number(process.env.CSP_SETTLE_MS ?? 2500);

const routes = {
  trader: ["/", "/login", "/register", "/forgot-password", "/verify-email", "/missing-page"],
  traderAuthenticated: [
    "/app",
    "/app/trading",
    "/app/challenges",
    "/app/subscriptions",
    "/app/analytics",
    "/app/kyc",
    "/app/funded",
    "/app/payouts",
    "/app/competitions",
    "/app/profile/security",
  ],
  // Admin/Support sign-in needs TOTP enrolment (no suite helper yet): signed-out shell + routes.
  admin: ["/", "/login", "/invitation", "/traders"],
  support: ["/", "/login", "/tickets"],
  marketing: ["/", "/about", "/platform", "/evaluation", "/contact", "/terms", "/missing-page"],
};

function cdpSession(url) {
  const socket = new WebSocket(url);
  let next = 0;
  const pending = new Map();
  const listeners = [];
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.id !== undefined) {
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) waiter?.reject(new Error(`${message.error.message}`));
      else waiter?.resolve(message.result);
    } else for (const listener of listeners) listener(message);
  });
  const opened = new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  return {
    opened,
    /** Adds a listener for CDP events and returns a function that removes it. */
    on(listener) {
      listeners.push(listener);
      return () => listeners.splice(listeners.indexOf(listener), 1);
    },
    send(method, params = {}, sessionId) {
      const id = ++next;
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
    },
    close: () => socket.close(),
  };
}

async function waitForChrome() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      return (await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json())
        .webSocketDebuggerUrl;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error("Chrome did not expose the DevTools endpoint");
}

/** Records CSP violations from the page itself (securitypolicyviolation) and the browser log. */
const RECORDER = `window.__cspViolations = [];
document.addEventListener("securitypolicyviolation", (event) => {
  window.__cspViolations.push(event.violatedDirective + " blocked " + (event.blockedURI || "inline"));
});`;

async function checkRoute(browser, url, cookies = []) {
  const { targetId } = await browser.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await browser.send("Target.attachToTarget", { targetId, flatten: true });
  const problems = [];
  const off = browser.on((message) => {
    if (message.sessionId !== sessionId) return;
    if (message.method === "Log.entryAdded") {
      const { entry } = message.params;
      if (entry.level === "error" && /Content Security Policy|Refused to/i.test(entry.text))
        problems.push(`CSP log: ${entry.text}`);
    }
    if (message.method === "Runtime.exceptionThrown")
      problems.push(
        `exception: ${message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text}`,
      );
    if (message.method === "Network.loadingFailed" && !message.params.canceled)
      problems.push(
        `request failed: ${message.params.errorText} ${message.params.blockedReason ?? ""}`.trim(),
      );
  });
  for (const domain of ["Page", "Runtime", "Log", "Network"])
    await browser.send(`${domain}.enable`, {}, sessionId);
  if (cookies.length > 0) await browser.send("Network.setCookies", { cookies }, sessionId);
  await browser.send("Page.addScriptToEvaluateOnNewDocument", { source: RECORDER }, sessionId);
  await browser.send("Page.navigate", { url }, sessionId);
  await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
  const { result } = await browser.send(
    "Runtime.evaluate",
    {
      expression: `JSON.stringify({ violations: window.__cspViolations ?? [], path: location.pathname, root: document.getElementById("root")?.childElementCount ?? 0 })`,
      returnByValue: true,
    },
    sessionId,
  );
  const page = JSON.parse(result.value);
  for (const violation of page.violations) problems.push(`CSP event: ${violation}`);
  if (page.root === 0) problems.push("app did not render into #root");
  off();
  await browser.send("Target.closeTarget", { targetId });
  return { url, landed: page.path, problems: [...new Set(problems)] };
}

function browserCookies(trader) {
  const origin = new URL(state.origins.trader);
  return [...trader.client.cookies.entries()].map(([name, value]) => ({
    name,
    value,
    domain: origin.hostname,
    path: "/",
  }));
}

// A browser left on the port would be reused with its cache and give stale results.
if (
  await fetch(`http://127.0.0.1:${PORT}/json/version`).then(
    () => true,
    () => false,
  )
)
  throw new Error(`DevTools port ${PORT} is already in use; stop that browser first`);
const profile = mkdtempSync(join(tmpdir(), "prop-venturas-csp-"));
// google-chrome is a wrapper script: run it as its own process group so the browser and its
// helpers can be stopped together.
const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--host-resolver-rules=MAP *.localhost 127.0.0.1",
    "about:blank",
  ],
  { stdio: "ignore", detached: true },
);
let failures = 0;
try {
  const browser = cdpSession(await waitForChrome());
  await browser.opened;
  const trader = await loginTrader();
  const plan = [
    ...routes.trader.map((path) => ["trader", `${state.origins.trader}${path}`, []]),
    ...routes.traderAuthenticated.map((path) => [
      "trader (signed in)",
      `${state.origins.trader}${path}`,
      browserCookies(trader),
    ]),
    ...routes.admin.map((path) => ["admin", `${state.origins.admin}${path}`, []]),
    ...routes.support.map((path) => ["support", `${state.origins.support}${path}`, []]),
    ...routes.marketing.map((path) => ["marketing", `${MARKETING}${path}`, []]),
  ];
  for (const [app, url, cookies] of plan) {
    const outcome = await checkRoute(browser, url, cookies);
    const status = outcome.problems.length === 0 ? "OK  " : "FAIL";
    if (outcome.problems.length > 0) failures += 1;
    console.log(`${status} ${app.padEnd(18)} ${url} -> ${outcome.landed}`);
    for (const problem of outcome.problems) console.log(`       ${problem}`);
  }
  console.log(`\n${plan.length - failures}/${plan.length} routes with zero CSP violations`);
  browser.close();
} finally {
  // Chrome keeps writing its profile until every process exits; remove it only afterwards.
  try {
    process.kill(-chrome.pid, "SIGTERM");
  } catch {
    // The group has already exited.
  }
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      process.kill(-chrome.pid, 0);
      await new Promise((resolve) => setTimeout(resolve, 100));
    } catch {
      break;
    }
  }
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
process.exitCode = failures === 0 ? 0 : 1;
