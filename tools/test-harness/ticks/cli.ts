// Prints a deterministic tick stream as NDJSON.
// APP_ENV=test pnpm --filter @propfirm/test-harness ticks -- --scenario spike --symbols EURUSD \
//   --target EURUSD=1.06000 --steps 200 --seed 7
import { parseArgs } from "node:util";
import {
  DEFAULT_HARNESS_SYMBOLS,
  iterateTicks,
  TICK_SCENARIOS,
  type HarnessSymbol,
  type TickScenario,
} from "./index.js";

const { values } = parseArgs({
  options: {
    seed: { type: "string", default: "1" },
    scenario: { type: "string", default: "steady" },
    symbols: { type: "string", default: "EURUSD" },
    steps: { type: "string", default: "100" },
    "interval-ms": { type: "string", default: "250" },
    start: { type: "string", default: "2026-01-05T08:00:00.000Z" },
    target: { type: "string" },
    "max-step-bps": { type: "string" },
  },
});

if (!(TICK_SCENARIOS as readonly string[]).includes(values.scenario))
  throw new TypeError(`--scenario must be one of ${TICK_SCENARIOS.join(", ")}`);

// SYMBOL or SYMBOL=bid:spread
const symbols: HarnessSymbol[] = values.symbols.split(",").map((spec) => {
  const [symbol = "", quote] = spec.split("=");
  if (quote) {
    const [bid = "", spread = ""] = quote.split(":");
    return { symbol, bid, spread };
  }
  const known = DEFAULT_HARNESS_SYMBOLS[symbol];
  if (!known) throw new TypeError(`No default quote for ${symbol}; pass ${symbol}=bid:spread`);
  return known;
});
const [targetSymbol, targetBid] = values.target?.split("=") ?? [];

for (const tick of iterateTicks({
  seed: Number(values.seed),
  scenario: values.scenario as TickScenario,
  symbols,
  steps: Number(values.steps),
  intervalMs: Number(values["interval-ms"]),
  startTime: values.start,
  ...(targetSymbol && targetBid ? { target: { symbol: targetSymbol, bid: targetBid } } : {}),
  ...(values["max-step-bps"] ? { maxStepBps: Number(values["max-step-bps"]) } : {}),
}))
  process.stdout.write(`${JSON.stringify(tick)}\n`);
