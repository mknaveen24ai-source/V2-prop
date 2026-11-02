// WebSocket fan-out: SOCKETS traders (100 / 1000 / 5000) authenticate through Caddy and subscribe
// to one symbol while a ticker posts harness ticks to the Engine (MARKET_DATA_HARNESS_INGEST).
// Delivery latency = client receive time − Engine stamp, corrected by the stack's CLOCK_OFFSET_MS.
// docker run --rm --network host -v "$PWD/perf:/perf" -e SEED_PASSWORD=… -e SOCKETS=1000 \
//   -e INTERNAL_SECRET=… -e CLOCK_OFFSET_MS=… grafana/k6:0.57.0 run /perf/ws-fanout.js
import http from "k6/http";
import ws from "k6/ws";
import { check, sleep } from "k6";
import exec from "k6/execution";
import { Counter, Trend } from "k6/metrics";
import { ORIGIN, USERS, login, post } from "./lib/common.js";

const SOCKETS = Number(__ENV.SOCKETS || 100);
const CONNECT_SECONDS = Number(__ENV.CONNECT_SECONDS || Math.max(30, Math.ceil(SOCKETS / 40)));
const HOLD_SECONDS = Number(__ENV.HOLD_SECONDS || 60);
const TICK_MS = Number(__ENV.TICK_MS || 250);
const SYMBOL = __ENV.SYMBOL || "EURUSD";
const OFFSET = Number(__ENV.CLOCK_OFFSET_MS || 0);
const WS_URL = (__ENV.WS_URL || "ws://127.0.0.1:18080") + "/realtime";
const ENGINE = __ENV.ENGINE_URL || "http://127.0.0.1:14100";

const delivery = new Trend("ws_quote_delivery_ms", true);
const quotes = new Counter("ws_quotes_received");
const ticksSent = new Counter("ws_ticks_sent");
const authenticated = new Counter("ws_authenticated");
const failedSockets = new Counter("ws_failed_sockets");
// R-08: a socket the Engine/API closes before the script's own scheduled close (for example the
// 4401 session re-validation failure that once ended every socket at ~7.5 s).
const unexpectedCloses = new Counter("ws_unexpected_closes");

export const options = {
  scenarios: {
    sockets: {
      executor: "per-vu-iterations",
      vus: SOCKETS,
      iterations: 1,
      maxDuration: `${CONNECT_SECONDS + HOLD_SECONDS + 60}s`,
      exec: "socket",
    },
    ticker: {
      executor: "constant-vus",
      vus: 1,
      startTime: `${CONNECT_SECONDS}s`,
      duration: `${HOLD_SECONDS}s`,
      exec: "ticker",
    },
  },
  thresholds: {
    ws_quote_delivery_ms: ["p(95)<250", "p(99)<1000"],
    ws_failed_sockets: ["count<1"],
    ws_unexpected_closes: ["count<1"],
  },
  summaryTrendStats: ["avg", "med", "p(90)", "p(95)", "p(99)", "max"],
};

export function socket() {
  // Stagger connects across the connect window so logins are not one burst.
  const vu = exec.vu.idInTest;
  sleep(((vu - 1) / SOCKETS) * (CONNECT_SECONDS - 5));
  const n = ((vu * 7919) % USERS) + 1;
  if (login(n).status >= 300) return failedSockets.add(1);
  const ticket = post("/api/v1/realtime/ticket", {}, "realtime-ticket");
  const token = ticket.status === 200 ? ticket.json("data.ticket") : undefined;
  if (!token) return failedSockets.add(1);
  const closeAt = (CONNECT_SECONDS + HOLD_SECONDS) * 1000 - (Date.now() - exec.scenario.startTime);
  let scriptedClose = false;
  const response = ws.connect(WS_URL, { headers: { Origin: ORIGIN } }, (s) => {
    s.on("open", () => s.send(JSON.stringify({ v: 1, type: "AUTH", token })));
    s.on("message", (raw) => {
      const frame = JSON.parse(raw);
      if (frame.type === "AUTH_OK") {
        authenticated.add(1);
        s.send(JSON.stringify({ v: 1, type: "SUBSCRIBE", symbols: [SYMBOL] }));
      } else if (frame.type === "QUOTE" && frame.quote.providerTimestamp) {
        quotes.add(1);
        delivery.add(Date.now() + OFFSET - Date.parse(frame.quote.providerTimestamp));
      }
    });
    s.on("error", () => failedSockets.add(1));
    s.on("close", () => {
      if (!scriptedClose) unexpectedCloses.add(1);
    });
    s.setTimeout(
      () => {
        scriptedClose = true;
        s.close();
      },
      Math.max(1000, closeAt),
    );
  });
  check(response, { "upgraded 101": (r) => r && r.status === 101 }) || failedSockets.add(1);
}

let step = 0;
export function ticker() {
  // A gentle walk well inside the Engine's spread and jump limits.
  step++;
  const bid = (1.08 + (step % 20) * 0.00001).toFixed(5);
  const ask = (Number(bid) + 0.0001).toFixed(5);
  const response = http.post(
    `${ENGINE}/internal/v1/harness/ticks`,
    JSON.stringify({ ticks: [{ symbol: SYMBOL, bid, ask }] }),
    {
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${__ENV.INTERNAL_SECRET}`,
      },
      tags: { name: "harness-tick" },
    },
  );
  if (response.status === 200) ticksSent.add(1);
  sleep(TICK_MS / 1000);
}
