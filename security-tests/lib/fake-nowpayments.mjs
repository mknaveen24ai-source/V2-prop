// Local stand-in for the NOWPayments HTTP API so the real NowPaymentsProvider path can be exercised
// without any network call or real payment. State lives in memory; nothing here is a real secret.
//
// Provider surface: POST /v1/invoice, GET /v1/payment/:id, POST /v1/auth, GET /v1/merchant/coins,
// GET /v1/payment/?invoiceId=... (JWT listing). Control surface (tests only, no auth):
//   GET  /__invoices        every invoice created
//   GET  /__payments        every payment record
//   POST /__payments        create or update a payment record (see `paymentFor`)
//   POST /__coins           replace the merchant coin list: { currencies: [...] }
//   POST /__reset           clear invoices and payments
import { createServer } from "node:http";

const port = Number(process.env.FAKE_NOWPAYMENTS_PORT ?? 14200);
const apiKey = process.env.FAKE_NOWPAYMENTS_API_KEY ?? "";
const authEmail = process.env.FAKE_NOWPAYMENTS_AUTH_EMAIL ?? "";
const authPassword = process.env.FAKE_NOWPAYMENTS_AUTH_PASSWORD ?? "";
const jwt = `fake-jwt-${process.pid}`;
const invoices = new Map();
const payments = new Map();
let coins = (process.env.FAKE_NOWPAYMENTS_COINS ?? "btc,usdttrc20").split(",").filter(Boolean);
let counter = 0;

const send = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
const failure = (res, status, code, message) =>
  send(res, status, { status: false, statusCode: status, code, message });

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });

/**
 * A payment record for an invoice. Amounts are exact strings (never JS number math). Defaults
 * model a fully paid, finished payment of 0.00100000 BTC; overrides produce the scenarios:
 * underpaid-finished (`actually_paid` below `pay_amount` with status finished), partially_paid,
 * duplicate (a second record for one invoice) and child payments (`parent_payment_id`).
 */
function paymentFor(input) {
  const invoice = [...invoices.values()].find(
    (candidate) => candidate.id === input.invoice_id || candidate.order_id === input.order_id,
  );
  const id = String(input.payment_id ?? `${5_000_000_000 + ++counter}`);
  const existing = payments.get(id) ?? {};
  const now = new Date().toISOString();
  const record = {
    payment_id: id,
    payment_status: "finished",
    invoice_id: invoice?.id ?? null,
    order_id: invoice?.order_id ?? input.order_id ?? "unknown",
    price_amount: invoice?.price_amount ?? "0",
    price_currency: "usd",
    pay_currency: "btc",
    network: "btc",
    pay_amount: "0.00100000",
    actually_paid: "0.00100000",
    outcome_amount: "0.00099000",
    outcome_currency: "btc",
    actually_paid_at_fiat: null,
    parent_payment_id: null,
    origin_type: null,
    created_at: now,
    updated_at: now,
    ...existing,
    ...input,
  };
  record.payment_id = id;
  record.updated_at = now;
  payments.set(id, record);
  return record;
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
  const method = req.method ?? "GET";

  if (url.pathname === "/__invoices") return send(res, 200, [...invoices.values()]);
  if (url.pathname === "/__payments" && method === "GET")
    return send(res, 200, [...payments.values()]);
  if (url.pathname === "/__payments" && method === "POST") {
    try {
      return send(res, 200, paymentFor(JSON.parse(await readBody(req))));
    } catch {
      return failure(res, 400, "BAD_REQUEST", "invalid control body");
    }
  }
  if (url.pathname === "/__coins" && method === "POST") {
    try {
      const parsed = JSON.parse(await readBody(req));
      coins = Array.isArray(parsed.currencies) ? parsed.currencies.map(String) : coins;
      return send(res, 200, { currencies: coins });
    } catch {
      return failure(res, 400, "BAD_REQUEST", "invalid control body");
    }
  }
  if (url.pathname === "/__reset" && method === "POST") {
    invoices.clear();
    payments.clear();
    return send(res, 200, { ok: true });
  }

  if (url.pathname === "/v1/auth" && method === "POST") {
    try {
      const body = JSON.parse(await readBody(req));
      if (authEmail === "" || body.email !== authEmail || body.password !== authPassword)
        return failure(res, 401, "AUTH_REQUIRED", "invalid credentials");
      return send(res, 200, { token: jwt });
    } catch {
      return failure(res, 400, "BAD_REQUEST", "invalid body");
    }
  }

  // Listing uses the JWT bearer; everything else uses the API key header.
  const listing = url.pathname === "/v1/payment/" || url.pathname === "/v1/payment";
  if (listing) {
    if (req.headers.authorization !== `Bearer ${jwt}`)
      return failure(res, 401, "AUTH_REQUIRED", "bearer token required");
    const invoiceId = url.searchParams.get("invoiceId") ?? url.searchParams.get("invoiceid");
    const data = [...payments.values()].filter(
      (payment) => invoiceId === null || payment.invoice_id === invoiceId,
    );
    return send(res, 200, { data, limit: 500, page: 0, pagesCount: 1, total: data.length });
  }

  if (req.headers["x-api-key"] !== apiKey)
    return failure(res, 401, "INVALID_API_KEY", "Invalid api key");

  if (url.pathname === "/v1/merchant/coins" && method === "GET")
    return send(res, 200, { currencies: coins });

  if (url.pathname === "/v1/invoice" && method === "POST") {
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      return failure(res, 400, "BAD_REQUEST", "invalid body");
    }
    const id = `${4_000_000_000 + ++counter}`;
    const invoice = {
      id,
      order_id: body.order_id,
      order_description: body.order_description ?? null,
      // The client writes the exact USD token; the fake echoes it as a string.
      price_amount: String(body.price_amount),
      price_currency: body.price_currency,
      ipn_callback_url: body.ipn_callback_url ?? null,
      success_url: body.success_url ?? null,
      cancel_url: body.cancel_url ?? null,
      // The real provider's hosted page shape. The client accepts only https on nowpayments.io or
      // a subdomain (NP-FIX M2); any other host leaves the intent CREATE_UNKNOWN and unbound.
      invoice_url: `https://nowpayments.io/payment/?iid=${id}`,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    invoices.set(id, invoice);
    return send(res, 200, invoice);
  }

  const payment = /^\/v1\/payment\/([^/]+)$/.exec(url.pathname);
  if (payment && method === "GET") {
    const record = payments.get(decodeURIComponent(payment[1]));
    return record ? send(res, 200, record) : failure(res, 404, "NOT_FOUND", "Payment not found");
  }
  failure(res, 404, "NOT_FOUND", "not found");
}).listen(port, "127.0.0.1");
