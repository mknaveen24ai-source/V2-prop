import { createHash } from "node:crypto";
import type { Pool, QueryResult, QueryResultRow } from "pg";
import {
  classifyQualifyingActivity,
  type ClassifiedActivity,
  type QualifyingActivityFacts,
} from "./account-lifecycle-authority.js";

/**
 * PV-ROLLING-MODEL-002 Phase 9 (U2): the adoption manifest.
 *
 * A read-only inventory that classifies every `trading_accounts` row into exactly one class (design 5.1), derives
 * the lifecycle facts (A, L, plan, subscription activation) from existing evidence only, and lists the legacy
 * billing obligations that need a disposition. The manifest is deterministic: it carries no clock reading, keys are
 * sorted, ids ascend, and `manifestSha256` is the SHA-256 of the canonical JSON. Volatile operator facts (lock
 * state, exposure, in-flight payouts, drain blockers) live in `review`, which is never hashed, so locking a
 * quarantined account between review and activation does not invalidate the reviewed hash.
 *
 * Nothing here invents a value: a missing or contradictory fact is an evidence gap and the account is quarantined.
 */

export const ROLLING_ADOPTION_POLICY_VERSION = "ROLLING_ADOPTION_V1" as const;
export const ROLLING_ADOPTION_MANIFEST_VERSION = "ROLLING_ADOPTION_MANIFEST_V1" as const;

/** A queryable connection: a pool client inside a transaction, a pool or a lifecycle transaction. */
export interface Queryable {
  query<Row extends QueryResultRow>(
    text: string,
    parameters?: readonly unknown[],
  ): Promise<QueryResult<Row>>;
}

export type AdoptionClass =
  "ADOPT_OPEN" | "QUARANTINE_BLOCKING" | "QUARANTINE_NONBLOCKING" | "EXCLUDED";
export type AdoptionStatusClass = "LIVE" | "PENDING" | "BREACH_PROCESSING" | "TERMINAL";
export type AdoptionPlan = "ONE_STEP" | "TWO_STEP";

export interface AdoptionLastActivity {
  readonly atText: string;
  readonly sourceType: "ORDER" | "TRADE_EXECUTION";
  readonly sourceId: string;
  readonly eventKind: ClassifiedActivity["eventKind"];
  readonly actorClass: ClassifiedActivity["actorClass"];
  readonly reasonCode: string;
  readonly sourceVersion: string;
}

export interface AdoptionSubscriptionFacts {
  readonly id: string;
  readonly paidThroughText: string | null;
  readonly billingState: string;
  readonly weeklyFee: string;
  readonly renewalAnchorText: string | null;
  readonly shared: boolean;
  /** True when the row is a legacy calendar row (scope NULL) or has already been upgraded by this adoption. */
  readonly legacyOrAdopted: boolean;
  readonly rolling: boolean;
}

export interface AdoptionAccountEntry {
  readonly tradingAccountId: string;
  readonly userId: string;
  readonly purpose: "CHALLENGE" | "FUNDED" | "COMPETITION";
  readonly statusClass: AdoptionStatusClass;
  readonly class: AdoptionClass;
  readonly reasons: readonly string[];
  readonly quarantineReason: string | null;
  readonly challengeId: string | null;
  readonly fundedAccountId: string | null;
  readonly plan: AdoptionPlan | null;
  readonly subscription: Omit<AdoptionSubscriptionFacts, "legacyOrAdopted" | "rolling"> | null;
  readonly derived: {
    readonly activatedAtText: string | null;
    readonly lastActivity: AdoptionLastActivity | null;
    readonly subscriptionActivatedAtText: string | null;
  };
  readonly counts: {
    readonly orders: number;
    readonly executions: number;
    readonly legacyPeriods: number;
  };
  readonly evidenceGaps: readonly string[];
}

export type LegacyObligationDisposition =
  "NOT_ISSUED_RETIRED" | "ISSUED_UNPAID_RETAIN_IF_PAID" | "REVIEW_RETAINED";

export interface AdoptionObligationEntry {
  readonly obligationId: string;
  readonly subscriptionId: string;
  readonly state: "DUE" | "REVIEW";
  readonly amount: string;
  readonly invoiceId: string | null;
  /** NULL means the obligation has no usable evidence and blocks activation (never guessed). */
  readonly disposition: LegacyObligationDisposition | null;
}

export interface AdoptionManifestDocument {
  readonly manifestVersion: typeof ROLLING_ADOPTION_MANIFEST_VERSION;
  readonly accounts: readonly AdoptionAccountEntry[];
  readonly obligations: readonly AdoptionObligationEntry[];
  readonly classCounts: Readonly<Record<AdoptionClass, number>>;
}

export interface AdoptionReview {
  readonly lockedWithExposure: readonly string[];
  readonly inFlightPayouts: readonly {
    readonly payoutId: string;
    readonly status: string;
    readonly fundedAccountId: string;
  }[];
  readonly breachProcessingAccounts: readonly string[];
  readonly openLegacyBreachClaims: number;
  readonly pendingReviewAccounts: readonly string[];
  readonly nonFinalPayments: number;
  readonly legacyIntentsOpen: number;
  readonly fundedActivationObligationsOpen: number;
}

export interface AdoptionManifest {
  readonly manifest: AdoptionManifestDocument;
  readonly manifestSha256: string;
  readonly review: AdoptionReview;
}

// ---------------------------------------------------------------------------------------------
// Canonical JSON and hashing
// ---------------------------------------------------------------------------------------------

/** Deterministic JSON: object keys sorted, arrays kept in order, `undefined` dropped. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    if (typeof value === "bigint") return JSON.stringify(value.toString());
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
}

export const sha256Hex = (text: string): string =>
  createHash("sha256").update(text, "utf8").digest("hex");

const INSTANT = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;
export const instantText = (expression: string): string =>
  `to_char((${expression}) AT TIME ZONE 'UTC', ${INSTANT})`;

// ---------------------------------------------------------------------------------------------
// Pure classification (design 5.1, rulings R3 and R7)
// ---------------------------------------------------------------------------------------------

export interface AccountClassificationFacts {
  readonly account: {
    readonly id: string;
    readonly userId: string;
    readonly purpose: "CHALLENGE" | "FUNDED" | "COMPETITION";
    readonly status: string;
    readonly activatedAtText: string | null;
  };
  readonly attempts: readonly {
    readonly challengeId: string;
    readonly challengeUserId: string;
    readonly challengeType: string;
    readonly challengeStatus: string;
  }[];
  readonly fundedAccountIds: readonly string[];
  readonly subscription: AdoptionSubscriptionFacts | null;
  readonly legacyPeriods: { readonly count: number; readonly firstCreatedAtText: string | null };
  readonly counts: {
    readonly orders: number;
    readonly executions: number;
    readonly beforeActivation: number;
    readonly afterNow: number;
  };
  readonly lastActivity: AdoptionLastActivity | null;
  readonly mapped: boolean;
  readonly adopted: boolean;
  readonly lifecycleOfChallengeMappedElsewhere: boolean;
  readonly otherLiveAccountsOfChallenge: number;
  readonly nowText: string;
}

const TERMINAL_STATUSES: ReadonlySet<string> = new Set(["FAILED", "CLOSED", "ARCHIVED"]);

export function statusClassOf(status: string): AdoptionStatusClass {
  if (status === "ACTIVE" || status === "LOCKED") return "LIVE";
  if (status === "PENDING") return "PENDING";
  if (status === "BREACH_PROCESSING") return "BREACH_PROCESSING";
  return "TERMINAL";
}

const quarantineText = (gaps: readonly string[]): string =>
  `ADOPTION_QUARANTINE: ${gaps.join(", ")}. The legacy account was not adopted and no value was inferred.`;

/** Pure and table-driven: every account lands in exactly one class. */
export function classifyAdoptionAccount(facts: AccountClassificationFacts): AdoptionAccountEntry {
  const { account } = facts;
  const attempt = facts.attempts.length === 1 ? facts.attempts[0] : undefined;
  const plan: AdoptionPlan | null =
    attempt?.challengeType === "ONE_STEP" || attempt?.challengeType === "TWO_STEP"
      ? attempt.challengeType
      : null;
  const subscription = facts.subscription;
  const gaps: string[] = [];
  let klass: AdoptionClass;
  const reasons: string[] = [];

  const finish = (): AdoptionAccountEntry => ({
    tradingAccountId: account.id,
    userId: account.userId,
    purpose: account.purpose,
    statusClass: statusClassOf(account.status),
    class: klass,
    reasons: [...reasons].sort(),
    quarantineReason:
      klass === "QUARANTINE_BLOCKING" || klass === "QUARANTINE_NONBLOCKING"
        ? quarantineText([...reasons].sort())
        : null,
    challengeId: attempt?.challengeId ?? null,
    fundedAccountId:
      facts.fundedAccountIds.length === 1 ? (facts.fundedAccountIds[0] ?? null) : null,
    plan,
    subscription: subscription
      ? {
          id: subscription.id,
          paidThroughText: subscription.paidThroughText,
          billingState: subscription.billingState,
          weeklyFee: subscription.weeklyFee,
          renewalAnchorText: subscription.renewalAnchorText,
          shared: subscription.shared,
        }
      : null,
    derived: {
      activatedAtText: account.activatedAtText,
      lastActivity: facts.lastActivity,
      subscriptionActivatedAtText: facts.legacyPeriods.firstCreatedAtText,
    },
    counts: {
      orders: facts.counts.orders,
      executions: facts.counts.executions,
      legacyPeriods: facts.legacyPeriods.count,
    },
    evidenceGaps: [...gaps].sort(),
  });

  if (account.purpose === "COMPETITION") {
    klass = "EXCLUDED";
    reasons.push("COMPETITION_EXCLUDED");
    return finish();
  }
  if (TERMINAL_STATUSES.has(account.status)) {
    klass = "EXCLUDED";
    reasons.push("TERMINAL_ACCOUNT_STATUS");
    return finish();
  }
  if (facts.mapped && !facts.adopted && subscription?.rolling === true) {
    klass = "EXCLUDED";
    reasons.push("ROLLING_NATIVE_ACCOUNT");
    return finish();
  }
  if (account.status === "PENDING") {
    klass = "QUARANTINE_NONBLOCKING";
    reasons.push("ACCOUNT_PENDING");
    gaps.push("ACCOUNT_PENDING");
    return finish();
  }

  // ACTIVE, LOCKED or BREACH_PROCESSING from here on.
  if (account.status === "BREACH_PROCESSING") gaps.push("BREACH_PROCESSING");
  if (account.purpose === "FUNDED") {
    gaps.push("FUNDED_PURPOSE_NOT_ADOPTABLE");
    if (subscription?.shared) gaps.push("SUBSCRIPTION_SHARED");
  } else {
    if (attempt === undefined || attempt.challengeUserId !== account.userId)
      gaps.push("LINEAGE_INVALID");
    else if (plan === null) gaps.push("CHALLENGE_TYPE_UNSUPPORTED");
    else if (attempt.challengeStatus !== "ACTIVE") gaps.push("CHALLENGE_STATE_UNSUPPORTED");
    if (facts.lifecycleOfChallengeMappedElsewhere) gaps.push("LIFECYCLE_CONFLICT");
    if (facts.otherLiveAccountsOfChallenge > 0) gaps.push("CHALLENGE_HAS_MULTIPLE_LIVE_ACCOUNTS");
    if (subscription === null) gaps.push("SUBSCRIPTION_MISSING");
    else {
      if (subscription.shared) gaps.push("SUBSCRIPTION_SHARED");
      if (!subscription.legacyOrAdopted) gaps.push("SUBSCRIPTION_NOT_LEGACY");
      if (subscription.paidThroughText === null) gaps.push("PAID_THROUGH_MISSING");
      const first = facts.legacyPeriods.firstCreatedAtText;
      if (first === null) gaps.push("PERIOD_EVIDENCE_MISSING");
      else if (subscription.paidThroughText !== null && first >= subscription.paidThroughText)
        gaps.push("ACTIVATION_NOT_BEFORE_PAID_THROUGH");
    }
    if (account.activatedAtText === null) gaps.push("ACTIVATED_AT_MISSING");
    else if (account.activatedAtText > facts.nowText) gaps.push("ACTIVATION_IN_FUTURE");
    if (facts.counts.beforeActivation > 0) gaps.push("SOURCE_BEFORE_ACTIVATION");
    if (facts.counts.afterNow > 0) gaps.push("SOURCE_IN_FUTURE");
    if (
      facts.lastActivity !== null &&
      account.activatedAtText !== null &&
      facts.lastActivity.atText <= account.activatedAtText
    )
      gaps.push("ACTIVITY_NOT_AFTER_ACTIVATION");
  }
  if (gaps.length === 0) {
    klass = "ADOPT_OPEN";
    reasons.push("ADOPTABLE");
  } else {
    klass = "QUARANTINE_BLOCKING";
    reasons.push(...gaps);
  }
  return finish();
}

// ---------------------------------------------------------------------------------------------
// Reading the facts
// ---------------------------------------------------------------------------------------------

interface AccountRow extends QueryResultRow {
  id: string;
  user_id: string;
  purpose: "CHALLENGE" | "FUNDED" | "COMPETITION";
  status: string;
  activated_at: string | null;
}

/** Reads the database clock as text (never a JS Date). */
export async function readNowText(q: Queryable): Promise<string> {
  const row = (
    await q.query<{ now: string } & QueryResultRow>(
      `SELECT ${instantText("public.prop_venturas_risk_now()")} AS now`,
      [],
    )
  ).rows[0];
  if (!row) throw new Error("ADOPTION_CLOCK_UNAVAILABLE");
  return row.now;
}

async function latestQualifyingActivity(
  q: Queryable,
  accountId: string,
): Promise<AdoptionLastActivity | null> {
  const candidates = (
    await q.query<
      {
        source_type: "ORDER" | "TRADE_EXECUTION";
        id: string;
        at: string;
        order_type: string | null;
        order_status: string | null;
        version: string | null;
        execution_type: string | null;
        close_reason: string | null;
        via_pending: boolean | null;
      } & QueryResultRow
    >(
      `SELECT * FROM (
         SELECT 'ORDER'::text AS source_type, o.id::text, ${instantText("o.created_at")} AS at, o.created_at AS ts,
                o.order_type, o.status AS order_status, o.version::text AS version,
                NULL::text AS execution_type, NULL::text AS close_reason, NULL::boolean AS via_pending
           FROM orders o WHERE o.trading_account_id = $1 AND o.status <> 'REJECTED'
         UNION ALL
         SELECT 'TRADE_EXECUTION', x.id::text, ${instantText("x.executed_at")}, x.executed_at,
                NULL, NULL, '0', x.execution_type, x.close_reason,
                COALESCE((SELECT od.order_type <> 'MARKET' FROM orders od WHERE od.id = x.order_id), false)
           FROM trade_executions x
          WHERE x.trading_account_id = $1
            AND ((x.execution_type = 'OPEN' AND x.close_reason IS NULL)
              OR (x.execution_type IN ('CLOSE', 'PARTIAL_CLOSE', 'SL', 'TP')
                  AND x.close_reason IN ('MANUAL', 'STOP_LOSS', 'TAKE_PROFIT')))
       ) c ORDER BY c.ts DESC, c.source_type DESC, c.id DESC LIMIT 50`,
      [accountId],
    )
  ).rows;
  for (const row of candidates) {
    const facts: QualifyingActivityFacts =
      row.source_type === "ORDER"
        ? {
            tradingAccountId: accountId,
            source: {
              type: "ORDER",
              orderId: row.id,
              orderType: row.order_type ?? "",
              status: row.order_status ?? "",
            },
            sourceVersion: BigInt(row.version ?? "0"),
          }
        : {
            tradingAccountId: accountId,
            source: {
              type: "TRADE_EXECUTION",
              executionId: row.id,
              executionType: row.execution_type ?? "",
              closeReason: row.close_reason,
              viaPendingOrder: row.via_pending === true,
            },
            sourceVersion: 0n,
          };
    const classified = classifyQualifyingActivity(facts);
    if (classified === null) continue;
    return {
      atText: row.at,
      sourceType: classified.sourceType,
      sourceId: classified.sourceId,
      eventKind: classified.eventKind,
      actorClass: classified.actorClass,
      reasonCode: classified.reasonCode,
      sourceVersion: facts.sourceVersion.toString(),
    };
  }
  return null;
}

/**
 * Reads the classification facts and returns one entry per account, ids ascending. `accountIds` narrows the read
 * (adoption re-derives one account under its locks with exactly this function).
 */
export async function readAccountEntries(
  q: Queryable,
  options: { accountIds?: readonly string[]; nowText?: string } = {},
): Promise<AdoptionAccountEntry[]> {
  const nowText = options.nowText ?? (await readNowText(q));
  const filter = options.accountIds !== undefined;
  const ids = options.accountIds === undefined ? null : [...options.accountIds];
  const accounts = (
    await q.query<AccountRow>(
      `SELECT a.id::text AS id, a.user_id::text AS user_id, a.purpose, a.status,
              ${instantText("a.activated_at")} AS activated_at
         FROM trading_accounts a ${filter ? "WHERE a.id = ANY($1::uuid[])" : ""}
        ORDER BY a.id`,
      filter ? [ids] : [],
    )
  ).rows;
  if (accounts.length === 0) return [];
  const accountIds = accounts.map((row) => row.id);

  const attempts = (
    await q.query<
      {
        trading_account_id: string;
        challenge_id: string;
        challenge_user_id: string;
        challenge_type: string;
        challenge_status: string;
      } & QueryResultRow
    >(
      `SELECT a.trading_account_id::text, c.id::text AS challenge_id, c.user_id::text AS challenge_user_id,
              c.challenge_type, c.status AS challenge_status
         FROM challenge_phase_attempts a
         JOIN challenge_phases p ON p.id = a.challenge_phase_id
         JOIN challenges c ON c.id = p.challenge_id
        WHERE a.trading_account_id = ANY($1::uuid[]) ORDER BY a.trading_account_id, c.id`,
      [accountIds],
    )
  ).rows;
  const funded = (
    await q.query<{ trading_account_id: string; funded_account_id: string } & QueryResultRow>(
      `SELECT i.trading_account_id::text, i.funded_account_id::text
         FROM funded_account_instances i WHERE i.trading_account_id = ANY($1::uuid[])
        ORDER BY i.trading_account_id, i.funded_account_id`,
      [accountIds],
    )
  ).rows;
  const challengeIds = [...new Set(attempts.map((row) => row.challenge_id))];
  const fundedIds = [...new Set(funded.map((row) => row.funded_account_id))];
  const subscriptions = (
    await q.query<
      {
        id: string;
        evaluation_challenge_id: string | null;
        funded_account_id: string | null;
        paid_through: string | null;
        billing_state: string;
        weekly_fee: string;
        renewal_anchor: string | null;
        scope: string | null;
        adopted: boolean;
        periods: number;
        first_created: string | null;
      } & QueryResultRow
    >(
      `SELECT s.id::text, s.evaluation_challenge_id::text, s.funded_account_id::text,
              ${instantText("s.paid_through")} AS paid_through, s.billing_state, s.weekly_fee::text AS weekly_fee,
              ${instantText("s.renewal_anchor")} AS renewal_anchor, s.scope,
              EXISTS (SELECT 1 FROM account_lifecycle_adoptions ad WHERE ad.subscription_id = s.id AND ad.disposition = 'ADOPTED') AS adopted,
              (SELECT count(*)::int FROM billing_periods b WHERE b.subscription_id = s.id AND b.kind IS NULL) AS periods,
              (SELECT ${instantText("min(b.created_at)")} FROM billing_periods b WHERE b.subscription_id = s.id AND b.kind IS NULL) AS first_created
         FROM weekly_subscriptions s
        WHERE s.evaluation_challenge_id = ANY($1::uuid[]) OR s.funded_account_id = ANY($2::uuid[])
        ORDER BY s.id`,
      [challengeIds, fundedIds],
    )
  ).rows;
  const orderCounts = (
    await q.query<
      { trading_account_id: string; n: number; before: number; after: number } & QueryResultRow
    >(
      `SELECT o.trading_account_id::text, count(*)::int AS n,
              count(*) FILTER (WHERE o.created_at < a.activated_at)::int AS before,
              count(*) FILTER (WHERE o.created_at > public.prop_venturas_risk_now())::int AS after
         FROM orders o JOIN trading_accounts a ON a.id = o.trading_account_id
        WHERE o.trading_account_id = ANY($1::uuid[]) GROUP BY o.trading_account_id`,
      [accountIds],
    )
  ).rows;
  const executionCounts = (
    await q.query<
      { trading_account_id: string; n: number; before: number; after: number } & QueryResultRow
    >(
      `SELECT x.trading_account_id::text, count(*)::int AS n,
              count(*) FILTER (WHERE x.executed_at < a.activated_at)::int AS before,
              count(*) FILTER (WHERE x.executed_at > public.prop_venturas_risk_now())::int AS after
         FROM trade_executions x JOIN trading_accounts a ON a.id = x.trading_account_id
        WHERE x.trading_account_id = ANY($1::uuid[]) GROUP BY x.trading_account_id`,
      [accountIds],
    )
  ).rows;
  const mappings = (
    await q.query<{ trading_account_id: string; lifecycle_id: string } & QueryResultRow>(
      `SELECT trading_account_id::text, lifecycle_id::text FROM account_lifecycle_accounts
        WHERE trading_account_id = ANY($1::uuid[])`,
      [accountIds],
    )
  ).rows;
  const adoptions = (
    await q.query<{ trading_account_id: string } & QueryResultRow>(
      `SELECT trading_account_id::text FROM account_lifecycle_adoptions WHERE trading_account_id = ANY($1::uuid[])`,
      [accountIds],
    )
  ).rows;
  const lifecycles = (
    await q.query<{ challenge_id: string; trading_account_id: string | null } & QueryResultRow>(
      `SELECT l.challenge_id::text, (SELECT m.trading_account_id::text FROM account_lifecycle_accounts m
                                      WHERE m.lifecycle_id = l.id AND m.ordinal = 1) AS trading_account_id
         FROM account_lifecycles l WHERE l.challenge_id = ANY($1::uuid[])`,
      [challengeIds],
    )
  ).rows;
  const otherLive = (
    await q.query<{ account_id: string; n: number } & QueryResultRow>(
      `SELECT me.trading_account_id::text AS account_id,
              (SELECT count(*)::int FROM challenge_phase_attempts other
                 JOIN challenge_phases op ON op.id = other.challenge_phase_id
                 JOIN trading_accounts ot ON ot.id = other.trading_account_id
                WHERE op.challenge_id = mp.challenge_id AND other.trading_account_id <> me.trading_account_id
                  AND ot.status IN ('PENDING', 'ACTIVE', 'LOCKED', 'BREACH_PROCESSING')) AS n
         FROM challenge_phase_attempts me JOIN challenge_phases mp ON mp.id = me.challenge_phase_id
        WHERE me.trading_account_id = ANY($1::uuid[])`,
      [accountIds],
    )
  ).rows;

  const group = <T extends { trading_account_id: string }>(
    rows: readonly T[],
  ): Map<string, T[]> => {
    const map = new Map<string, T[]>();
    for (const row of rows)
      map.set(row.trading_account_id, [...(map.get(row.trading_account_id) ?? []), row]);
    return map;
  };
  const attemptsBy = group(attempts);
  const fundedBy = group(funded);
  const orderBy = new Map(orderCounts.map((row) => [row.trading_account_id, row]));
  const executionBy = new Map(executionCounts.map((row) => [row.trading_account_id, row]));
  const mappedAccounts = new Set(mappings.map((row) => row.trading_account_id));
  const adoptedAccounts = new Set(adoptions.map((row) => row.trading_account_id));
  const otherLiveBy = new Map(otherLive.map((row) => [row.account_id, row.n]));

  const entries: AdoptionAccountEntry[] = [];
  for (const account of accounts) {
    const accountAttempts = attemptsBy.get(account.id) ?? [];
    const accountFunded = fundedBy.get(account.id) ?? [];
    const challengeId =
      accountAttempts.length === 1 ? (accountAttempts[0]?.challenge_id ?? null) : null;
    const fundedId =
      accountFunded.length === 1 ? (accountFunded[0]?.funded_account_id ?? null) : null;
    const row = subscriptions.find((s) =>
      account.purpose === "FUNDED"
        ? fundedId !== null && s.funded_account_id === fundedId
        : challengeId !== null && s.evaluation_challenge_id === challengeId,
    );
    const subscription: AdoptionSubscriptionFacts | null = row
      ? {
          id: row.id,
          paidThroughText: row.paid_through,
          billingState: row.billing_state,
          weeklyFee: row.weekly_fee,
          renewalAnchorText: row.renewal_anchor,
          shared: row.evaluation_challenge_id !== null && row.funded_account_id !== null,
          legacyOrAdopted: row.scope === null || row.adopted,
          rolling: row.scope !== null && !row.adopted,
        }
      : null;
    const lifecycle =
      challengeId === null ? undefined : lifecycles.find((l) => l.challenge_id === challengeId);
    const orders = orderBy.get(account.id);
    const executions = executionBy.get(account.id);
    const lastActivity =
      account.purpose === "CHALLENGE" ? await latestQualifyingActivity(q, account.id) : null;
    entries.push(
      classifyAdoptionAccount({
        account: {
          id: account.id,
          userId: account.user_id,
          purpose: account.purpose,
          status: account.status,
          activatedAtText: account.activated_at,
        },
        attempts: accountAttempts.map((a) => ({
          challengeId: a.challenge_id,
          challengeUserId: a.challenge_user_id,
          challengeType: a.challenge_type,
          challengeStatus: a.challenge_status,
        })),
        fundedAccountIds: accountFunded.map((f) => f.funded_account_id),
        subscription,
        legacyPeriods: { count: row?.periods ?? 0, firstCreatedAtText: row?.first_created ?? null },
        counts: {
          orders: orders?.n ?? 0,
          executions: executions?.n ?? 0,
          beforeActivation: (orders?.before ?? 0) + (executions?.before ?? 0),
          afterNow: (orders?.after ?? 0) + (executions?.after ?? 0),
        },
        lastActivity,
        mapped: mappedAccounts.has(account.id),
        adopted: adoptedAccounts.has(account.id),
        lifecycleOfChallengeMappedElsewhere:
          lifecycle !== undefined && lifecycle.trading_account_id !== account.id,
        otherLiveAccountsOfChallenge: otherLiveBy.get(account.id) ?? 0,
        nowText,
      }),
    );
  }
  return entries;
}

/** Legacy obligations that need a disposition: every DUE row and every REVIEW row (design 5.3). */
export async function readObligationEntries(q: Queryable): Promise<AdoptionObligationEntry[]> {
  const rows = (
    await q.query<
      {
        id: string;
        subscription_id: string;
        state: "DUE" | "REVIEW";
        amount: string;
        issued: boolean;
        invoice_id: string | null;
      } & QueryResultRow
    >(
      `SELECT o.id::text, o.subscription_id::text, o.state, o.amount::text AS amount,
              (o.invoice_issued_at IS NOT NULL) AS issued,
              (SELECT COALESCE(p.provider_reference, p.public_payment_id) FROM payments p
                WHERE p.billing_obligation_id = o.id ORDER BY p.created_at DESC, p.id DESC LIMIT 1) AS invoice_id
         FROM billing_obligations o
        WHERE o.purchased_weeks IS NULL AND o.state IN ('DUE', 'REVIEW')
        ORDER BY o.id`,
      [],
    )
  ).rows;
  return rows.map((row) => {
    let disposition: LegacyObligationDisposition | null;
    if (row.state === "REVIEW") disposition = "REVIEW_RETAINED";
    else if (!row.issued) disposition = "NOT_ISSUED_RETIRED";
    else disposition = row.invoice_id !== null ? "ISSUED_UNPAID_RETAIN_IF_PAID" : null;
    return {
      obligationId: row.id,
      subscriptionId: row.subscription_id,
      state: row.state,
      amount: row.amount,
      invoiceId: disposition === "ISSUED_UNPAID_RETAIN_IF_PAID" ? row.invoice_id : null,
      disposition,
    };
  });
}

/** Volatile operator facts: never part of the hash. Also the drain facts that block freeze (R9). */
export async function readAdoptionReview(q: Queryable): Promise<AdoptionReview> {
  const scalar = async (sql: string): Promise<number> =>
    Number((await q.query<{ n: number } & QueryResultRow>(sql, [])).rows[0]?.n ?? 0);
  const lockedWithExposure = (
    await q.query<{ id: string } & QueryResultRow>(
      `SELECT a.id::text FROM trading_accounts a
        WHERE a.status = 'LOCKED'
          AND (EXISTS (SELECT 1 FROM positions p WHERE p.trading_account_id = a.id AND p.status IN ('OPEN', 'CLOSING'))
            OR EXISTS (SELECT 1 FROM orders o WHERE o.trading_account_id = a.id AND o.status IN ('PENDING', 'ACCEPTED', 'TRIGGERED')))
        ORDER BY a.id`,
      [],
    )
  ).rows.map((row) => row.id);
  const inFlightPayouts = (
    await q.query<{ id: string; status: string; funded_account_id: string } & QueryResultRow>(
      `SELECT id::text, status, funded_account_id::text FROM payout_requests
        WHERE status IN ('REQUESTED', 'UNDER_REVIEW', 'APPROVED', 'PROCESSING') AND funded_account_id IS NOT NULL
        ORDER BY id`,
      [],
    )
  ).rows.map((row) => ({
    payoutId: row.id,
    status: row.status,
    fundedAccountId: row.funded_account_id,
  }));
  const breachProcessingAccounts = (
    await q.query<{ id: string } & QueryResultRow>(
      `SELECT id::text FROM trading_accounts WHERE status = 'BREACH_PROCESSING' ORDER BY id`,
      [],
    )
  ).rows.map((row) => row.id);
  const pendingReviewAccounts = (
    await q.query<{ id: string } & QueryResultRow>(
      `SELECT DISTINCT a.trading_account_id::text AS id
         FROM challenge_phase_attempts a
         JOIN trading_accounts t ON t.id = a.trading_account_id
        WHERE a.status = 'PENDING_ADMIN_REVIEW' AND t.status IN ('ACTIVE', 'LOCKED')
          AND NOT EXISTS (SELECT 1 FROM account_lifecycle_accounts m WHERE m.trading_account_id = a.trading_account_id)
        ORDER BY 1`,
      [],
    )
  ).rows.map((row) => row.id);
  return {
    lockedWithExposure,
    inFlightPayouts,
    breachProcessingAccounts,
    openLegacyBreachClaims: await scalar(
      `SELECT count(*)::int AS n FROM risk_breaches WHERE rule_type = 'FUNDED_INACTIVITY' AND status IN ('CLAIMED', 'PROCESSING')`,
    ),
    pendingReviewAccounts,
    nonFinalPayments: await scalar(
      `SELECT count(*)::int AS n FROM payments WHERE status IN ('CREATED', 'CREATE_UNKNOWN', 'DETECTED', 'CONFIRMING')`,
    ),
    legacyIntentsOpen:
      (await scalar(
        `SELECT count(*)::int AS n FROM friday_close_intents WHERE state IN ('PENDING', 'PROCESSING', 'UNRESOLVED')`,
      )) +
      (await scalar(`SELECT count(*)::int AS n FROM funded_news_intents WHERE state = 'PENDING'`)) +
      (await scalar(
        `SELECT count(*)::int AS n FROM funded_news_restrictions WHERE state = 'LOCKED'`,
      )),
    fundedActivationObligationsOpen: await scalar(
      `SELECT count(*)::int AS n FROM billing_obligations WHERE purpose = 'FUNDED_ACTIVATION' AND state = 'DUE'`,
    ),
  };
}

const CLASSES: readonly AdoptionClass[] = [
  "ADOPT_OPEN",
  "QUARANTINE_BLOCKING",
  "QUARANTINE_NONBLOCKING",
  "EXCLUDED",
];

export function countClasses(
  accounts: readonly AdoptionAccountEntry[],
): Readonly<Record<AdoptionClass, number>> {
  const counts = Object.fromEntries(CLASSES.map((klass) => [klass, 0])) as Record<
    AdoptionClass,
    number
  >;
  for (const entry of accounts) counts[entry.class] += 1;
  return counts;
}

/** Builds the manifest from any queryable (the caller owns the snapshot/isolation). */
export async function buildAdoptionManifestFrom(q: Queryable): Promise<AdoptionManifest> {
  const nowText = await readNowText(q);
  const accounts = await readAccountEntries(q, { nowText });
  const obligations = await readObligationEntries(q);
  const manifest: AdoptionManifestDocument = {
    manifestVersion: ROLLING_ADOPTION_MANIFEST_VERSION,
    accounts,
    obligations,
    classCounts: countClasses(accounts),
  };
  const review = await readAdoptionReview(q);
  return { manifest, manifestSha256: sha256Hex(canonicalJson(manifest)), review };
}

/** Runs `work` in one transaction on its own pooled connection (BEGIN ... COMMIT, ROLLBACK on error). */
export async function inPoolTransaction<T>(
  pool: Pool,
  options: {
    isolation?: "READ COMMITTED" | "REPEATABLE READ";
    readOnly?: boolean;
    lockTimeoutMs?: number;
  },
  work: (q: Queryable) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(
      `BEGIN ISOLATION LEVEL ${options.isolation ?? "READ COMMITTED"}${options.readOnly ? " READ ONLY" : ""}`,
    );
    if (options.lockTimeoutMs !== undefined)
      await client.query("SELECT set_config('lock_timeout', $1, true)", [
        `${options.lockTimeoutMs}ms`,
      ]);
    const q: Queryable = {
      query: <Row extends QueryResultRow>(text: string, parameters: readonly unknown[] = []) =>
        client.query<Row>(text, [...parameters]),
    };
    const result = await work(q);
    await client.query("COMMIT");
    return result;
  } catch (error: unknown) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // The connection is already unusable; surface the original failure.
    }
    throw error;
  } finally {
    client.release();
  }
}

/** Read-only REPEATABLE READ manifest (design step 2). */
export async function buildAdoptionManifest(pool: Pool): Promise<AdoptionManifest> {
  return inPoolTransaction(pool, { isolation: "REPEATABLE READ", readOnly: true }, (q) =>
    buildAdoptionManifestFrom(q),
  );
}

// ---------------------------------------------------------------------------------------------
// Runtime guards shared with the CLI (R11)
// ---------------------------------------------------------------------------------------------

export type AdoptionRunnerCommand =
  "manifest" | "freeze" | "adopt" | "verify" | "activate" | "abort" | "bootstrap-empty";

export class AdoptionRunnerRefusedError extends Error {
  constructor(
    readonly code:
      | "ADOPTION_ENVIRONMENT_REFUSED"
      | "ADOPTION_DATABASE_MISMATCH"
      | "ADOPTION_MIGRATION_COUNT_MISMATCH"
      | "ADOPTION_MANIFEST_SHA_REQUIRED"
      | "ADOPTION_EXPECTATION_REQUIRED"
      | "ADOPTION_BOOTSTRAP_NOT_EMPTY",
    detail: string,
  ) {
    super(`${code}: ${detail}`);
    this.name = "AdoptionRunnerRefusedError";
  }
}

export interface AdoptionRunnerGuardInput {
  readonly command: AdoptionRunnerCommand;
  readonly appEnv: string | undefined;
  readonly currentDatabase: string;
  readonly appliedMigrations: number;
  readonly expectDatabase: string | undefined;
  readonly expectMigrations: number | undefined;
  readonly manifestSha256: string | undefined;
  /** The operator's typed confirmation of the environment (`--confirm-environment`); only staging and production read it. */
  readonly confirmEnvironment?: string | undefined;
}

const SHA256 = /^[0-9a-f]{64}$/;
const KNOWN_ENVIRONMENTS: ReadonlySet<string> = new Set(["local", "test", "staging", "production"]);

/**
 * Environment rule (DEPLOY-BOOT design B):
 *   - `bootstrap-empty` is allowed in every environment: it refuses by itself unless the database holds nothing to adopt;
 *   - every other command runs in local and test as before;
 *   - in staging and production every other command also needs `--confirm-environment <APP_ENV>` equal to the configured APP_ENV;
 *   - anything else (an unset or unknown APP_ENV) is refused.
 * The database name, migration count and (adopt, activate) reviewed manifest sha256 guards below apply to every environment.
 */
export function assertAdoptionRunnerGuards(input: AdoptionRunnerGuardInput): void {
  if (input.command !== "bootstrap-empty" && input.appEnv !== "local" && input.appEnv !== "test") {
    if (input.appEnv !== "staging" && input.appEnv !== "production")
      throw new AdoptionRunnerRefusedError(
        "ADOPTION_ENVIRONMENT_REFUSED",
        "the adoption runner needs APP_ENV local, test, staging or production",
      );
    if (input.confirmEnvironment !== input.appEnv)
      throw new AdoptionRunnerRefusedError(
        "ADOPTION_ENVIRONMENT_REFUSED",
        `APP_ENV is ${input.appEnv}: pass --confirm-environment ${input.appEnv} (equal to APP_ENV) to run ${input.command} on a reviewed cutover`,
      );
  }
  if (input.command === "bootstrap-empty" && !KNOWN_ENVIRONMENTS.has(input.appEnv ?? ""))
    throw new AdoptionRunnerRefusedError(
      "ADOPTION_ENVIRONMENT_REFUSED",
      "APP_ENV must be local, test, staging or production",
    );
  if (input.expectDatabase === undefined || input.expectMigrations === undefined)
    throw new AdoptionRunnerRefusedError(
      "ADOPTION_EXPECTATION_REQUIRED",
      "--expect-database and --expect-migrations are required",
    );
  if (input.expectDatabase !== input.currentDatabase)
    throw new AdoptionRunnerRefusedError(
      "ADOPTION_DATABASE_MISMATCH",
      `expected database ${input.expectDatabase}, connected to ${input.currentDatabase}`,
    );
  if (input.expectMigrations !== input.appliedMigrations)
    throw new AdoptionRunnerRefusedError(
      "ADOPTION_MIGRATION_COUNT_MISMATCH",
      `expected ${input.expectMigrations} applied migrations, found ${input.appliedMigrations}`,
    );
  if (
    (input.command === "adopt" || input.command === "activate") &&
    (input.manifestSha256 === undefined || !SHA256.test(input.manifestSha256))
  )
    throw new AdoptionRunnerRefusedError(
      "ADOPTION_MANIFEST_SHA_REQUIRED",
      `${input.command} requires --manifest-sha256 of the reviewed manifest`,
    );
}

export async function readRunnerFacts(
  q: Queryable,
): Promise<{ currentDatabase: string; appliedMigrations: number }> {
  const row = (
    await q.query<{ db: string; n: string } & QueryResultRow>(
      `SELECT current_database() AS db, (SELECT count(*)::text FROM drizzle.__drizzle_migrations) AS n`,
      [],
    )
  ).rows[0];
  if (!row) throw new Error("ADOPTION_RUNNER_FACTS_UNAVAILABLE");
  return { currentDatabase: row.db, appliedMigrations: Number(row.n) };
}

// ---------------------------------------------------------------------------------------------
// CLI argument parsing (pure, unit-tested; the script only dispatches)
// ---------------------------------------------------------------------------------------------

export interface RollingAdoptionCliArguments {
  readonly command: AdoptionRunnerCommand;
  readonly expectDatabase: string | undefined;
  readonly expectMigrations: number | undefined;
  readonly manifestSha256: string | undefined;
  readonly out: string | undefined;
  readonly confirmEnvironment: string | undefined;
}

const CLI_COMMANDS: readonly AdoptionRunnerCommand[] = [
  "manifest",
  "freeze",
  "adopt",
  "verify",
  "activate",
  "abort",
  "bootstrap-empty",
];

export function parseRollingAdoptionArguments(
  argv: readonly string[],
): RollingAdoptionCliArguments {
  const [command, ...rest] = argv;
  if (command === undefined || !(CLI_COMMANDS as readonly string[]).includes(command))
    throw new Error(
      `usage: rolling-adoption <${CLI_COMMANDS.join("|")}> --expect-database <name> --expect-migrations <n> [--manifest-sha256 <hex>] [--out <file>] [--confirm-environment <APP_ENV>]`,
    );
  const values = new Map<string, string>();
  for (let index = 0; index < rest.length; index += 2) {
    const flag = rest[index];
    const value = rest[index + 1];
    if (
      flag === undefined ||
      !flag.startsWith("--") ||
      value === undefined ||
      value.startsWith("--")
    )
      throw new Error(`argument ${flag ?? "<missing>"} needs a value`);
    if (values.has(flag)) throw new Error(`argument ${flag} was given twice`);
    values.set(flag, value);
  }
  const known = new Set([
    "--expect-database",
    "--expect-migrations",
    "--manifest-sha256",
    "--out",
    "--confirm-environment",
  ]);
  for (const flag of values.keys())
    if (!known.has(flag)) throw new Error(`unknown argument ${flag}`);
  const migrations = values.get("--expect-migrations");
  if (migrations !== undefined && !/^\d{1,6}$/.test(migrations))
    throw new Error("--expect-migrations must be a non-negative integer");
  return {
    command: command as AdoptionRunnerCommand,
    expectDatabase: values.get("--expect-database"),
    expectMigrations: migrations === undefined ? undefined : Number(migrations),
    manifestSha256: values.get("--manifest-sha256"),
    out: values.get("--out"),
    confirmEnvironment: values.get("--confirm-environment"),
  };
}
