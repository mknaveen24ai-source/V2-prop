// Local stand-in for the Plisio HTTP API so the real PlisioPaymentProvider path can be exercised
// without any network call or real payment. Invoices live in memory.
import { createServer } from "node:http";

const port = Number(process.env.FAKE_PLISIO_PORT ?? 14200);
const apiKey = process.env.FAKE_PLISIO_API_KEY ?? "";
const invoices = new Map();
let counter = 0;

const send = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
  if (url.pathname === "/__invoices") return send(res, 200, [...invoices.values()]);
  if (url.searchParams.get("api_key") !== apiKey) return send(res, 401, { status: "error" });
  const path = url.pathname.replace(/^\/api\/v1/, "");
  if (path === "/invoices/new") {
    const order = url.searchParams.get("order_number");
    const existing = [...invoices.values()].find(
      (invoice) => invoice.params.order_number === order,
    );
    const invoice = existing ?? {
      txn_id: `fake-${++counter}-${Date.now().toString(16)}`,
      status: "new",
      source_amount: url.searchParams.get("source_amount"),
      source_currency: url.searchParams.get("source_currency"),
      psys_cid: "BTC",
      currency: "BTC",
      invoice_total_sum: "0.00100000",
      params: {
        order_number: order,
        source_amount: url.searchParams.get("source_amount"),
        source_currency: url.searchParams.get("source_currency"),
      },
      expire_utc: Math.floor(Date.now() / 1000) + 3600,
    };
    invoices.set(invoice.txn_id, invoice);
    return send(res, 200, {
      status: "success",
      data: {
        txn_id: invoice.txn_id,
        invoice_url: `https://plisio.invalid/invoice/${invoice.txn_id}`,
        invoice_total_sum: invoice.invoice_total_sum,
        psys_cid: "BTC",
        expire_utc: invoice.expire_utc,
      },
    });
  }
  const operation = /^\/operations\/(.+)$/.exec(path);
  if (operation) {
    const invoice = invoices.get(decodeURIComponent(operation[1]));
    return invoice
      ? send(res, 200, { status: "success", data: { ...invoice, id: invoice.txn_id } })
      : send(res, 404, { status: "error" });
  }
  if (path === "/operations") {
    const search = url.searchParams.get("search");
    const found = [...invoices.values()]
      .filter((invoice) => invoice.params.order_number === search)
      .map((invoice) => ({ ...invoice, id: invoice.txn_id }));
    return send(res, 200, { status: "success", data: found });
  }
  if (path.startsWith("/currencies/"))
    return send(res, 200, {
      status: "success",
      data: [
        {
          cid: "BTC",
          name: "Bitcoin",
          hidden: 0,
          maintenance: false,
          min_sum_in: "0.0001",
          precision: 8,
        },
      ],
    });
  send(res, 404, { status: "error" });
}).listen(port, "127.0.0.1");
