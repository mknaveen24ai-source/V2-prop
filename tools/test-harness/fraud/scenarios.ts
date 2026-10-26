import { createHash } from "node:crypto";
import { DEFAULT_HARNESS_SYMBOLS, iterateTicks } from "../ticks/index.js";

/**
 * F-02 planted scenarios. A deterministic plan of users, trading accounts and opening executions
 * that the D-50 "Standard" rules (hedging: 60 s, size within 20%, 3+ matched pairs in 30 days;
 * copying: 10 s, size within 20%, 5+ matches) must flag, plus controls that sit just outside each
 * threshold and must not.
 * Prices come from the tick harness so the planted trades look like the rest of the harness data.
 */
export type ExpectedFlag = "OWN_ACCOUNT_HEDGING" | "CROSS_ACCOUNT_HEDGING" | "CROSS_ACCOUNT_COPY";

export interface PlantedUser {
  readonly label: string;
  readonly id: string;
}
export interface PlantedAccount {
  readonly label: string;
  readonly id: string;
  readonly userId: string;
}
export interface PlantedExecution {
  readonly accountId: string;
  readonly symbol: string;
  readonly side: "BUY" | "SELL";
  readonly volume: string;
  readonly price: string;
  readonly executedAt: Date;
  readonly executionType: "OPEN" | "CLOSE";
}
export interface ScenarioExpectation {
  readonly name: string;
  /** null: nothing may be flagged for these two accounts (a control). */
  readonly flag: ExpectedFlag | null;
  readonly accounts: readonly [string, string];
}
export interface ScenarioPlan {
  readonly users: readonly PlantedUser[];
  readonly accounts: readonly PlantedAccount[];
  readonly executions: readonly PlantedExecution[];
  readonly expectations: readonly ScenarioExpectation[];
}

export function deterministicUuid(seed: number, label: string): string {
  const hex = createHash("sha256").update(`fraud-harness:${seed}:${label}`).digest("hex");
  const variant = ((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(18, 20)}-${hex.slice(20, 32)}`;
}

interface PairSpec {
  readonly name: string;
  readonly flag: ExpectedFlag | null;
  readonly symbol: string;
  /** A's side and B's side for each matched trade, e.g. hedging = opposite sides. */
  readonly sides: readonly ["BUY" | "SELL", "BUY" | "SELL"];
  readonly volumes: readonly [string, string];
  /** Seconds between A's opening and B's opening, one entry per trade pair. */
  readonly gaps: readonly number[];
  /** True when both accounts belong to one user. */
  readonly sameUser?: boolean;
  /** Executions are CLOSE rows instead of OPEN rows (they must be ignored). */
  readonly closingOnly?: boolean;
  /** B trades another symbol than A (they must not pair). */
  readonly otherSymbolForB?: string;
}

export const SCENARIO_SPECS: readonly PairSpec[] = Object.freeze([
  {
    name: "own-account hedging: opposite sides, 40 s apart, 3 pairs",
    flag: "OWN_ACCOUNT_HEDGING",
    symbol: "EURUSD",
    sides: ["BUY", "SELL"],
    volumes: ["1.00", "1.00"],
    gaps: [40, 40, 40],
    sameUser: true,
  },
  {
    name: "cross-account hedging: opposite sides, under 60 s apart, size -18%, 3 pairs",
    flag: "CROSS_ACCOUNT_HEDGING",
    symbol: "GBPUSD",
    sides: ["SELL", "BUY"],
    volumes: ["1.00", "0.82"],
    gaps: [55, 50, 45],
  },
  {
    name: "copy trading: same side, a few seconds apart, same size, 6 pairs",
    flag: "CROSS_ACCOUNT_COPY",
    symbol: "XAUUSD",
    sides: ["BUY", "BUY"],
    volumes: ["0.50", "0.50"],
    gaps: [3, 4, 3, 5, 3, 4],
  },
  {
    name: "slow copier: same side, 9 s behind, size +10%, 5 pairs",
    flag: "CROSS_ACCOUNT_COPY",
    symbol: "USDJPY",
    sides: ["SELL", "SELL"],
    volumes: ["2.00", "2.20"],
    gaps: [9, 9, 8, 9, 9],
  },
  {
    name: "hedging boundaries are inclusive: exactly 60 s and exactly 20% smaller, 3 pairs",
    flag: "CROSS_ACCOUNT_HEDGING",
    symbol: "EURUSD",
    sides: ["BUY", "SELL"],
    volumes: ["1.00", "0.80"],
    gaps: [60, 60, 60],
  },
  {
    name: "copy boundaries are inclusive: exactly 10 s and exactly 20% smaller, 5 pairs",
    flag: "CROSS_ACCOUNT_COPY",
    symbol: "GBPUSD",
    sides: ["BUY", "BUY"],
    volumes: ["1.00", "0.80"],
    gaps: [10, 10, 10, 10, 10],
  },
  {
    name: "control: hedging 61 s apart (just outside the window), 4 pairs",
    flag: null,
    symbol: "US30",
    sides: ["BUY", "SELL"],
    volumes: ["1.00", "1.00"],
    gaps: [61, 61, 61, 61],
  },
  {
    name: "control: hedging 21% smaller (just outside the size tolerance), 4 pairs",
    flag: null,
    symbol: "XAUUSD",
    sides: ["BUY", "SELL"],
    volumes: ["1.00", "0.79"],
    gaps: [10, 10, 10, 10],
  },
  {
    name: "control: hedging, one pair short of the threshold (2 pairs)",
    flag: null,
    symbol: "EURUSD",
    sides: ["BUY", "SELL"],
    volumes: ["1.00", "1.00"],
    gaps: [5, 5],
  },
  {
    name: "control: copying, one pair short of the threshold (4 pairs)",
    flag: null,
    symbol: "NAS100",
    sides: ["SELL", "SELL"],
    volumes: ["1.00", "1.00"],
    gaps: [3, 3, 3, 3],
  },
  {
    name: "control: same side 11 s apart (outside the copy window), 8 pairs",
    flag: null,
    symbol: "US30",
    sides: ["BUY", "BUY"],
    volumes: ["1.00", "1.00"],
    gaps: [11, 11, 11, 11, 11, 11, 11, 11],
  },
  {
    name: "control: one user, two accounts, same direction (scaling in, not hedging)",
    flag: null,
    symbol: "USDJPY",
    sides: ["BUY", "BUY"],
    volumes: ["1.00", "1.00"],
    gaps: [5, 5, 5, 5, 5, 5],
    sameUser: true,
  },
  {
    name: "control: different symbols at the same moment",
    flag: null,
    symbol: "EURUSD",
    sides: ["BUY", "SELL"],
    volumes: ["1.00", "1.00"],
    gaps: [5, 5, 5, 5],
    otherSymbolForB: "GBPUSD",
  },
  {
    name: "control: closing executions are not openings",
    flag: null,
    symbol: "EURUSD",
    sides: ["BUY", "SELL"],
    volumes: ["1.00", "1.00"],
    gaps: [5, 5, 5, 5],
    closingOnly: true,
  },
]);

/** Trades of one scenario start this far apart, so a pair never matches a neighbour's trade. */
const TRADE_SPACING_SECONDS = 3_600;

function priceSeries(seed: number, symbol: string, steps: number): string[] {
  const quote = DEFAULT_HARNESS_SYMBOLS[symbol];
  if (quote === undefined) throw new TypeError(`No harness quote for ${symbol}`);
  const prices: string[] = [];
  for (const tick of iterateTicks({
    seed,
    scenario: "steady",
    symbols: [quote],
    steps,
    intervalMs: 250,
    startTime: "2026-01-05T08:00:00.000Z",
  }))
    prices.push(tick.bid);
  return prices;
}

export function buildScenarioPlan(seed: number, baseTime: Date): ScenarioPlan {
  const users: PlantedUser[] = [];
  const accounts: PlantedAccount[] = [];
  const executions: PlantedExecution[] = [];
  const expectations: ScenarioExpectation[] = [];
  const user = (label: string): PlantedUser => {
    const planted = { label, id: deterministicUuid(seed, `user:${label}`) };
    users.push(planted);
    return planted;
  };
  const account = (label: string, owner: PlantedUser): PlantedAccount => {
    const planted = { label, id: deterministicUuid(seed, `account:${label}`), userId: owner.id };
    accounts.push(planted);
    return planted;
  };

  SCENARIO_SPECS.forEach((spec, index) => {
    const ownerA = user(`s${index}-a`);
    const ownerB = spec.sameUser === true ? ownerA : user(`s${index}-b`);
    const accountA = account(`s${index}-account-a`, ownerA);
    const accountB = account(`s${index}-account-b`, ownerB);
    const symbolB = spec.otherSymbolForB ?? spec.symbol;
    const prices = priceSeries(seed + index, spec.symbol, spec.gaps.length * 2);
    const pricesB =
      symbolB === spec.symbol ? prices : priceSeries(seed + index, symbolB, spec.gaps.length * 2);
    const kind = spec.closingOnly === true ? "CLOSE" : "OPEN";
    // Each scenario owns a one-day slot, one trade per hour inside it.
    const slotStart = baseTime.getTime() + index * 86_400_000;
    spec.gaps.forEach((gap, trade) => {
      const openedA = new Date(slotStart + trade * TRADE_SPACING_SECONDS * 1_000);
      executions.push({
        accountId: accountA.id,
        symbol: spec.symbol,
        side: spec.sides[0],
        volume: spec.volumes[0],
        price: prices[trade * 2]!,
        executedAt: openedA,
        executionType: kind,
      });
      executions.push({
        accountId: accountB.id,
        symbol: symbolB,
        side: spec.sides[1],
        volume: spec.volumes[1],
        price: pricesB[trade * 2 + 1]!,
        executedAt: new Date(openedA.getTime() + gap * 1_000),
        executionType: kind,
      });
    });
    expectations.push({
      name: spec.name,
      flag: spec.flag,
      accounts: [accountA.id, accountB.id],
    });
  });
  return { users, accounts, executions, expectations };
}

/** The latest planted instant, so a scan can be run "now" with every trade in the past. */
export function planEnd(plan: ScenarioPlan): Date {
  return new Date(Math.max(...plan.executions.map((execution) => execution.executedAt.getTime())));
}
