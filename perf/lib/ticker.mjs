// Background market data for perf runs: every symbol ticks once per INTERVAL_MS with a ±1 bp walk,
// the way a live feed keeps the Engine READY. Needs MARKET_DATA_HARNESS_INGEST on the Engine.
//   node perf/lib/ticker.mjs [--interval-ms 1000]
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    "interval-ms": { type: "string", default: "1000" },
    stack: { type: "string", default: "security-tests/.state/stack.json" },
  },
});
const stack = JSON.parse(readFileSync(values.stack, "utf8"));
const prices = {
  EURUSD: 1.08,
  GBPUSD: 1.27,
  USDJPY: 150.1,
  USDCHF: 0.88,
  AUDUSD: 0.66,
  USDCAD: 1.37,
  NZDUSD: 0.6,
  EURGBP: 0.85,
  EURJPY: 162.1,
  GBPJPY: 190.6,
  EURCHF: 0.95,
  EURCAD: 1.48,
  EURAUD: 1.64,
  GBPAUD: 1.93,
  GBPCAD: 1.74,
  GBPCHF: 1.12,
  AUDJPY: 99.1,
  AUDCAD: 0.9,
  CADJPY: 109.6,
  CHFJPY: 170.6,
  XAUUSD: 2400.5,
  XAGUSD: 28.4,
  US30: 39000,
  US500: 5200,
  NAS100: 18000,
  GER40: 18200,
  UK100: 8100,
  JP225: 38000,
  FRA40: 7500,
  AUS200: 7800,
};
const decimals = (price) => (price >= 1000 ? 2 : price >= 50 ? 3 : 5);

let sent = 0;
let failed = 0;
const send = async () => {
  const ticks = Object.entries(prices).map(([symbol, base]) => {
    const price = (prices[symbol] = base * (1 + (Math.random() - 0.5) * 0.0002));
    const places = decimals(price);
    return {
      symbol,
      bid: price.toFixed(places),
      ask: (price * 1.0001 + 10 ** -places).toFixed(places),
    };
  });
  try {
    const response = await fetch(`${stack.urls.engine}/internal/v1/harness/ticks`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${stack.secrets.internal}`,
      },
      body: JSON.stringify({ ticks }),
    });
    if (response.status === 200) sent += ticks.length;
    else failed++;
  } catch {
    failed++;
  }
};
setInterval(() => void send(), Number(values["interval-ms"]));
setInterval(
  () => console.log(JSON.stringify({ at: new Date().toISOString(), sent, failed })),
  60_000,
);
await send();
