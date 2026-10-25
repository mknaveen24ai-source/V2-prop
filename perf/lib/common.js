// Shared k6 helpers. Every request is tagged with `name` so thresholds and the summary are per endpoint.
import http from "k6/http";
import { check } from "k6";

export const API = __ENV.API_URL || "http://127.0.0.1:14000";
export const ORIGIN = __ENV.ORIGIN || "http://trader.localhost:18080";
export const ADMIN_ORIGIN = __ENV.ADMIN_ORIGIN || "http://admin.localhost:18081";
// The same SEED_PASSWORD the seed was run with; never a repository default.
export const PASSWORD = __ENV.SEED_PASSWORD;
if (!PASSWORD) throw new Error("Set SEED_PASSWORD to the password the seed used");
export const USERS = Number(__ENV.SEED_USERS || 10000);

export const seedEmail = (n) => `seed-${String(n).padStart(6, "0")}@seed.propventuras.test`;
// Idempotency keys only need to be unique per request.
export const uuid = () =>
  "xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx".replace(/x/g, () =>
    Math.floor(Math.random() * 16).toString(16),
  );

function csrf() {
  const jar = http.cookieJar().cookiesForURL(API);
  return (jar.pf_csrf || [])[0] || "";
}

export function headers(extra = {}, origin = ORIGIN) {
  return { "content-type": "application/json", origin, "x-csrf-token": csrf(), ...extra };
}

/** Expected non-2xx outcomes (business refusals) are not counted as failed requests. */
export const expect = (...codes) => http.expectedStatuses({ min: 200, max: 299 }, ...codes);

export function login(n) {
  const response = http.post(
    `${API}/api/v1/auth/login`,
    JSON.stringify({ email: seedEmail(n), password: PASSWORD }),
    { headers: { "content-type": "application/json", origin: ORIGIN }, tags: { name: "login" } },
  );
  check(response, { "login 2xx": (r) => r.status === 200 || r.status === 201 });
  return response;
}

export function get(path, name, params = {}) {
  return http.get(`${API}${path}`, { headers: { origin: ORIGIN }, tags: { name }, ...params });
}

export function post(path, body, name, params = {}) {
  return http.post(`${API}${path}`, JSON.stringify(body), {
    headers: headers(params.headers || {}),
    tags: { name },
    responseCallback: params.responseCallback,
  });
}

/** p95 < 300 ms and < 1 % errors per endpoint, the audit's API targets (AUDIT §3b). */
export function endpointThresholds(names, p95 = 300, p99 = 800) {
  const thresholds = { http_req_failed: ["rate<0.01"] };
  for (const name of names) {
    thresholds[`http_req_duration{name:${name}}`] = [`p(95)<${p95}`, `p(99)<${p99}`];
    thresholds[`http_req_failed{name:${name}}`] = ["rate<0.01"];
  }
  return thresholds;
}
