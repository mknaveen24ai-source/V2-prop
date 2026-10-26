import { createHash } from "node:crypto";
import type { QueryResultRow } from "pg";
import { recordRiskFlag } from "../risk-flags.js";
import {
  FUNDED_TERMINAL_STATUSES,
  IDENTITY_PERSON_SPECIFIC_SIGNALS,
  IDENTITY_SIGNAL_WEIGHTS,
  IDENTITY_STRONG_EDGE_SCORE,
  IDENTITY_WEAK_SIGNAL_MAX_USERS,
  LINKED_FUNDED_CAPITAL_CAP_USD,
  type IdentitySignalType,
} from "./constants.js";
import type { FraudExecutor } from "./executor.js";

export interface LinkEdge {
  /** Lower user id first, so an edge has one canonical form. */
  readonly userA: string;
  readonly userB: string;
  readonly score: number;
  readonly signalTypes: readonly IdentitySignalType[];
  /** Truncated blind-index hashes (first 12 hex characters) of the shared signals, per type. */
  readonly sharedSignals: readonly { readonly type: IdentitySignalType; readonly hash: string }[];
}

export interface IdentityCluster {
  /** Sorted user ids. One member means a user with no strong link (used for the capital cap). */
  readonly members: readonly string[];
  readonly edges: readonly LinkEdge[];
}

/** Sum of the weights of the distinct shared signal types, capped at 100. */
export function scoreLinkEdge(types: Iterable<IdentitySignalType>): number {
  let total = 0;
  for (const type of new Set(types)) total += IDENTITY_SIGNAL_WEIGHTS[type];
  return Math.min(100, total);
}

export function isStrongLink(score: number): boolean {
  return score >= IDENTITY_STRONG_EDGE_SCORE;
}

/** Connected components of the strong-edge graph; every seed user appears in exactly one. */
export function clusterUsers(
  users: Iterable<string>,
  strongEdges: readonly LinkEdge[],
): IdentityCluster[] {
  const parent = new Map<string, string>();
  const find = (user: string): string => {
    let root = user;
    while (parent.get(root) !== root) root = parent.get(root)!;
    let cursor = user;
    while (cursor !== root) {
      const next = parent.get(cursor)!;
      parent.set(cursor, root);
      cursor = next;
    }
    return root;
  };
  for (const user of users) if (!parent.has(user)) parent.set(user, user);
  for (const edge of strongEdges) {
    for (const user of [edge.userA, edge.userB]) if (!parent.has(user)) parent.set(user, user);
    const [a, b] = [find(edge.userA), find(edge.userB)];
    if (a !== b) parent.set(a < b ? b : a, a < b ? a : b);
  }
  const groups = new Map<string, string[]>();
  for (const user of parent.keys()) {
    const root = find(user);
    const group = groups.get(root);
    if (group === undefined) groups.set(root, [user]);
    else group.push(user);
  }
  const edgesByRoot = new Map<string, LinkEdge[]>();
  for (const edge of strongEdges) {
    const root = find(edge.userA);
    const list = edgesByRoot.get(root);
    if (list === undefined) edgesByRoot.set(root, [edge]);
    else list.push(edge);
  }
  return [...groups.entries()]
    .map(([root, members]) => ({
      members: members.sort(),
      edges: (edgesByRoot.get(root) ?? []).sort((x, y) =>
        `${x.userA}${x.userB}`.localeCompare(`${y.userA}${y.userB}`),
      ),
    }))
    .sort((x, y) => x.members[0]!.localeCompare(y.members[0]!));
}

interface SharedSignalRow extends QueryResultRow {
  readonly signal_type: IdentitySignalType;
  readonly signal_hash: string;
  readonly users: string[];
}

const FRONTIER_CHUNK = 500;

interface PairAccumulator {
  readonly a: string;
  readonly b: string;
  readonly types: Map<IdentitySignalType, string>;
}

export interface IdentityDiscovery {
  readonly clusters: IdentityCluster[];
  /** Weak-signal (DEVICE, IP) groups larger than the cap, ignored as non-informative. */
  readonly skippedWeakGroups: number;
  /** Person-specific groups of 2 or more users joined (never skipped, whatever their size). */
  readonly personSpecificGroups: number;
  readonly largestPersonSpecificGroup: number;
}

function addSignal(
  pairs: Map<string, PairAccumulator>,
  first: string,
  second: string,
  type: IdentitySignalType,
  hash: string,
): void {
  const [a, b] = first < second ? [first, second] : [second, first];
  const key = `${a}|${b}`;
  const pair = pairs.get(key) ?? { a, b, types: new Map<IdentitySignalType, string>() };
  if (!pair.types.has(type)) pair.types.set(type, hash.slice(0, 12));
  pairs.set(key, pair);
}

/**
 * Expands the seed users along strong edges until no new user is reachable, so a cluster is
 * complete however its members were discovered.
 *
 * Person-specific signals (KYC identity, wallet, phone, email) join their whole group in a star
 * whatever its size, at that signal's weight. Weak signals (device, IP) are paired explicitly and
 * only link when two users share enough of them to reach the strong-edge score; a weak group
 * above `IDENTITY_WEAK_SIGNAL_MAX_USERS` is skipped and counted.
 */
export async function discoverIdentityClusters(
  executor: FraudExecutor,
  seedUserIds: readonly string[],
): Promise<IdentityDiscovery> {
  const visited = new Set<string>();
  const edges = new Map<string, LinkEdge>();
  let skippedWeakGroups = 0;
  let personSpecificGroups = 0;
  let largestPersonSpecificGroup = 0;
  let frontier = [...new Set(seedUserIds)];
  while (frontier.length > 0) {
    const next = new Set<string>();
    for (const user of frontier) visited.add(user);
    for (let offset = 0; offset < frontier.length; offset += FRONTIER_CHUNK) {
      const chunk = frontier.slice(offset, offset + FRONTIER_CHUNK);
      const inChunk = new Set(chunk);
      const shared = await executor.query<SharedSignalRow>(
        `WITH touched AS (
           SELECT DISTINCT signal_type,signal_hash FROM identity_signals WHERE user_id=ANY($1::uuid[])
         )
         SELECT s.signal_type,s.signal_hash,array_agg(s.user_id::text ORDER BY s.user_id) AS users
           FROM touched t
           JOIN identity_signals s ON s.signal_type=t.signal_type AND s.signal_hash=t.signal_hash
          GROUP BY s.signal_type,s.signal_hash HAVING count(*)>1`,
        [chunk],
      );
      const pairs = new Map<string, PairAccumulator>();
      for (const row of shared.rows) {
        if (IDENTITY_PERSON_SPECIFIC_SIGNALS.includes(row.signal_type)) {
          personSpecificGroups += 1;
          largestPersonSpecificGroup = Math.max(largestPersonSpecificGroup, row.users.length);
          const [first, ...rest] = row.users;
          for (const member of rest)
            addSignal(pairs, first!, member, row.signal_type, row.signal_hash);
          continue;
        }
        if (row.users.length > IDENTITY_WEAK_SIGNAL_MAX_USERS) {
          skippedWeakGroups += 1;
          continue;
        }
        for (const user of row.users) {
          if (!inChunk.has(user)) continue;
          for (const other of row.users)
            if (other !== user) addSignal(pairs, user, other, row.signal_type, row.signal_hash);
        }
      }
      for (const [key, pair] of pairs) {
        const types = [...pair.types.keys()].sort();
        const existing = edges.get(key);
        // Complete weak-signal evidence for a pair is only visible from a chunk containing it; a
        // later chunk may add types, so keep the richest view.
        const merged = new Set<IdentitySignalType>([...types, ...(existing?.signalTypes ?? [])]);
        const mergedTypes = [...merged].sort();
        const score = scoreLinkEdge(mergedTypes);
        if (!isStrongLink(score)) continue;
        const hashes = new Map<IdentitySignalType, string>(
          (existing?.sharedSignals ?? []).map((signal) => [signal.type, signal.hash] as const),
        );
        for (const [type, hash] of pair.types) if (!hashes.has(type)) hashes.set(type, hash);
        edges.set(key, {
          userA: pair.a,
          userB: pair.b,
          score,
          signalTypes: mergedTypes,
          sharedSignals: mergedTypes.map((type) => ({ type, hash: hashes.get(type)! })),
        });
        for (const user of [pair.a, pair.b]) if (!visited.has(user)) next.add(user);
      }
    }
    frontier = [...next];
  }
  return {
    clusters: clusterUsers(visited, [...edges.values()]),
    skippedWeakGroups,
    personSpecificGroups,
    largestPersonSpecificGroup,
  };
}

/** Score of the link between exactly two users from all of their shared signals (0 if none). */
export async function pairLinkEdge(
  executor: FraudExecutor,
  userA: string,
  userB: string,
): Promise<{ readonly score: number; readonly signalTypes: readonly IdentitySignalType[] }> {
  const shared = await executor.query<{ signal_type: IdentitySignalType } & QueryResultRow>(
    `SELECT DISTINCT a.signal_type FROM identity_signals a
       JOIN identity_signals b ON b.signal_type=a.signal_type AND b.signal_hash=a.signal_hash
      WHERE a.user_id=$1 AND b.user_id=$2`,
    [userA, userB],
  );
  const signalTypes = shared.rows.map((row) => row.signal_type).sort();
  return { score: scoreLinkEdge(signalTypes), signalTypes };
}

function digest(parts: readonly string[]): string {
  return createHash("sha256").update(parts.join(","), "utf8").digest("hex").slice(0, 40);
}

const EVIDENCE_MAX_MEMBERS = 100;
const EVIDENCE_MAX_EDGES = 200;

function clusterEvidence(cluster: IdentityCluster) {
  return {
    members: cluster.members.slice(0, EVIDENCE_MAX_MEMBERS),
    memberCount: cluster.members.length,
    edges: cluster.edges.slice(0, EVIDENCE_MAX_EDGES).map((edge) => ({
      userA: edge.userA,
      userB: edge.userB,
      score: edge.score,
      signalTypes: edge.signalTypes,
      sharedSignals: edge.sharedSignals,
    })),
    edgeCount: cluster.edges.length,
    truncated:
      cluster.members.length > EVIDENCE_MAX_MEMBERS || cluster.edges.length > EVIDENCE_MAX_EDGES,
    strongEdgeScore: IDENTITY_STRONG_EDGE_SCORE,
    signalWeights: IDENTITY_SIGNAL_WEIGHTS,
  };
}

export interface FundedCapital {
  readonly totalUsd: string;
  readonly overCap: boolean;
  readonly accounts: readonly {
    readonly fundedAccountId: string;
    readonly userId: string;
    readonly originalFundedSize: string;
    readonly status: string;
  }[];
}

/** D-18: summed in NUMERIC by PostgreSQL and compared strictly greater than the cap. */
export async function clusterFundedCapital(
  executor: FraudExecutor,
  members: readonly string[],
): Promise<FundedCapital> {
  const total = await executor.query<{ total: string; over: boolean } & QueryResultRow>(
    `SELECT COALESCE(SUM(original_funded_size),0)::text AS total,
            COALESCE(SUM(original_funded_size),0) > $3::numeric AS over
       FROM funded_accounts WHERE user_id=ANY($1::uuid[]) AND status<>ALL($2::text[])`,
    [members, FUNDED_TERMINAL_STATUSES, LINKED_FUNDED_CAPITAL_CAP_USD],
  );
  const row = total.rows[0]!;
  if (!row.over) return Object.freeze({ totalUsd: row.total, overCap: false, accounts: [] });
  const accounts = await executor.query<
    { id: string; user_id: string; size: string; status: string } & QueryResultRow
  >(
    `SELECT id::text,user_id::text,original_funded_size::text AS size,status FROM funded_accounts
      WHERE user_id=ANY($1::uuid[]) AND status<>ALL($2::text[]) ORDER BY id`,
    [members, FUNDED_TERMINAL_STATUSES],
  );
  return Object.freeze({
    totalUsd: row.total,
    overCap: true,
    accounts: accounts.rows.map((account) => ({
      fundedAccountId: account.id,
      userId: account.user_id,
      originalFundedSize: account.size,
      status: account.status,
    })),
  });
}

export interface IdentityLinkageResult {
  readonly clusters: number;
  readonly linkedClusters: number;
  readonly identityLinkFlags: number;
  readonly capitalFlags: number;
  readonly skippedWeakGroups: number;
  readonly personSpecificGroups: number;
  readonly largestPersonSpecificGroup: number;
}

/**
 * F-01 / D-37 / D-38: clusters the seed users, records one IDENTITY_LINK flag per linked cluster
 * (review only, never holds), and one LINKED_CAPITAL_LIMIT flag per cluster (a single user is a
 * cluster of one: the cap is per person) whose summed funded capital exceeds the D-18 cap. That
 * flag holds every member's payouts until an admin clears it. Idempotent by dedupe key.
 */
export async function recordIdentityLinkageFlags(
  executor: FraudExecutor,
  seedUserIds: readonly string[],
  now: Date,
): Promise<IdentityLinkageResult> {
  const discovery = await discoverIdentityClusters(executor, seedUserIds);
  const { clusters } = discovery;
  let identityLinkFlags = 0;
  let capitalFlags = 0;
  let linkedClusters = 0;
  for (const cluster of clusters) {
    const subject = cluster.members[0]!;
    const related = cluster.members.slice(1);
    const linked = cluster.members.length > 1;
    if (linked) {
      linkedClusters += 1;
      const maxScore = Math.max(...cluster.edges.map((edge) => edge.score));
      const flag = await recordRiskFlag(executor, {
        flagType: "IDENTITY_LINK",
        detector: "IDENTITY_LINKAGE",
        dedupeKey: `IDENTITY_LINK:${digest(cluster.members)}`,
        subjectUserId: subject,
        relatedUserIds: related,
        score: maxScore,
        holdsPayouts: false,
        evidence: { rule: "D-37/D-38", ...clusterEvidence(cluster) },
        detectedAt: now,
      });
      if (flag.created) identityLinkFlags += 1;
    }
    const capital = await clusterFundedCapital(executor, cluster.members);
    if (capital.overCap) {
      const flag = await recordRiskFlag(executor, {
        flagType: "LINKED_CAPITAL_LIMIT",
        detector: "IDENTITY_LINKAGE",
        dedupeKey: `LINKED_CAPITAL_LIMIT:${digest([
          ...cluster.members,
          "|",
          ...capital.accounts.map((account) => account.fundedAccountId).sort(),
        ])}`,
        subjectUserId: subject,
        relatedUserIds: related,
        score: linked ? 100 : 90,
        holdsPayouts: true,
        evidence: {
          rule: "D-18/D-38",
          capUsd: LINKED_FUNDED_CAPITAL_CAP_USD,
          totalFundedCapitalUsd: capital.totalUsd,
          linkedUsers: linked,
          fundedAccounts: capital.accounts.slice(0, 50),
          fundedAccountCount: capital.accounts.length,
          cluster: clusterEvidence(cluster),
        },
        detectedAt: now,
      });
      if (flag.created) capitalFlags += 1;
    }
  }
  return Object.freeze({
    clusters: clusters.length,
    linkedClusters,
    identityLinkFlags,
    capitalFlags,
    skippedWeakGroups: discovery.skippedWeakGroups,
    personSpecificGroups: discovery.personSpecificGroups,
    largestPersonSpecificGroup: discovery.largestPersonSpecificGroup,
  });
}

/** Users whose signals were observed, or whose funded capital changed, since the watermark. */
export async function listLinkageSeedUsers(
  executor: FraudExecutor,
  since: Date | null,
): Promise<string[]> {
  const result = await executor.query<{ user_id: string } & QueryResultRow>(
    `SELECT user_id::text FROM identity_signals WHERE $1::timestamptz IS NULL OR last_seen_at>=$1
     UNION
     SELECT user_id::text FROM funded_accounts WHERE $1::timestamptz IS NULL OR updated_at>=$1`,
    [since],
  );
  return result.rows.map((row) => row.user_id);
}
