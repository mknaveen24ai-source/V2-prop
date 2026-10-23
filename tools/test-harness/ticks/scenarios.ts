import "./environment.js";

export const TICK_SCENARIOS = Object.freeze(["steady", "trend", "gap", "spike", "exact"] as const);
export type TickScenario = (typeof TICK_SCENARIOS)[number];

export interface HarnessSymbol {
  readonly symbol: string;
  readonly bid: string;
  readonly spread: string;
}

export interface TickPlan {
  readonly seed: number;
  readonly symbols: readonly HarnessSymbol[];
  readonly scenario: TickScenario;
  /** Ticks emitted per symbol. */
  readonly steps: number;
  readonly startTime: string;
  readonly intervalMs: number;
  /** Required for spike and exact: the bid that symbol must reach exactly. */
  readonly target?: { readonly symbol: string; readonly bid: string };
  readonly volatilityBps?: number;
  readonly trendBps?: number;
  readonly gapBps?: number;
  /** Largest single move; keep below the Engine's MARKET_DATA_MAX_JUMP_BPS (default 1000). */
  readonly maxStepBps?: number;
}

export interface HarnessTick {
  readonly symbol: string;
  readonly rawSymbol: string;
  readonly bid: string;
  readonly ask: string;
  readonly providerTimestamp: string;
  readonly receivedTimestamp: string;
  readonly marketState: "OPEN";
}

const DECIMAL = /^(?:0|[1-9]\d*)(?:\.(\d+))?$/;

function scaleOf(value: string, label: string): number {
  const match = DECIMAL.exec(value);
  if (!match) throw new TypeError(`${label} must be a non-negative decimal string: ${value}`);
  return match[1]?.length ?? 0;
}

// Prices are integers of 10^-scale so every emitted value is exact and reproducible.
function toUnits(value: string, scale: number): bigint {
  const [whole = "0", fraction = ""] = value.split(".");
  return BigInt(whole + fraction.padEnd(scale, "0"));
}

function format(units: bigint, scale: number): string {
  const digits = units.toString().padStart(scale + 1, "0");
  return scale === 0 ? digits : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Each symbol has its own stream, so adding a symbol never changes another symbol's series.
function symbolSeed(seed: number, symbol: string): number {
  let hash = 2166136261 ^ seed;
  for (const char of symbol) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return hash >>> 0;
}

function move(units: bigint, bps: number): bigint {
  // Truncate so a move never exceeds the requested basis points.
  return BigInt(Math.trunc((Number(units) * bps) / 10_000));
}

function validate(plan: TickPlan): void {
  if (!(TICK_SCENARIOS as readonly string[]).includes(plan.scenario))
    throw new TypeError(`Unknown scenario: ${plan.scenario}`);
  if (!Number.isSafeInteger(plan.steps) || plan.steps < 1)
    throw new RangeError("steps must be a positive integer");
  if (!Number.isSafeInteger(plan.intervalMs) || plan.intervalMs < 1)
    throw new RangeError("intervalMs must be a positive integer");
  if (Number.isNaN(Date.parse(plan.startTime))) throw new TypeError("startTime must be ISO-8601");
  if (plan.symbols.length === 0) throw new RangeError("at least one symbol is required");
  if (new Set(plan.symbols.map((s) => s.symbol)).size !== plan.symbols.length)
    throw new RangeError("symbols must be unique");
  const needsTarget = plan.scenario === "spike" || plan.scenario === "exact";
  if (needsTarget && !plan.target) throw new RangeError(`${plan.scenario} requires a target`);
  if (plan.target && !plan.symbols.some((s) => s.symbol === plan.target?.symbol))
    throw new RangeError(`target symbol ${plan.target.symbol} is not in symbols`);
  const maxStep = plan.maxStepBps ?? 500;
  if (!(maxStep > 0)) throw new RangeError("maxStepBps must be positive");
}

/** Deterministic tick stream ordered by step, then by symbol order. */
export function* iterateTicks(plan: TickPlan): Generator<HarnessTick> {
  validate(plan);
  const volatility = plan.volatilityBps ?? 2;
  const trend = plan.trendBps ?? 1;
  const gap = plan.gapBps ?? 300;
  const maxStep = plan.maxStepBps ?? 500;
  const mid = Math.floor(plan.steps / 2);
  const start = Date.parse(plan.startTime);
  const states = plan.symbols.map((entry) => {
    const target = plan.target?.symbol === entry.symbol ? plan.target.bid : undefined;
    const scale = Math.max(
      scaleOf(entry.bid, `${entry.symbol} bid`),
      scaleOf(entry.spread, `${entry.symbol} spread`),
      target === undefined ? 0 : scaleOf(target, "target bid"),
    );
    const initial = toUnits(entry.bid, scale);
    if (initial <= 0n) throw new RangeError(`${entry.symbol} bid must be positive`);
    return {
      entry,
      scale,
      initial,
      bid: initial,
      spread: toUnits(entry.spread, scale),
      target: target === undefined ? undefined : toUnits(target, scale),
      random: mulberry32(symbolSeed(plan.seed, entry.symbol)),
    };
  });

  for (let step = 0; step < plan.steps; step++) {
    const at = start + step * plan.intervalMs;
    for (const state of states) {
      if (step > 0) {
        const noise = state.random() * 2 - 1;
        if (plan.scenario === "exact" && state.target !== undefined) {
          const span = state.target - state.initial;
          const next =
            step >= mid ? state.target : state.initial + (span * BigInt(step)) / BigInt(mid);
          const delta = next > state.bid ? next - state.bid : state.bid - next;
          if (delta > (move(state.bid, maxStep) || 1n))
            throw new RangeError(
              `exact ramp exceeds maxStepBps; increase steps or move the target closer`,
            );
          state.bid = next;
        } else if (plan.scenario === "spike" && state.target !== undefined) {
          if (step < mid) state.bid += move(state.bid, volatility * noise);
          else {
            const limit = move(state.bid, maxStep) || 1n;
            const remaining = state.target - state.bid;
            if (remaining > limit) state.bid += limit;
            else if (-remaining > limit) state.bid -= limit;
            else state.bid = state.target;
          }
        } else if (plan.scenario === "trend")
          state.bid += move(state.bid, trend) + move(state.bid, (volatility * noise) / 2);
        else if (plan.scenario === "gap" && step === mid) state.bid += move(state.bid, gap);
        else state.bid += move(state.bid, volatility * noise);
        if (state.bid < 1n) state.bid = 1n;
      }
      yield Object.freeze({
        symbol: state.entry.symbol,
        rawSymbol: state.entry.symbol,
        bid: format(state.bid, state.scale),
        ask: format(state.bid + state.spread, state.scale),
        providerTimestamp: new Date(at).toISOString(),
        receivedTimestamp: new Date(at + 1).toISOString(),
        marketState: "OPEN" as const,
      });
    }
  }
}

export function generateTicks(plan: TickPlan): readonly HarnessTick[] {
  return Object.freeze([...iterateTicks(plan)]);
}

/** Default launch-like quotes for quick plans. */
export const DEFAULT_HARNESS_SYMBOLS: Readonly<Record<string, HarnessSymbol>> = Object.freeze({
  EURUSD: { symbol: "EURUSD", bid: "1.08000", spread: "0.00010" },
  GBPUSD: { symbol: "GBPUSD", bid: "1.27000", spread: "0.00012" },
  USDJPY: { symbol: "USDJPY", bid: "150.000", spread: "0.012" },
  XAUUSD: { symbol: "XAUUSD", bid: "2400.00", spread: "0.30" },
  US30: { symbol: "US30", bid: "39000.0", spread: "2.0" },
  NAS100: { symbol: "NAS100", bid: "18000.0", spread: "1.5" },
});
