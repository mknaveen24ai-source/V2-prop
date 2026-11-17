// Trader API journey on the seeded stack. PROFILE selects the Phase 02 shape:
//   load   500 VUs for 10 min (AUDIT §3b targets per endpoint)
//   stress arrival rate ramps until the error budget breaks, then aborts
//   spike  0 → 5× the load peak in 30 s, then recovery
//   soak   moderate constant load for SOAK_MINUTES (default 30)
// docker run --rm --network host -v "$PWD/perf:/perf" -e SEED_PASSWORD=… -e PROFILE=load \
//   grafana/k6:0.57.0 run /perf/api-load.js
import http from "k6/http";
import { check, sleep } from "k6";
import exec from "k6/execution";
import { API, USERS, endpointThresholds, expect, get, login, post, uuid } from "./lib/common.js";

const PROFILE = __ENV.PROFILE || "load";
const PEAK_VUS = Number(__ENV.PEAK_VUS || 500);
const ENDPOINTS = [
  "login",
  "refresh",
  "dashboard",
  "accounts",
  "trade-history",
  "competitions",
  "checkout",
  "webhook",
  "payout-eligibility",
  "payout-request",
];

const PROFILES = {
  load: {
    executor: "ramping-vus",
    stages: [
      { duration: "1m", target: PEAK_VUS },
      { duration: "10m", target: PEAK_VUS },
      { duration: "30s", target: 0 },
    ],
  },
  stress: {
    executor: "ramping-arrival-rate",
    startRate: 50,
    timeUnit: "1s",
    preAllocatedVUs: 500,
    maxVUs: 4000,
    stages: [
      { duration: "2m", target: 200 },
      { duration: "2m", target: 400 },
      { duration: "2m", target: 800 },
      { duration: "2m", target: 1600 },
      { duration: "2m", target: 3200 },
    ],
  },
  spike: {
    executor: "ramping-vus",
    stages: [
      { duration: "30s", target: PEAK_VUS * 5 },
      { duration: "1m", target: PEAK_VUS * 5 },
      { duration: "10s", target: PEAK_VUS / 5 },
      { duration: "2m", target: PEAK_VUS / 5 },
      { duration: "10s", target: 0 },
    ],
  },
  soak: {
    executor: "constant-vus",
    vus: Number(__ENV.SOAK_VUS || 150),
    duration: `${Number(__ENV.SOAK_MINUTES || 30)}m`,
  },
};

const thresholds = endpointThresholds(ENDPOINTS);
// Stress exists to find the breaking point: stop once errors pass 5 %.
if (PROFILE === "stress")
  thresholds.http_req_failed = [
    { threshold: "rate<0.05", abortOnFail: true, delayAbortEval: "30s" },
  ];

export const options = {
  scenarios: { [PROFILE]: { ...PROFILES[PROFILE], gracefulStop: "30s" } },
  thresholds,
  summaryTrendStats: ["avg", "med", "p(90)", "p(95)", "p(99)", "max"],
  // Each VU is one trader with its own cookie jar.
  noCookiesReset: true,
};

// Business refusals are correct answers, not failures.
const REFUSALS = expect(400, 403, 404, 409, 422);
const FORGED_WEBHOOK = expect(401);
const state = {};

function data(response) {
  try {
    return response.json("data");
  } catch {
    return undefined;
  }
}

function signIn() {
  // Spread VUs across the seeded population; one user per VU keeps login rate limits per email.
  const n = ((exec.vu.idInTest * 7919) % USERS) + 1;
  const response = login(n);
  state.ready = response.status === 200 || response.status === 201;
  if (!state.ready) return;
  const accounts = data(get("/api/v1/trading/accounts", "accounts"));
  const list = Array.isArray(accounts) ? accounts : (accounts && accounts.accounts) || [];
  state.account = list.length ? list[0].publicAccountId : undefined;
  const funded = data(get("/api/v1/funded", "accounts"));
  const fundedList = Array.isArray(funded) ? funded : (funded && funded.items) || [];
  state.funded = fundedList.length ? fundedList[0].fundedAccountId || fundedList[0].id : undefined;
  const products = data(get("/api/v1/challenge-products", "accounts"));
  const productList = Array.isArray(products) ? products : (products && products.items) || [];
  state.product = productList.length ? productList[0].id : undefined;
  state.iteration = 0;
}

export default function () {
  if (!state.ready) signIn();
  if (!state.ready) return sleep(1);
  state.iteration++;

  check(get("/api/v1/billing/dashboard", "dashboard"), {
    "dashboard 200": (r) => r.status === 200,
  });
  if (state.account) {
    const offset = (state.iteration % 10) * 50;
    check(
      get(
        `/api/v1/trading/accounts/${state.account}/trade-history?limit=50&offset=${offset}`,
        "trade-history",
      ),
      { "trade-history 200": (r) => r.status === 200 },
    );
  }
  check(get("/api/v1/competitions", "competitions"), {
    "competitions 200": (r) => r.status === 200,
  });
  check(get("/api/v1/payouts/eligibility", "payout-eligibility", { responseCallback: REFUSALS }), {
    "payout-eligibility answered": (r) => r.status < 500,
  });

  // Mutations at realistic, lower frequencies.
  if (state.iteration % 5 === 0)
    check(post("/api/v1/auth/refresh", {}, "refresh", { responseCallback: REFUSALS }), {
      "refresh answered": (r) => r.status < 500,
    });
  if (state.iteration % 10 === 0 && state.product)
    check(
      post(
        "/api/v1/billing/subscriptions",
        { productId: state.product, weeks: 1, acceptCheckoutPolicies: true },
        "checkout",
        {
          headers: { "idempotency-key": uuid() },
          responseCallback: REFUSALS,
        },
      ),
      { "checkout answered": (r) => r.status < 500 },
    );
  if (state.iteration % 10 === 5)
    // A forged NOWPayments IPN walks the full signature path and is refused (401); one User-Agent per VU.
    check(
      http.post(
        `${API}/api/v1/webhooks/payments/nowpayments`,
        JSON.stringify({ payment_id: 1, order_id: uuid(), payment_status: "finished" }),
        {
          headers: {
            "content-type": "application/json",
            "x-nowpayments-sig": "0".repeat(128),
            "user-agent": `k6-perf/${exec.vu.idInTest}`,
          },
          tags: { name: "webhook" },
          responseCallback: FORGED_WEBHOOK,
        },
      ),
      { "webhook refused": (r) => r.status === 401 },
    );
  if (state.iteration % 20 === 0 && state.funded)
    // Password re-entry (Argon2id) then policy checks; refusals are expected for most accounts.
    check(
      post(
        "/api/v1/payouts",
        {
          fundedAccountId: state.funded,
          requestedAmount: "1.00000000",
          password: __ENV.SEED_PASSWORD,
          destination: {
            asset: "USDT",
            network: "TRC20",
            wallet: "TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7",
            confirmWallet: "TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7",
          },
        },
        "payout-request",
        {
          headers: { "idempotency-key": uuid() },
          responseCallback: expect(400, 403, 404, 409, 422, 429),
        },
      ),
      { "payout-request answered": (r) => r.status < 500 },
    );
  sleep(Number(__ENV.THINK_SECONDS || 1));
}
