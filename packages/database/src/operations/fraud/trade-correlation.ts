import { createHash } from "node:crypto";
import type { QueryResultRow } from "pg";
import { recordRiskFlag } from "../risk-flags.js";
import {
  CORRELATION_EVIDENCE_MAX_MATCHES,
  FRAUD_SCAN_OVERLAP_SECONDS,
  TRADE_CORRELATION_RULES,
  correlationRuleFor,
  type CorrelationFlagType,
  type CorrelationRule,
} from "./constants.js";
import type { FraudExecutor } from "./executor.js";
import { isStrongLink, pairLinkEdge } from "./identity-linkage.js";

/** Matched-pair rows read for one scan; a bot generating more is already far past the threshold. */
const MAX_MATCH_ROWS = 200_000;
/** Previously flagged trade pairs remembered per flag, so re-detection never repeats them. */
const COVERED_KEYS_MAX = 500;
const PAIR_BATCH = 200;

export interface CorrelationMatch {
  readonly executionA: string;
  readonly executionB: string;
  readonly symbol: string;
  readonly sideA: string;
  readonly sideB: string;
  readonly volumeA: string;
  readonly volumeB: string;
  readonly executedAtA: string;
  readonly executedAtB: string;
  readonly deltaSeconds: number;
  /** |a - b| / max(a, b), 6 decimal places. */
  readonly volumeDifference: string;
}

interface MatchRow extends QueryResultRow {
  readonly account_a: string;
  readonly account_b: string;
  readonly user_a: string;
  readonly user_b: string;
  readonly exec_a: string;
  readonly exec_b: string;
  readonly symbol: string;
  readonly side_a: string;
  readonly side_b: string;
  readonly volume_a: string;
  readonly volume_b: string;
  readonly at_a: Date;
  readonly at_b: Date;
  readonly delta_seconds: string;
  readonly volume_difference: string;
}

export interface CorrelationScanInput {
  /** Scan "now" (database time). The lookback window ends here. */
  readonly now: Date;
  /** Watermark of the previous successful scan; null scans the whole lookback window. */
  readonly previousWatermark: Date | null;
  /** Restrict to trades of these accounts (the synchronous pre-approval scan). */
  readonly accountIds?: readonly string[] | undefined;
}

export interface CorrelationScanResult {
  readonly candidatePairs: number;
  readonly matchesEvaluated: number;
  readonly flagsCreated: number;
  readonly flagsByType: Readonly<Record<CorrelationFlagType, number>>;
  readonly matchRowsTruncated: boolean;
}

/** Pure restatement of the D-50 size rule, kept identical to the SQL predicate. */
export function withinVolumeTolerance(
  a: string,
  b: string,
  rule: Pick<CorrelationRule, "volumeTolerance">,
): boolean {
  // Scaled integer arithmetic over decimal strings: exact, no floating point.
  const scale = (value: string): [bigint, number] => {
    const [whole = "0", fraction = ""] = value.split(".");
    return [BigInt(`${whole}${fraction}`), fraction.length];
  };
  const [x, xScale] = scale(a);
  const [y, yScale] = scale(b);
  const common = Math.max(xScale, yScale);
  const ax = x * 10n ** BigInt(common - xScale);
  const ay = y * 10n ** BigInt(common - yScale);
  const [tolerance, toleranceScale] = scale(rule.volumeTolerance);
  const difference = ax > ay ? ax - ay : ay - ax;
  const larger = ax > ay ? ax : ay;
  // difference <= tolerance * larger   <=>   difference * 10^s <= tolerance * larger
  return difference * 10n ** BigInt(toleranceScale) <= tolerance * larger;
}

/** Pure restatement of the D-50 time rule: inclusive at exactly `windowSeconds`. */
export function withinTimeWindow(
  a: Date,
  b: Date,
  rule: Pick<CorrelationRule, "windowSeconds">,
): boolean {
  return Math.abs(a.getTime() - b.getTime()) <= rule.windowSeconds * 1_000;
}

/** Opposite sides are hedging (60 s rule); the same side is copy trading (10 s rule). */
export function ruleForSides(sideA: string, sideB: string): CorrelationRule {
  return sideA !== sideB ? TRADE_CORRELATION_RULES.hedging : TRADE_CORRELATION_RULES.copy;
}

export function classifyCorrelation(
  userA: string,
  userB: string,
  sideA: string,
  sideB: string,
): CorrelationFlagType | null {
  const opposite = sideA !== sideB;
  if (userA === userB) return opposite ? "OWN_ACCOUNT_HEDGING" : null;
  return opposite ? "CROSS_ACCOUNT_HEDGING" : "CROSS_ACCOUNT_COPY";
}

/** Rule values are code constants spliced into the SQL text; refuse anything but plain numbers. */
function sqlSeconds(rule: CorrelationRule): string {
  if (!Number.isSafeInteger(rule.windowSeconds) || rule.windowSeconds < 1)
    throw new RangeError("Correlation window must be a whole number of seconds");
  return String(rule.windowSeconds);
}
function sqlTolerance(rule: CorrelationRule): string {
  if (!/^0\.\d{1,4}$/.test(rule.volumeTolerance))
    throw new RangeError("Correlation tolerance must be a decimal fraction");
  return rule.volumeTolerance;
}

/**
 * Predicate shared by all three queries. Opposite sides use the hedging rule and the same side the
 * copy rule. The BETWEEN on the wider window lets the (symbol, executed_at) index bound the join;
 * the CASE then applies each rule's own inclusive window and size tolerance.
 */
function matchPredicate(x: string, y: string, xUser: string, yUser: string) {
  const { hedging, copy } = TRADE_CORRELATION_RULES;
  const widest = Math.max(hedging.windowSeconds, copy.windowSeconds);
  return `${y}.symbol=${x}.symbol
    AND ${y}.executed_at BETWEEN ${x}.executed_at-make_interval(secs=>${widest}::double precision)
                            AND ${x}.executed_at+make_interval(secs=>${widest}::double precision)
    AND abs(extract(epoch FROM (${y}.executed_at-${x}.executed_at)))<=
        CASE WHEN ${x}.side<>${y}.side THEN ${sqlSeconds(hedging)} ELSE ${sqlSeconds(copy)} END
    AND abs(${x}.volume-${y}.volume)<=
        CASE WHEN ${x}.side<>${y}.side THEN ${sqlTolerance(hedging)} ELSE ${sqlTolerance(copy)} END::numeric
        *GREATEST(${x}.volume,${y}.volume)
    AND NOT (${xUser}.user_id=${yUser}.user_id AND ${x}.side=${y}.side)`;
}

/**
 * First scan over the whole lookback window: every execution is "new", so each unordered pair is
 * seen once (lower account id first) and can be required to reach the threshold already here. A
 * pair needs matched trades on BOTH accounts (the thinner side counts), so anything below that
 * can never become a flag in phase 2. Without this, a first scan over a large history would
 * carry every account pair that coincided once (millions) into phase 2.
 */
async function fullWindowCandidatePairs(
  executor: FraudExecutor,
  windowStart: Date,
  upper: Date,
): Promise<{ a: string; b: string }[]> {
  const result = await executor.query<{ account_a: string; account_b: string } & QueryResultRow>(
    `SELECT o.trading_account_id::text AS account_a,n.trading_account_id::text AS account_b
       FROM trade_executions n
       JOIN trading_accounts na ON na.id=n.trading_account_id
       JOIN trade_executions o ON o.execution_type='OPEN' AND o.trading_account_id<n.trading_account_id
        AND o.symbol=n.symbol AND o.executed_at>=$1 AND o.executed_at<=$2
       JOIN trading_accounts oa ON oa.id=o.trading_account_id
      WHERE n.execution_type='OPEN' AND n.executed_at>=$1 AND n.executed_at<=$2
        AND ${matchPredicate("n", "o", "na", "oa")}
      GROUP BY o.trading_account_id,n.trading_account_id
     HAVING LEAST(count(DISTINCT n.id) FILTER (WHERE n.side<>o.side),
                  count(DISTINCT o.id) FILTER (WHERE n.side<>o.side))>=$3
         OR LEAST(count(DISTINCT n.id) FILTER (WHERE n.side=o.side),
                  count(DISTINCT o.id) FILTER (WHERE n.side=o.side))>=$4`,
    [
      windowStart,
      upper,
      TRADE_CORRELATION_RULES.hedging.minMatchedPairs,
      TRADE_CORRELATION_RULES.copy.minMatchedPairs,
    ],
  );
  return result.rows.map((row) => ({ a: row.account_a, b: row.account_b }));
}

async function candidatePairs(
  executor: FraudExecutor,
  lower: Date,
  upper: Date,
  accountIds: readonly string[] | undefined,
  windowStart: Date,
): Promise<{ a: string; b: string }[]> {
  if (accountIds === undefined && lower.getTime() === windowStart.getTime())
    return fullWindowCandidatePairs(executor, windowStart, upper);
  const result = await executor.query<{ account_a: string; account_b: string } & QueryResultRow>(
    `SELECT DISTINCT LEAST(n.trading_account_id,o.trading_account_id)::text AS account_a,
                     GREATEST(n.trading_account_id,o.trading_account_id)::text AS account_b
       FROM trade_executions n
       JOIN trading_accounts na ON na.id=n.trading_account_id
       JOIN trade_executions o ON o.execution_type='OPEN' AND o.trading_account_id<>n.trading_account_id
        AND o.symbol=n.symbol
       JOIN trading_accounts oa ON oa.id=o.trading_account_id
      WHERE n.execution_type='OPEN' AND n.executed_at>=$1 AND n.executed_at<=$2
        AND ($3::uuid[] IS NULL OR n.trading_account_id=ANY($3::uuid[]))
        AND ${matchPredicate("n", "o", "na", "oa")}`,
    [lower, upper, accountIds === undefined ? null : [...accountIds]],
  );
  return result.rows.map((row) => ({ a: row.account_a, b: row.account_b }));
}

async function pairMatches(
  executor: FraudExecutor,
  pairs: readonly { a: string; b: string }[],
  windowStart: Date,
  upper: Date,
  limit: number,
): Promise<MatchRow[]> {
  const result = await executor.query<MatchRow>(
    `SELECT p.account_a::text,p.account_b::text,xa.user_id::text AS user_a,ya.user_id::text AS user_b,
            x.id::text AS exec_a,y.id::text AS exec_b,x.symbol,x.side AS side_a,y.side AS side_b,
            x.volume::text AS volume_a,y.volume::text AS volume_b,x.executed_at AS at_a,
            y.executed_at AS at_b,
            abs(extract(epoch FROM (x.executed_at-y.executed_at)))::text AS delta_seconds,
            round(abs(x.volume-y.volume)/GREATEST(x.volume,y.volume),6)::text AS volume_difference
       FROM unnest($1::uuid[],$2::uuid[]) AS p(account_a,account_b)
       JOIN trade_executions x ON x.trading_account_id=p.account_a AND x.execution_type='OPEN'
        AND x.executed_at>=$3 AND x.executed_at<=$4
       JOIN trading_accounts xa ON xa.id=p.account_a
       JOIN trading_accounts ya ON ya.id=p.account_b
       JOIN trade_executions y ON y.trading_account_id=p.account_b AND y.execution_type='OPEN'
        AND y.executed_at>=$3 AND y.executed_at<=$4
        AND ${matchPredicate("x", "y", "xa", "ya")}
      ORDER BY x.executed_at,x.id,y.id LIMIT $5`,
    [pairs.map((pair) => pair.a), pairs.map((pair) => pair.b), windowStart, upper, limit],
  );
  return result.rows;
}

function matchKey(match: Pick<CorrelationMatch, "executionA" | "executionB">): string {
  return `${match.executionA}:${match.executionB}`;
}

/** Distinct trades on the thinner side: one trade matched against many still counts once. */
function matchedPairCount(matches: readonly CorrelationMatch[]): number {
  return Math.min(
    new Set(matches.map((match) => match.executionA)).size,
    new Set(matches.map((match) => match.executionB)).size,
  );
}

async function coveredBy(
  executor: FraudExecutor,
  type: CorrelationFlagType,
  accountA: string,
  accountB: string,
): Promise<{ keys: Set<string>; truncatedThrough: Date | null }> {
  const prior = await executor.query<{ evidence: Record<string, unknown> } & QueryResultRow>(
    `SELECT evidence FROM risk_flags
      WHERE detector='TRADE_CORRELATION' AND flag_type=$1 AND trading_account_ids=ARRAY[$2,$3]::uuid[]`,
    [type, accountA, accountB],
  );
  const keys = new Set<string>();
  let truncatedThrough: Date | null = null;
  for (const row of prior.rows) {
    const covered = row.evidence["coveredMatchKeys"];
    if (Array.isArray(covered))
      for (const key of covered) if (typeof key === "string") keys.add(key);
    const through = row.evidence["coveredThrough"];
    if (row.evidence["coveredKeysTruncated"] === true && typeof through === "string") {
      const parsed = new Date(through);
      if (truncatedThrough === null || parsed > truncatedThrough) truncatedThrough = parsed;
    }
  }
  return { keys, truncatedThrough };
}

function digest(parts: readonly string[]): string {
  return createHash("sha256").update(parts.join(","), "utf8").digest("hex").slice(0, 32);
}

/**
 * F-02 / D-07 / D-50: finds account pairs whose opening executions repeatedly coincide.
 *
 * Phase 1 uses the (symbol, executed_at) index to find, among executions inside the incremental
 * range, every counterpart on another account that matches the time and size rule (candidate
 * pairs only). Phase 2 re-reads each candidate pair's whole lookback window, so matches found in
 * earlier scans still count toward the threshold (3+ hedging, 5+ copy). Re-runs are idempotent: a flag is recorded
 * once per set of matched trade pairs, and trade pairs already named by any earlier flag for the
 * same accounts and type (including one an admin cleared) are never reported again. A new flag
 * needs a full threshold of previously unreported matches.
 *
 * The caller owns the transaction and the advisory lock (`tryFraudScanLock`).
 */
export async function runTradeCorrelation(
  executor: FraudExecutor,
  input: CorrelationScanInput,
): Promise<CorrelationScanResult> {
  const lookbackMs = TRADE_CORRELATION_RULES.lookbackDays * 86_400_000;
  const windowStart = new Date(input.now.getTime() - lookbackMs);
  const lower =
    input.previousWatermark === null
      ? windowStart
      : new Date(
          Math.max(
            windowStart.getTime(),
            input.previousWatermark.getTime() - FRAUD_SCAN_OVERLAP_SECONDS * 1_000,
          ),
        );
  const pairs = await candidatePairs(executor, lower, input.now, input.accountIds, windowStart);
  const flagsByType: Record<CorrelationFlagType, number> = {
    OWN_ACCOUNT_HEDGING: 0,
    CROSS_ACCOUNT_HEDGING: 0,
    CROSS_ACCOUNT_COPY: 0,
  };
  let matchesEvaluated = 0;
  let truncated = false;
  for (let offset = 0; offset < pairs.length; offset += PAIR_BATCH) {
    const batch = pairs.slice(offset, offset + PAIR_BATCH);
    const rows = await pairMatches(executor, batch, windowStart, input.now, MAX_MATCH_ROWS + 1);
    if (rows.length > MAX_MATCH_ROWS) truncated = true;
    matchesEvaluated += Math.min(rows.length, MAX_MATCH_ROWS);
    const grouped = new Map<
      string,
      { accountA: string; accountB: string; userA: string; userB: string; rows: MatchRow[] }
    >();
    for (const row of rows.slice(0, MAX_MATCH_ROWS)) {
      const type = classifyCorrelation(row.user_a, row.user_b, row.side_a, row.side_b);
      if (type === null) continue;
      const key = `${type}|${row.account_a}|${row.account_b}`;
      const group = grouped.get(key) ?? {
        accountA: row.account_a,
        accountB: row.account_b,
        userA: row.user_a,
        userB: row.user_b,
        rows: [],
      };
      group.rows.push(row);
      grouped.set(key, group);
    }
    for (const [key, group] of grouped) {
      const type = key.split("|")[0] as CorrelationFlagType;
      // Earlier flags can only remove matches, so a group short of the threshold now stays short.
      // Checking first keeps the (indexed) flag lookup to the few groups that can still flag.
      const rule = correlationRuleFor(type);
      if (matchedPairCount(group.rows.map(toMatch)) < rule.minMatchedPairs) continue;
      const covered = await coveredBy(executor, type, group.accountA, group.accountB);
      const fresh = group.rows
        .map(toMatch)
        .filter(
          (match) =>
            !covered.keys.has(matchKey(match)) &&
            !(
              covered.truncatedThrough !== null &&
              new Date(Math.max(Date.parse(match.executedAtA), Date.parse(match.executedAtB))) <=
                covered.truncatedThrough
            ),
        );
      if (matchedPairCount(fresh) < rule.minMatchedPairs) continue;
      const created = await recordCorrelationFlag(executor, type, group, fresh, input.now);
      if (created) flagsByType[type] += 1;
    }
  }
  return Object.freeze({
    candidatePairs: pairs.length,
    matchesEvaluated,
    flagsCreated: Object.values(flagsByType).reduce((sum, count) => sum + count, 0),
    flagsByType: Object.freeze(flagsByType),
    matchRowsTruncated: truncated,
  });
}

function toMatch(row: MatchRow): CorrelationMatch {
  return {
    executionA: row.exec_a,
    executionB: row.exec_b,
    symbol: row.symbol,
    sideA: row.side_a,
    sideB: row.side_b,
    volumeA: row.volume_a,
    volumeB: row.volume_b,
    executedAtA: row.at_a.toISOString(),
    executedAtB: row.at_b.toISOString(),
    deltaSeconds: Number(row.delta_seconds),
    volumeDifference: row.volume_difference,
  };
}

async function recordCorrelationFlag(
  executor: FraudExecutor,
  type: CorrelationFlagType,
  group: { accountA: string; accountB: string; userA: string; userB: string },
  matches: readonly CorrelationMatch[],
  now: Date,
): Promise<boolean> {
  const sameUser = group.userA === group.userB;
  const link = sameUser
    ? { score: 100, signalTypes: [] as readonly string[] }
    : await pairLinkEdge(executor, group.userA, group.userB);
  const linked = sameUser || isStrongLink(link.score);
  const count = matchedPairCount(matches);
  const rule = correlationRuleFor(type);
  const score = Math.min(
    100,
    60 + Math.min(20, 5 * (count - rule.minMatchedPairs)) + (linked ? 20 : link.score > 0 ? 10 : 0),
  );
  const keys = matches.map(matchKey);
  const coveredThrough = matches.reduce(
    (latest, match) =>
      Math.max(latest, Date.parse(match.executedAtA), Date.parse(match.executedAtB)),
    0,
  );
  const users = [...new Set([group.userA, group.userB])].sort();
  const flag = await recordRiskFlag(executor, {
    flagType: type,
    detector: "TRADE_CORRELATION",
    dedupeKey: `TRADE_CORRELATION:${type}:${group.accountA}:${group.accountB}:${digest([...keys].sort())}`,
    subjectUserId: users[0]!,
    relatedUserIds: users.slice(1),
    tradingAccountIds: [group.accountA, group.accountB],
    score,
    holdsPayouts: true,
    evidence: {
      rule: "D-07/D-50",
      thresholds: TRADE_CORRELATION_RULES,
      appliedRule: rule,
      kind: type,
      accountA: group.accountA,
      accountB: group.accountB,
      sameUser,
      matchedPairs: count,
      matchCount: matches.length,
      matches: matches.slice(0, CORRELATION_EVIDENCE_MAX_MATCHES),
      matchesTruncated: matches.length > CORRELATION_EVIDENCE_MAX_MATCHES,
      identityLink: { linked, score: link.score, signalTypes: link.signalTypes },
      coveredMatchKeys: keys.slice(0, COVERED_KEYS_MAX),
      coveredKeysTruncated: keys.length > COVERED_KEYS_MAX,
      coveredThrough: new Date(coveredThrough).toISOString(),
    },
    detectedAt: now,
  });
  return flag.created;
}
