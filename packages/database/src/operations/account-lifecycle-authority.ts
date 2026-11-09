import { randomUUID } from "node:crypto";
import type { Pool, QueryResultRow } from "pg";
import {
  ACCOUNT_LIFECYCLE_OUTBOX_AGGREGATE_TYPE,
  ACCOUNT_LIFECYCLE_SCHEMA_VERSION,
  canonicalizeAccountLifecycleTerminalReasons,
  type AccountActivityActorClass,
  type AccountActivityEventKind,
  type AccountActivitySourceType,
  type AccountLifecycleEventName,
  type AccountLifecycleHoldReason,
  type AccountLifecycleState,
  type AccountLifecycleTerminalReason,
} from "@propfirm/contracts/account-lifecycle";
import { withTransaction, type DatabaseTransaction } from "../transactions/index.js";

/**
 * PV-ROLLING-MODEL-002 Phase 3: the single writer for lifecycle deadlines (T04, T06, T07, T15),
 * the activation primitive and the command-side gate.
 *
 * Every function takes an open transaction and never opens one (spec 7.2); only
 * `processDueLifecycle` receives a Pool. Deadlines and terminal instants are database text
 * ('YYYY-MM-DDTHH24:MI:SS.USZ', UTC, six digits) so microseconds survive and string order equals
 * chronological order. Nothing here imports Redis, a queue, HTTP or Nest code.
 *
 * Global lock order for every lifecycle writer (a subset, always in this order):
 * trading_accounts (current) -> funded_accounts -> funded_account_instances (current) -> users
 *   -> account_lifecycles -> weekly_subscriptions -> holds / activity events / intents / outbox.
 */

const INSTANT_FORMAT = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;
const INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const REASON_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
const TERMINAL_WINDOW_INTERVAL = "interval '240 hours'";

function instantSql(expression: string): string {
  return `to_char((${expression}) AT TIME ZONE 'UTC', ${INSTANT_FORMAT})`;
}

function assertInstantText(value: string): string {
  if (!INSTANT_PATTERN.test(value)) throw new Error("LIFECYCLE_INSTANT_INVALID");
  return value;
}

function dateFromInstantText(text: string): Date {
  assertInstantText(text);
  return new Date(`${text.slice(0, 23)}Z`);
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function conflict(message: string): Error {
  return Object.assign(new Error(message), { code: "40001" });
}

// ---------------------------------------------------------------------------------------------
// 3.1 Types and instants
// ---------------------------------------------------------------------------------------------

/** A database instant kept as text so microseconds survive. */
export interface DbInstant {
  readonly text: string;
  readonly date: Date;
}

/** One clock call: `text` and `date` are the same instant. Never `now()` (P2D DD-06). */
export async function readDatabaseRiskNow(tx: DatabaseTransaction): Promise<DbInstant> {
  const row = (
    await tx.query<{ text: string } & QueryResultRow>(
      `SELECT ${instantSql("t.at")} AS text FROM (SELECT public.prop_venturas_risk_now() AS at) t`,
      [],
    )
  ).rows[0];
  if (!row) throw new Error("LIFECYCLE_CLOCK_UNAVAILABLE");
  return { text: assertInstantText(row.text), date: dateFromInstantText(row.text) };
}

export interface LockedAccountLifecycle {
  readonly id: string;
  readonly scope: "EVALUATION" | "FUNDED";
  readonly challengeId: string | null;
  readonly fundedAccountId: string | null;
  readonly state: AccountLifecycleState;
  readonly version: bigint;
  readonly activatedAtText: string | null;
  readonly lastActivityAtText: string | null;
  readonly inactivityDeadlineText: string | null;
  readonly terminalEffectiveText: string | null;
  readonly terminalReasons: readonly AccountLifecycleTerminalReason[] | null;
  readonly currentTradingAccountId: string;
  readonly currentOrdinal: number;
}

export type SubscriptionCoverage =
  | { readonly kind: "NONE" }
  | { readonly kind: "UNRESOLVED_LEGACY_SHARED"; readonly subscriptionId: string }
  | {
      readonly kind: "RESOLVED";
      readonly subscriptionId: string;
      readonly paidThroughText: string | null;
      readonly unpaidDeadlineText: string | null;
    };

interface LifecycleRow extends QueryResultRow {
  id: string;
  scope: "EVALUATION" | "FUNDED";
  challenge_id: string | null;
  funded_account_id: string | null;
  state: AccountLifecycleState;
  version: string;
  activated_at_text: string | null;
  last_activity_at_text: string | null;
  inactivity_deadline_text: string | null;
  terminal_effective_text: string | null;
  terminal_reasons: AccountLifecycleTerminalReason[] | null;
}

const LIFECYCLE_COLUMNS = `id, scope, challenge_id, funded_account_id, state, version::text AS version,
  ${instantSql("activated_at")} AS activated_at_text,
  ${instantSql("last_qualifying_activity_at")} AS last_activity_at_text,
  ${instantSql("inactivity_deadline_at")} AS inactivity_deadline_text,
  ${instantSql("terminal_effective_at")} AS terminal_effective_text,
  terminal_reasons`;

function mapLifecycle(
  row: LifecycleRow,
  current: { tradingAccountId: string; ordinal: number },
): LockedAccountLifecycle {
  return {
    id: row.id,
    scope: row.scope,
    challengeId: row.challenge_id,
    fundedAccountId: row.funded_account_id,
    state: row.state,
    version: BigInt(row.version),
    activatedAtText: row.activated_at_text,
    lastActivityAtText: row.last_activity_at_text,
    inactivityDeadlineText: row.inactivity_deadline_text,
    terminalEffectiveText: row.terminal_effective_text,
    terminalReasons: row.terminal_reasons,
    currentTradingAccountId: current.tradingAccountId,
    currentOrdinal: current.ordinal,
  };
}

// ---------------------------------------------------------------------------------------------
// 3.2 Locks
// ---------------------------------------------------------------------------------------------

async function readCurrentMapping(
  tx: DatabaseTransaction,
  lifecycleId: string,
): Promise<{ tradingAccountId: string; ordinal: number }> {
  const row = (
    await tx.query<{ trading_account_id: string; ordinal: number } & QueryResultRow>(
      `SELECT trading_account_id, ordinal FROM account_lifecycle_accounts
        WHERE lifecycle_id=$1 ORDER BY ordinal DESC LIMIT 1`,
      [lifecycleId],
    )
  ).rows[0];
  if (!row) throw new Error("ACCOUNT_LIFECYCLE_UNMAPPED");
  return { tradingAccountId: row.trading_account_id, ordinal: row.ordinal };
}

async function lockLifecycleRow(
  tx: DatabaseTransaction,
  lifecycleId: string,
): Promise<LockedAccountLifecycle | null> {
  const row = (
    await tx.query<LifecycleRow>(
      `SELECT ${LIFECYCLE_COLUMNS} FROM account_lifecycles WHERE id=$1 FOR UPDATE`,
      [lifecycleId],
    )
  ).rows[0];
  if (!row) return null;
  // Consistent after the lock: every mapping writer holds the lifecycle lock (P2D 4.2.1).
  const current = await readCurrentMapping(tx, lifecycleId);
  return mapLifecycle(row, current);
}

/**
 * Engine and command path. Takes (idempotently) the trading_accounts lock, then the lifecycle
 * lock. Returns null when the account has no mapping (layer-1 inertness).
 */
export async function lockAccountLifecycle(
  tx: DatabaseTransaction,
  tradingAccountId: string,
): Promise<LockedAccountLifecycle | null> {
  const mapped = (
    await tx.query<{ lifecycle_id: string } & QueryResultRow>(
      "SELECT lifecycle_id, ordinal FROM account_lifecycle_accounts WHERE trading_account_id=$1",
      [tradingAccountId],
    )
  ).rows[0];
  if (!mapped) return null;
  await tx.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [tradingAccountId]);
  return lockLifecycleRow(tx, mapped.lifecycle_id);
}

/**
 * Billing path (`lockBillingSubscription`): lock the mapped lifecycle row only. Steps 1 and 3 of
 * `lockAccountLifecycle`; without a mapping it costs one primary-key read and takes no lock.
 */
export async function lockAccountLifecycleForBilling(
  tx: DatabaseTransaction,
  tradingAccountId: string,
): Promise<void> {
  const mapped = (
    await tx.query<{ lifecycle_id: string } & QueryResultRow>(
      "SELECT lifecycle_id FROM account_lifecycle_accounts WHERE trading_account_id=$1",
      [tradingAccountId],
    )
  ).rows[0];
  if (!mapped) return;
  await tx.query("SELECT id FROM account_lifecycles WHERE id=$1 FOR UPDATE", [mapped.lifecycle_id]);
}

interface Discovered {
  lifecycleId: string;
  scope: "EVALUATION" | "FUNDED";
  challengeId: string | null;
  fundedAccountId: string | null;
  tradingAccountId: string;
  instanceId: string | null;
  userId: string | null;
}

async function discoverAuthority(
  tx: DatabaseTransaction,
  ref: { by: "lifecycle"; lifecycleId: string } | { by: "account"; tradingAccountId: string },
): Promise<Discovered | null> {
  let lifecycleId: string;
  if (ref.by === "lifecycle") {
    lifecycleId = ref.lifecycleId;
  } else {
    const mapped = (
      await tx.query<{ lifecycle_id: string } & QueryResultRow>(
        "SELECT lifecycle_id FROM account_lifecycle_accounts WHERE trading_account_id=$1",
        [ref.tradingAccountId],
      )
    ).rows[0];
    if (!mapped) return null;
    lifecycleId = mapped.lifecycle_id;
  }
  const row = (
    await tx.query<
      {
        scope: "EVALUATION" | "FUNDED";
        challenge_id: string | null;
        funded_account_id: string | null;
        trading_account_id: string | null;
        instance_id: string | null;
        user_id: string | null;
      } & QueryResultRow
    >(
      `SELECT l.scope, l.challenge_id, l.funded_account_id,
              m.trading_account_id,
              (SELECT i.id FROM funded_account_instances i WHERE i.funded_account_id=l.funded_account_id
                ORDER BY i.instance_number DESC LIMIT 1) AS instance_id,
              (SELECT a.user_id FROM trading_accounts a WHERE a.id=m.trading_account_id) AS user_id
         FROM account_lifecycles l
         LEFT JOIN LATERAL (SELECT x.trading_account_id FROM account_lifecycle_accounts x
                             WHERE x.lifecycle_id=l.id ORDER BY x.ordinal DESC LIMIT 1) m ON true
        WHERE l.id=$1`,
      [lifecycleId],
    )
  ).rows[0];
  if (!row || !row.trading_account_id) return null;
  return {
    lifecycleId,
    scope: row.scope,
    challengeId: row.challenge_id,
    fundedAccountId: row.funded_account_id,
    tradingAccountId: row.trading_account_id,
    instanceId: row.instance_id,
    userId: row.user_id,
  };
}

/** Sweep, billing and admin path: the full chain, optionally with the subscription row. */
export async function lockLifecycleAuthority(
  tx: DatabaseTransaction,
  ref: { by: "lifecycle"; lifecycleId: string } | { by: "account"; tradingAccountId: string },
  options: { subscription: boolean },
): Promise<{ lifecycle: LockedAccountLifecycle; coverage: SubscriptionCoverage } | null> {
  const discovered = await discoverAuthority(tx, ref);
  if (!discovered) return null;
  await tx.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [
    discovered.tradingAccountId,
  ]);
  if (discovered.fundedAccountId) {
    await tx.query("SELECT id FROM funded_accounts WHERE id=$1 FOR UPDATE", [
      discovered.fundedAccountId,
    ]);
    if (discovered.instanceId)
      await tx.query("SELECT id FROM funded_account_instances WHERE id=$1 FOR UPDATE", [
        discovered.instanceId,
      ]);
  }
  if (discovered.userId)
    await tx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [discovered.userId]);
  const lifecycle = await lockLifecycleRow(tx, discovered.lifecycleId);
  if (!lifecycle) return null;
  const current = await discoverAuthority(tx, { by: "lifecycle", lifecycleId: lifecycle.id });
  if (
    !current ||
    current.tradingAccountId !== discovered.tradingAccountId ||
    current.instanceId !== discovered.instanceId ||
    current.userId !== discovered.userId
  )
    throw conflict("LIFECYCLE_AUTHORITY_CHANGED");
  const coverage = await readSubscriptionCoverage(tx, lifecycle, { lock: options.subscription });
  return { lifecycle, coverage };
}

// ---------------------------------------------------------------------------------------------
// 3.3 Coverage reader and the N4 rule
// ---------------------------------------------------------------------------------------------

/**
 * Reads canonical paid coverage from `weekly_subscriptions.paid_through` only. `billing_state`
 * and the old `billing_periods` are never read (a cached status cannot override timestamps).
 * N4: a row carrying both an evaluation and a funded target is a legacy shared row and is never
 * read as entitlement for either lifecycle.
 */
export async function readSubscriptionCoverage(
  tx: DatabaseTransaction,
  lifecycle: LockedAccountLifecycle,
  options: { lock: boolean },
): Promise<SubscriptionCoverage> {
  const evaluation = lifecycle.scope === "EVALUATION";
  const targetId = evaluation ? lifecycle.challengeId : lifecycle.fundedAccountId;
  if (!targetId) return { kind: "NONE" };
  const row = (
    await tx.query<
      {
        id: string;
        shared: boolean;
        paid_through_text: string | null;
        unpaid_deadline_text: string | null;
      } & QueryResultRow
    >(
      `SELECT s.id,
              (s.evaluation_challenge_id IS NOT NULL AND s.funded_account_id IS NOT NULL) AS shared,
              ${instantSql("s.paid_through")} AS paid_through_text,
              ${instantSql(`s.paid_through + ${TERMINAL_WINDOW_INTERVAL}`)} AS unpaid_deadline_text
         FROM weekly_subscriptions s
        WHERE ${evaluation ? "s.evaluation_challenge_id" : "s.funded_account_id"} = $1
        ${options.lock ? "FOR UPDATE" : ""}`,
      [targetId],
    )
  ).rows[0];
  if (!row) return { kind: "NONE" };
  if (row.shared) return { kind: "UNRESOLVED_LEGACY_SHARED", subscriptionId: row.id };
  return {
    kind: "RESOLVED",
    subscriptionId: row.id,
    paidThroughText: row.paid_through_text,
    unpaidDeadlineText: row.unpaid_deadline_text,
  };
}

// ---------------------------------------------------------------------------------------------
// 3.4 Pure deadline decision
// ---------------------------------------------------------------------------------------------

export type DeadlineDecision =
  | { kind: "CLEAR"; coverage: "PENDING" | "ACTIVE" | "UNRESOLVED" }
  | { kind: "EXPIRED"; paidThroughText: string; unpaidDeadlineText: string }
  | { kind: "TERMINAL"; reasons: AccountLifecycleTerminalReason[]; effectiveText: string };

export function decideLifecycleDeadlines(input: {
  nowText: string;
  inactivityDeadlineText: string;
  coverage: SubscriptionCoverage;
}): DeadlineDecision {
  const now = assertInstantText(input.nowText);
  const inactivityDeadline = assertInstantText(input.inactivityDeadlineText);
  const coverage = input.coverage;
  let paidThrough: string | null = null;
  let unpaidDeadline: string | null = null;
  if (coverage.kind === "RESOLVED" && coverage.paidThroughText !== null) {
    paidThrough = assertInstantText(coverage.paidThroughText);
    if (coverage.unpaidDeadlineText === null) throw new Error("LIFECYCLE_INSTANT_INVALID");
    unpaidDeadline = assertInstantText(coverage.unpaidDeadlineText);
  }
  const inactivityDue = now >= inactivityDeadline;
  const unpaidDue = unpaidDeadline !== null && now >= unpaidDeadline;
  if (inactivityDue || unpaidDue) {
    const reasons: AccountLifecycleTerminalReason[] = [];
    const due: string[] = [];
    if (inactivityDue) {
      reasons.push("INACTIVITY");
      due.push(inactivityDeadline);
    }
    if (unpaidDue && unpaidDeadline !== null) {
      reasons.push("UNPAID_EXPIRY");
      due.push(unpaidDeadline);
    }
    const effectiveText = due.reduce((earliest, value) => (value < earliest ? value : earliest));
    return {
      kind: "TERMINAL",
      reasons: canonicalizeAccountLifecycleTerminalReasons(reasons),
      effectiveText,
    };
  }
  if (paidThrough !== null && unpaidDeadline !== null && now >= paidThrough)
    return { kind: "EXPIRED", paidThroughText: paidThrough, unpaidDeadlineText: unpaidDeadline };
  if (coverage.kind !== "RESOLVED") return { kind: "CLEAR", coverage: "UNRESOLVED" };
  return { kind: "CLEAR", coverage: paidThrough === null ? "PENDING" : "ACTIVE" };
}

// ---------------------------------------------------------------------------------------------
// Outbox helper
// ---------------------------------------------------------------------------------------------

async function insertLifecycleOutbox(
  tx: DatabaseTransaction,
  input: {
    eventType: AccountLifecycleEventName;
    lifecycleId: string;
    aggregateVersion: bigint;
    operationId: string;
    correlationId: string;
    now: DbInstant;
    extra: Record<string, unknown>;
  },
): Promise<void> {
  const payload = {
    eventType: input.eventType,
    schemaVersion: ACCOUNT_LIFECYCLE_SCHEMA_VERSION,
    operationId: input.operationId,
    aggregateId: input.lifecycleId,
    aggregateVersion: input.aggregateVersion.toString(),
    correlationId: input.correlationId,
    occurredAt: input.now.text,
    ...input.extra,
  };
  await tx.query(
    `INSERT INTO outbox_messages
       (id, event_type, aggregate_type, aggregate_id, payload, created_at, available_at, attempt_count)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::timestamptz, $6::timestamptz, 0)`,
    [
      randomUUID(),
      input.eventType,
      ACCOUNT_LIFECYCLE_OUTBOX_AGGREGATE_TYPE,
      input.lifecycleId,
      JSON.stringify(payload),
      input.now.text,
    ],
  );
}

// ---------------------------------------------------------------------------------------------
// 3.5 enforceLifecycleDeadlines
// ---------------------------------------------------------------------------------------------

export type LifecycleDeadlineOutcome =
  | {
      kind: "CLEAR";
      now: DbInstant;
      coverage: "PENDING" | "ACTIVE" | "UNRESOLVED";
      lifecycle: LockedAccountLifecycle;
    }
  | { kind: "EXPIRED"; now: DbInstant; lifecycle: LockedAccountLifecycle; materialized: boolean }
  | {
      kind: "TERMINAL_COMMITTED";
      now: DbInstant;
      reasons: AccountLifecycleTerminalReason[];
      effectiveText: string;
      intentId: string | null;
    }
  | { kind: "ALREADY_TERMINAL"; state: "PERMANENTLY_CLOSED"; lifecycle: LockedAccountLifecycle }
  | { kind: "COMPLETED"; lifecycle: LockedAccountLifecycle }
  | { kind: "NOT_ACTIVATED"; lifecycle: LockedAccountLifecycle };

/**
 * The shared "apply due deadlines first" step. The caller holds the lifecycle lock. It never
 * throws for a due deadline: `TERMINAL_COMMITTED` and `EXPIRED` are normal returns so the caller
 * can commit and then refuse. A caller must not wrap it in a try that rolls back.
 */
export async function enforceLifecycleDeadlines(
  tx: DatabaseTransaction,
  lifecycle: LockedAccountLifecycle,
  options: { coverage: SubscriptionCoverage },
): Promise<LifecycleDeadlineOutcome> {
  const now = await readDatabaseRiskNow(tx);
  if (lifecycle.state === "COMPLETED") return { kind: "COMPLETED", lifecycle };
  if (lifecycle.state === "PERMANENTLY_CLOSED")
    return { kind: "ALREADY_TERMINAL", state: "PERMANENTLY_CLOSED", lifecycle };
  if (lifecycle.state === "PENDING_ACTIVATION") return { kind: "NOT_ACTIVATED", lifecycle };
  if (lifecycle.inactivityDeadlineText === null) throw new Error("LIFECYCLE_INSTANT_INVALID");
  const decision = decideLifecycleDeadlines({
    nowText: now.text,
    inactivityDeadlineText: lifecycle.inactivityDeadlineText,
    coverage: options.coverage,
  });
  if (decision.kind === "TERMINAL") {
    const terminal = await terminateAccountLifecycle(tx, lifecycle, {
      reasons: decision.reasons,
      effectiveText: decision.effectiveText,
      now,
    });
    return {
      kind: "TERMINAL_COMMITTED",
      now,
      reasons: terminal.reasons,
      effectiveText: terminal.effectiveText,
      intentId: terminal.intentId,
    };
  }
  if (decision.kind === "EXPIRED") {
    const expiry = await materializeSubscriptionExpiry(tx, lifecycle, decision, now);
    return { kind: "EXPIRED", now, lifecycle, materialized: expiry.materialized };
  }
  return { kind: "CLEAR", now, coverage: decision.coverage, lifecycle };
}

// ---------------------------------------------------------------------------------------------
// 3.6 T04
// ---------------------------------------------------------------------------------------------

/**
 * N3: the hold key and the intent generation key are the same text, the canonical expired
 * coverage instant formatted by PostgreSQL. One generation per expiry; replays and released
 * generations are never recreated.
 */
export async function materializeSubscriptionExpiry(
  tx: DatabaseTransaction,
  lifecycle: LockedAccountLifecycle,
  decision: Extract<DeadlineDecision, { kind: "EXPIRED" }>,
  now: DbInstant,
): Promise<{
  materialized: boolean;
  holdId: string | null;
  intentId: string | null;
  generationKey: string;
}> {
  const generationKey = assertInstantText(decision.paidThroughText);
  const existing = await tx.query(
    `SELECT status FROM account_lifecycle_holds
      WHERE lifecycle_id=$1 AND reason='SUBSCRIPTION_EXPIRY' AND source_operation_key=$2`,
    [lifecycle.id, generationKey],
  );
  if (existing.rowCount)
    return { materialized: false, holdId: null, intentId: null, generationKey };
  const hold = await tx.query<{ id: string } & QueryResultRow>(
    `INSERT INTO account_lifecycle_holds
       (id, lifecycle_id, reason, source_operation_key, status, version)
     VALUES ($1, $2, 'SUBSCRIPTION_EXPIRY', $3, 'ACTIVE', 0)
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [randomUUID(), lifecycle.id, generationKey],
  );
  const holdId = hold.rows[0]?.id ?? null;
  if (!holdId) return { materialized: false, holdId: null, intentId: null, generationKey };
  const intent = await tx.query<{ id: string } & QueryResultRow>(
    `INSERT INTO account_liquidation_intents
       (id, lifecycle_id, trading_account_id, cause, source_generation_key, required_at, state,
        available_at, attempts, version)
     VALUES ($1, $2, $3, 'SUBSCRIPTION_EXPIRY', $4, $5::timestamptz, 'REQUIRED', $6::timestamptz, 0, 0)
     ON CONFLICT (lifecycle_id, cause, source_generation_key) DO NOTHING
     RETURNING id`,
    [
      randomUUID(),
      lifecycle.id,
      lifecycle.currentTradingAccountId,
      generationKey,
      decision.paidThroughText,
      now.text,
    ],
  );
  const intentId = intent.rows[0]?.id ?? null;
  const correlationId = `expiry:${generationKey}`;
  await insertLifecycleOutbox(tx, {
    eventType: "AccountSubscriptionExpired",
    lifecycleId: lifecycle.id,
    aggregateVersion: lifecycle.version,
    operationId: holdId,
    correlationId,
    now,
    extra: {
      tradingAccountId: lifecycle.currentTradingAccountId,
      cause: "SUBSCRIPTION_EXPIRY",
      generationKey,
    },
  });
  if (intentId)
    await insertLifecycleOutbox(tx, {
      eventType: "AccountLiquidationRequired",
      lifecycleId: lifecycle.id,
      aggregateVersion: lifecycle.version,
      operationId: intentId,
      correlationId,
      now,
      extra: {
        tradingAccountId: lifecycle.currentTradingAccountId,
        cause: "SUBSCRIPTION_EXPIRY",
        generationKey,
      },
    });
  return { materialized: true, holdId, intentId, generationKey };
}

// ---------------------------------------------------------------------------------------------
// 3.7 T07 and T15
// ---------------------------------------------------------------------------------------------

/**
 * Terminal claim: lifecycle update first, then the ACCOUNT_TERMINATION duty, then outbox. Writes
 * nothing to trading_accounts, funded_accounts, risk_breaches or phase attempts (OI-1): the
 * lifecycle row is the sole terminal authority.
 */
export async function terminateAccountLifecycle(
  tx: DatabaseTransaction,
  lifecycle: LockedAccountLifecycle,
  input: {
    reasons: readonly AccountLifecycleTerminalReason[];
    effectiveText: string;
    now: DbInstant;
  },
): Promise<{
  kind: "TERMINAL_COMMITTED";
  intentId: string | null;
  reasons: AccountLifecycleTerminalReason[];
  effectiveText: string;
}> {
  const reasons = canonicalizeAccountLifecycleTerminalReasons(input.reasons);
  if (reasons.length === 0) throw new Error("LIFECYCLE_TERMINAL_REASONS_REQUIRED");
  let effectiveText = assertInstantText(input.effectiveText);
  // G2: an inactivity-only closure is effective exactly at the deadline read from the same row.
  if (reasons.length === 1 && reasons[0] === "INACTIVITY") {
    if (lifecycle.inactivityDeadlineText === null) throw new Error("LIFECYCLE_INSTANT_INVALID");
    effectiveText = lifecycle.inactivityDeadlineText;
  }
  const updated = await tx.query<{ version: string; recorded_at: string } & QueryResultRow>(
    `UPDATE account_lifecycles
        SET state='PERMANENTLY_CLOSED', terminal_effective_at=$2::timestamptz,
            terminal_reasons=$3::text[], version=version+1
      WHERE id=$1 AND state='OPEN' AND version=$4::bigint
      RETURNING version::text AS version, ${instantSql("terminal_recorded_at")} AS recorded_at`,
    [lifecycle.id, effectiveText, reasons, lifecycle.version.toString()],
  );
  const row = updated.rows[0];
  if (!row) throw conflict("LIFECYCLE_VERSION_CONFLICT");
  const intent = await tx.query<{ id: string } & QueryResultRow>(
    `INSERT INTO account_liquidation_intents
       (id, lifecycle_id, trading_account_id, cause, source_generation_key, required_at, state,
        available_at, attempts, version)
     VALUES ($1, $2, $3, 'ACCOUNT_TERMINATION', $4, $5::timestamptz, 'REQUIRED', $6::timestamptz, 0, 0)
     ON CONFLICT (lifecycle_id, cause, source_generation_key) DO NOTHING
     RETURNING id`,
    [
      randomUUID(),
      lifecycle.id,
      lifecycle.currentTradingAccountId,
      lifecycle.id,
      effectiveText,
      input.now.text,
    ],
  );
  let intentId = intent.rows[0]?.id ?? null;
  if (!intentId) {
    intentId =
      (
        await tx.query<{ id: string } & QueryResultRow>(
          `SELECT id FROM account_liquidation_intents
            WHERE lifecycle_id=$1 AND cause='ACCOUNT_TERMINATION' AND source_generation_key=$2`,
          [lifecycle.id, lifecycle.id],
        )
      ).rows[0]?.id ?? null;
  }
  const version = BigInt(row.version);
  const correlationId = `terminal:${lifecycle.id}`;
  await insertLifecycleOutbox(tx, {
    eventType: "AccountPermanentlyClosed",
    lifecycleId: lifecycle.id,
    aggregateVersion: version,
    operationId: lifecycle.id,
    correlationId,
    now: input.now,
    extra: {
      tradingAccountId: lifecycle.currentTradingAccountId,
      reasons,
      effectiveAt: effectiveText,
      recordedAt: row.recorded_at,
    },
  });
  if (intentId)
    await insertLifecycleOutbox(tx, {
      eventType: "AccountLiquidationRequired",
      lifecycleId: lifecycle.id,
      aggregateVersion: version,
      operationId: intentId,
      correlationId,
      now: input.now,
      extra: {
        tradingAccountId: lifecycle.currentTradingAccountId,
        cause: "ACCOUNT_TERMINATION",
        generationKey: lifecycle.id,
      },
    });
  return { kind: "TERMINAL_COMMITTED", intentId, reasons, effectiveText };
}

// ---------------------------------------------------------------------------------------------
// 3.8 T06
// ---------------------------------------------------------------------------------------------

export interface QualifyingActivityFacts {
  tradingAccountId: string;
  source:
    | { type: "ORDER"; orderId: string; orderType: string; status: string }
    | {
        type: "TRADE_EXECUTION";
        executionId: string;
        executionType: string;
        closeReason: string | null;
        viaPendingOrder: boolean;
      };
  /** orders.version for an order; 0 for an execution. */
  sourceVersion: bigint;
}

export interface ClassifiedActivity {
  sourceType: AccountActivitySourceType;
  sourceId: string;
  eventKind: AccountActivityEventKind;
  actorClass: AccountActivityActorClass;
  reasonCode: string;
}

const CLOSE_EXECUTION_TYPES = new Set(["CLOSE", "PARTIAL_CLOSE", "SL", "TP"]);

/** Pure, table-driven; mirrors guard G6 so the guard never refuses a classified event. */
export function classifyQualifyingActivity(
  facts: QualifyingActivityFacts,
): ClassifiedActivity | null {
  const source = facts.source;
  if (source.type === "ORDER") {
    if (source.status === "REJECTED") return null;
    if (!REASON_CODE_PATTERN.test(source.orderType)) return null;
    return {
      sourceType: "ORDER",
      sourceId: source.orderId,
      eventKind: "ORDER_ACCEPTED",
      actorClass: "TRADER",
      reasonCode: source.orderType,
    };
  }
  if (source.executionType === "OPEN") {
    if (source.closeReason !== null) return null;
    return {
      sourceType: "TRADE_EXECUTION",
      sourceId: source.executionId,
      eventKind: "TRADE_OPENED",
      actorClass: source.viaPendingOrder ? "TRADER_AUTOMATION" : "TRADER",
      reasonCode: "OPEN",
    };
  }
  if (CLOSE_EXECUTION_TYPES.has(source.executionType)) {
    if (source.closeReason === "MANUAL")
      return {
        sourceType: "TRADE_EXECUTION",
        sourceId: source.executionId,
        eventKind: "TRADE_CLOSED",
        actorClass: "TRADER",
        reasonCode: "MANUAL",
      };
    if (source.closeReason === "STOP_LOSS" || source.closeReason === "TAKE_PROFIT")
      return {
        sourceType: "TRADE_EXECUTION",
        sourceId: source.executionId,
        eventKind: "TRADE_CLOSED",
        actorClass: "TRADER_AUTOMATION",
        reasonCode: source.closeReason,
      };
  }
  return null;
}

export type ActivityOutcome =
  | { kind: "NO_LIFECYCLE" }
  | { kind: "NOT_QUALIFYING" }
  | {
      kind: "RECORDED";
      eventId: string;
      effectiveAtText: string;
      inactivityDeadlineText: string;
      advanced: boolean;
    }
  | { kind: "DUPLICATE"; eventId: string; effectiveAtText: string }
  | { kind: "BLOCKED"; deadline: Exclude<LifecycleDeadlineOutcome, { kind: "CLEAR" | "EXPIRED" }> };

async function readExistingActivity(
  tx: DatabaseTransaction,
  tradingAccountId: string,
  classified: ClassifiedActivity,
): Promise<{ eventId: string; effectiveAtText: string } | null> {
  const row = (
    await tx.query<{ id: string; effective_at_text: string } & QueryResultRow>(
      `SELECT id, ${instantSql("effective_at")} AS effective_at_text
         FROM account_activity_events
        WHERE trading_account_id=$1 AND source_type=$2 AND source_id=$3 AND event_kind=$4`,
      [tradingAccountId, classified.sourceType, classified.sourceId, classified.eventKind],
    )
  ).rows[0];
  return row ? { eventId: row.id, effectiveAtText: row.effective_at_text } : null;
}

/**
 * Records qualifying activity in the caller's transaction (V12, V32): it issues no BEGIN, COMMIT
 * or ROLLBACK, only a savepoint it releases. The caller holds the lifecycle lock.
 */
export async function recordQualifyingAccountActivity(
  tx: DatabaseTransaction,
  lifecycle: LockedAccountLifecycle | null,
  facts: QualifyingActivityFacts,
  options: { coverage: SubscriptionCoverage },
): Promise<ActivityOutcome> {
  if (lifecycle === null) return { kind: "NO_LIFECYCLE" };
  if (lifecycle.currentTradingAccountId !== facts.tradingAccountId) return { kind: "NO_LIFECYCLE" };
  const classified = classifyQualifyingActivity(facts);
  if (classified === null) return { kind: "NOT_QUALIFYING" };

  // Replay first (V15): a replay is not another action and keeps its original outcome.
  const replay = await readExistingActivity(tx, facts.tradingAccountId, classified);
  if (replay) return { kind: "DUPLICATE", ...replay };

  const deadline = await enforceLifecycleDeadlines(tx, lifecycle, options);
  if (deadline.kind !== "CLEAR" && deadline.kind !== "EXPIRED")
    return { kind: "BLOCKED", deadline };

  const eventId = randomUUID();
  await tx.query("SAVEPOINT account_activity_record", []);
  let inserted: { id: string; effective_at_text: string } | undefined;
  try {
    inserted = (
      await tx.query<{ id: string; effective_at_text: string } & QueryResultRow>(
        `INSERT INTO account_activity_events
           (id, lifecycle_id, trading_account_id, source_type, source_id, event_kind, actor_class,
            reason_code, source_version)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::bigint)
         ON CONFLICT (trading_account_id, source_type, source_id, event_kind) DO NOTHING
         RETURNING id, ${instantSql("effective_at")} AS effective_at_text`,
        [
          eventId,
          lifecycle.id,
          facts.tradingAccountId,
          classified.sourceType,
          classified.sourceId,
          classified.eventKind,
          classified.actorClass,
          classified.reasonCode,
          facts.sourceVersion.toString(),
        ],
      )
    ).rows[0];
  } catch (error: unknown) {
    await tx.query("ROLLBACK TO SAVEPOINT account_activity_record", []);
    await tx.query("RELEASE SAVEPOINT account_activity_record", []);
    if (
      errorCode(error) === "23514" &&
      error instanceof Error &&
      error.message.startsWith("ACCOUNT_ACTIVITY_AFTER_DEADLINE")
    ) {
      // The database clock crossed the deadline between the gate and the insert.
      const again = await enforceLifecycleDeadlines(tx, lifecycle, options);
      if (again.kind === "CLEAR" || again.kind === "EXPIRED") throw error;
      return { kind: "BLOCKED", deadline: again };
    }
    throw error;
  }
  await tx.query("RELEASE SAVEPOINT account_activity_record", []);
  if (!inserted) {
    const existing = await readExistingActivity(tx, facts.tradingAccountId, classified);
    if (!existing) throw new Error("ACCOUNT_ACTIVITY_REPLAY_MISSING");
    return { kind: "DUPLICATE", ...existing };
  }

  // Advance the deadline only if the event is later than the recorded activity.
  const advanced = await tx.query<{ version: string; deadline_text: string } & QueryResultRow>(
    `UPDATE account_lifecycles
        SET last_qualifying_activity_event_id=$2,
            last_qualifying_activity_at=$3::timestamptz,
            inactivity_deadline_at=$3::timestamptz + ${TERMINAL_WINDOW_INTERVAL},
            version=version+1
      WHERE id=$1 AND state='OPEN' AND version=$4::bigint
        AND $3::timestamptz > COALESCE(last_qualifying_activity_at, activated_at)
      RETURNING version::text AS version, ${instantSql("inactivity_deadline_at")} AS deadline_text`,
    [lifecycle.id, inserted.id, inserted.effective_at_text, lifecycle.version.toString()],
  );
  const moved = advanced.rows[0];
  let inactivityDeadlineText = lifecycle.inactivityDeadlineText;
  let aggregateVersion = lifecycle.version;
  if (moved) {
    inactivityDeadlineText = moved.deadline_text;
    aggregateVersion = BigInt(moved.version);
  } else {
    // Zero rows: either the event instant equals the recorded activity (frozen or same clock
    // tick), or the caller's version is stale. Only the second is a conflict.
    const current = (
      await tx.query<{ version: string } & QueryResultRow>(
        "SELECT version::text AS version FROM account_lifecycles WHERE id=$1",
        [lifecycle.id],
      )
    ).rows[0];
    if (!current || BigInt(current.version) !== lifecycle.version)
      throw conflict("LIFECYCLE_VERSION_CONFLICT");
  }
  if (inactivityDeadlineText === null) throw new Error("LIFECYCLE_INSTANT_INVALID");
  const now = await readDatabaseRiskNow(tx);
  await insertLifecycleOutbox(tx, {
    eventType: "AccountQualifyingActivityRecorded",
    lifecycleId: lifecycle.id,
    aggregateVersion,
    operationId: inserted.id,
    correlationId: `activity:${inserted.id}`,
    now,
    extra: {
      tradingAccountId: facts.tradingAccountId,
      eventId: inserted.id,
      eventKind: classified.eventKind,
      sourceType: classified.sourceType,
      sourceId: classified.sourceId,
      effectiveAt: inserted.effective_at_text,
      inactivityDeadlineAt: inactivityDeadlineText,
    },
  });
  return {
    kind: "RECORDED",
    eventId: inserted.id,
    effectiveAtText: inserted.effective_at_text,
    inactivityDeadlineText,
    advanced: moved !== undefined,
  };
}

// ---------------------------------------------------------------------------------------------
// 3.9 Activation primitive
// ---------------------------------------------------------------------------------------------

/**
 * Sets the first deadline in the same transaction as account activation. Nothing calls this in
 * production yet. `activatedAtText` is only for historical adoption and must be <= database now
 * (guard G2).
 */
export async function openAccountLifecycle(
  tx: DatabaseTransaction,
  lifecycle: LockedAccountLifecycle,
  input?: { activatedAtText?: string },
): Promise<{ activatedAtText: string; inactivityDeadlineText: string; version: bigint }> {
  if (lifecycle.state !== "PENDING_ACTIVATION") throw new Error("ACCOUNT_LIFECYCLE_NOT_PENDING");
  const activatedAtText =
    input?.activatedAtText !== undefined
      ? assertInstantText(input.activatedAtText)
      : (await readDatabaseRiskNow(tx)).text;
  const row = (
    await tx.query<
      { activated_text: string; deadline_text: string; version: string } & QueryResultRow
    >(
      `UPDATE account_lifecycles
          SET state='OPEN', activated_at=$2::timestamptz,
              inactivity_deadline_at=$2::timestamptz + ${TERMINAL_WINDOW_INTERVAL},
              version=version+1
        WHERE id=$1 AND state='PENDING_ACTIVATION' AND version=$3::bigint
        RETURNING ${instantSql("activated_at")} AS activated_text,
                  ${instantSql("inactivity_deadline_at")} AS deadline_text,
                  version::text AS version`,
      [lifecycle.id, activatedAtText, lifecycle.version.toString()],
    )
  ).rows[0];
  if (!row) throw conflict("LIFECYCLE_VERSION_CONFLICT");
  return {
    activatedAtText: row.activated_text,
    inactivityDeadlineText: row.deadline_text,
    version: BigInt(row.version),
  };
}

/**
 * PV-ROLLING-MODEL-002 Phase 5 (T01): activation primitive for a NEW evaluation account. The
 * caller already holds `trading_accounts` (the new account) and `users`; this inserts the lifecycle
 * (PENDING_ACTIVATION, version 0, guard G1) and the ordinal-1 mapping (guard G3) and returns it
 * locked by construction (the creating transaction owns the row). Idempotent on (scope, target)
 * through the unique target column: a replay locks the existing row and returns it, provided its
 * ordinal-1 mapping names the same trading account.
 */
export async function createAccountLifecycleForActivation(
  tx: DatabaseTransaction,
  input: { scope: "EVALUATION"; challengeId: string; tradingAccountId: string },
): Promise<LockedAccountLifecycle> {
  if (input.scope !== "EVALUATION") throw new Error("ACCOUNT_LIFECYCLE_ACTIVATION_SCOPE_INVALID");
  const created = (
    await tx.query<{ id: string } & QueryResultRow>(
      `INSERT INTO account_lifecycles (id, scope, challenge_id, state, version)
       VALUES ($1, 'EVALUATION', $2, 'PENDING_ACTIVATION', 0)
       ON CONFLICT (challenge_id) DO NOTHING
       RETURNING id`,
      [randomUUID(), input.challengeId],
    )
  ).rows[0];
  const firstMapping = (id: string) =>
    tx.query<{ trading_account_id: string } & QueryResultRow>(
      "SELECT trading_account_id FROM account_lifecycle_accounts WHERE lifecycle_id=$1 AND ordinal=1",
      [id],
    );
  const mapFirst = (id: string) =>
    tx.query(
      `INSERT INTO account_lifecycle_accounts (trading_account_id, lifecycle_id, ordinal)
       VALUES ($1, $2, 1)
       ON CONFLICT (trading_account_id) DO NOTHING`,
      [input.tradingAccountId, id],
    );
  let lifecycleId: string;
  if (created) {
    lifecycleId = created.id;
    await mapFirst(lifecycleId);
  } else {
    const existing = (
      await tx.query<{ id: string } & QueryResultRow>(
        "SELECT id FROM account_lifecycles WHERE challenge_id=$1 FOR UPDATE",
        [input.challengeId],
      )
    ).rows[0];
    if (!existing) throw conflict("ACCOUNT_LIFECYCLE_ACTIVATION_RACE");
    lifecycleId = existing.id;
    const current = (await firstMapping(lifecycleId)).rows[0];
    if (current && current.trading_account_id !== input.tradingAccountId)
      throw new Error("ACCOUNT_LIFECYCLE_ACTIVATION_MISMATCH");
    if (!current) await mapFirst(lifecycleId);
  }
  const first = (await firstMapping(lifecycleId)).rows[0];
  if (!first || first.trading_account_id !== input.tradingAccountId)
    throw new Error("ACCOUNT_LIFECYCLE_ACTIVATION_MISMATCH");
  const locked = await lockLifecycleRow(tx, lifecycleId);
  if (!locked) throw new Error("ACCOUNT_LIFECYCLE_UNMAPPED");
  return locked;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Phase 4 OI-1, the single releaser of lifecycle holds. Releases, as SYSTEM, every ACTIVE hold of
 * `lifecycle` whose reason is in `reasons` (default SUBSCRIPTION_EXPIRY) when BOTH hold: (a) an
 * intent with the same cause and generation key is RECONCILED (guard G5.8) and (b) coverage is
 * active now (paid_through > database now, read from the subscription row that the caller has
 * locked). A hold that does not qualify is counted in `heldBack` and left untouched; the update is
 * never attempted for it, so G5.8 never raises. PAYOUT_PROCEED_REQUIRED is never releasable here
 * (Phase 7, Admin proof) and asking for it is refused. A lifecycle that is not OPEN releases
 * nothing. The caller holds the lifecycle lock (and the subscription lock).
 */
export async function releaseSatisfiedLifecycleHolds(
  tx: DatabaseTransaction,
  lifecycle: LockedAccountLifecycle,
  options?: { reasons?: readonly AccountLifecycleHoldReason[]; operationId?: string },
): Promise<{ released: number; heldBack: number }> {
  const reasons = options?.reasons ?? (["SUBSCRIPTION_EXPIRY"] as const);
  if (reasons.length === 0) throw new Error("LIFECYCLE_HOLD_RELEASE_REASONS_REQUIRED");
  if (reasons.includes("PAYOUT_PROCEED_REQUIRED"))
    throw new Error("LIFECYCLE_HOLD_RELEASE_REASON_FORBIDDEN");
  const operationId = options?.operationId ?? randomUUID();
  if (!UUID_PATTERN.test(operationId)) throw new Error("LIFECYCLE_HOLD_OPERATION_ID_INVALID");

  const holds = (
    await tx.query<{ id: string; version: string; reconciled: boolean } & QueryResultRow>(
      `SELECT h.id, h.version::text AS version,
              EXISTS (SELECT 1 FROM account_liquidation_intents i
                       WHERE i.lifecycle_id=h.lifecycle_id AND i.cause=h.reason
                         AND i.source_generation_key=h.source_operation_key
                         AND i.state='RECONCILED') AS reconciled
         FROM account_lifecycle_holds h
        WHERE h.lifecycle_id=$1 AND h.status='ACTIVE' AND h.reason = ANY($2::text[])
        ORDER BY h.created_at, h.id`,
      [lifecycle.id, [...reasons]],
    )
  ).rows;
  if (holds.length === 0) return { released: 0, heldBack: 0 };

  let coverageActive = false;
  if (lifecycle.state === "OPEN") {
    const now = await readDatabaseRiskNow(tx);
    const coverage = await readSubscriptionCoverage(tx, lifecycle, { lock: true });
    coverageActive =
      coverage.kind === "RESOLVED" &&
      coverage.paidThroughText !== null &&
      coverage.paidThroughText > now.text;
  }
  let released = 0;
  let heldBack = 0;
  for (const hold of holds) {
    if (!coverageActive || !hold.reconciled) {
      heldBack += 1;
      continue;
    }
    const updated = await tx.query(
      `UPDATE account_lifecycle_holds
          SET status='RELEASED', release_actor_type='SYSTEM', release_operation_id=$3::uuid,
              version=version+1
        WHERE id=$1 AND status='ACTIVE' AND version=$2::bigint`,
      [hold.id, hold.version, operationId],
    );
    if (updated.rowCount !== 1) throw conflict("LIFECYCLE_HOLD_VERSION_CONFLICT");
    released += 1;
  }
  return { released, heldBack };
}

// ---------------------------------------------------------------------------------------------
// 3.10 Command-side gate
// ---------------------------------------------------------------------------------------------

export type LifecycleCommand =
  "ENTRY" | "CLOSE" | "ADMIN_LOCK" | "ADMIN_UNLOCK" | "RENEWAL" | "PROCEED" | "ACTIVATION";

export type LifecycleGate =
  | { kind: "NO_LIFECYCLE" }
  | {
      kind: "CLEAR";
      lifecycle: LockedAccountLifecycle;
      coverage: SubscriptionCoverage;
      now: DbInstant;
    }
  | {
      kind: "BLOCKED";
      code: "ACCOUNT_NOT_ACTIVE" | "BILLING_NOT_ENTITLED";
      reason:
        | "TERMINAL_COMMITTED"
        | "ALREADY_TERMINAL"
        | "COMPLETED"
        | "NOT_ACTIVATED"
        | "EXPIRED"
        | "ACTIVE_HOLD"
        | "SUPERSEDED"
        | "LIQUIDATION_REQUIRED";
      lifecycle: LockedAccountLifecycle;
      committed: boolean;
    };

/**
 * One entry point for the Engine, `assertExposureEntitlement` and the Admin lock service. A
 * `BLOCKED` result may already carry committed writes (terminalization, expiry materialization);
 * the caller commits first and refuses afterwards.
 */
export async function gateLifecycleForCommand(
  tx: DatabaseTransaction,
  tradingAccountId: string,
  command: LifecycleCommand,
  locked?: LockedAccountLifecycle | null,
): Promise<LifecycleGate> {
  const lifecycle =
    locked !== undefined ? locked : await lockAccountLifecycle(tx, tradingAccountId);
  if (!lifecycle) return { kind: "NO_LIFECYCLE" };
  const coverage = await readSubscriptionCoverage(tx, lifecycle, { lock: false });

  if (lifecycle.currentTradingAccountId !== tradingAccountId) {
    if (command === "ENTRY")
      return {
        kind: "BLOCKED",
        code: "ACCOUNT_NOT_ACTIVE",
        reason: "SUPERSEDED",
        lifecycle,
        committed: false,
      };
    return { kind: "CLEAR", lifecycle, coverage, now: await readDatabaseRiskNow(tx) };
  }

  const outcome = await enforceLifecycleDeadlines(tx, lifecycle, { coverage });
  switch (outcome.kind) {
    case "CLEAR": {
      if (command === "ADMIN_UNLOCK" || command === "PROCEED") {
        const hold = await tx.query(
          "SELECT 1 FROM account_lifecycle_holds WHERE lifecycle_id=$1 AND status='ACTIVE' LIMIT 1",
          [lifecycle.id],
        );
        if (hold.rowCount)
          return {
            kind: "BLOCKED",
            code: "ACCOUNT_NOT_ACTIVE",
            reason: "ACTIVE_HOLD",
            lifecycle,
            committed: false,
          };
      }
      if (command === "ENTRY") {
        const duty = await tx.query(
          "SELECT 1 FROM account_liquidation_intents WHERE trading_account_id=$1 AND state<>'RECONCILED' LIMIT 1",
          [tradingAccountId],
        );
        if (duty.rowCount)
          return {
            kind: "BLOCKED",
            code: "ACCOUNT_NOT_ACTIVE",
            reason: "LIQUIDATION_REQUIRED",
            lifecycle,
            committed: false,
          };
      }
      return { kind: "CLEAR", lifecycle, coverage, now: outcome.now };
    }
    case "EXPIRED":
      if (command === "RENEWAL" || command === "CLOSE")
        return { kind: "CLEAR", lifecycle, coverage, now: outcome.now };
      return {
        kind: "BLOCKED",
        code: "BILLING_NOT_ENTITLED",
        reason: "EXPIRED",
        lifecycle,
        committed: outcome.materialized,
      };
    case "TERMINAL_COMMITTED":
      return {
        kind: "BLOCKED",
        code: "ACCOUNT_NOT_ACTIVE",
        reason: "TERMINAL_COMMITTED",
        lifecycle,
        committed: true,
      };
    case "ALREADY_TERMINAL":
      return {
        kind: "BLOCKED",
        code: "ACCOUNT_NOT_ACTIVE",
        reason: "ALREADY_TERMINAL",
        lifecycle,
        committed: false,
      };
    case "COMPLETED":
      return {
        kind: "BLOCKED",
        code: "ACCOUNT_NOT_ACTIVE",
        reason: "COMPLETED",
        lifecycle,
        committed: false,
      };
    case "NOT_ACTIVATED":
      if (command === "ACTIVATION")
        return { kind: "CLEAR", lifecycle, coverage, now: await readDatabaseRiskNow(tx) };
      return {
        kind: "BLOCKED",
        code: "ACCOUNT_NOT_ACTIVE",
        reason: "NOT_ACTIVATED",
        lifecycle,
        committed: false,
      };
  }
}

// ---------------------------------------------------------------------------------------------
// 3.11 Sweep entry points
// ---------------------------------------------------------------------------------------------

export interface DueLifecycleCandidate {
  lifecycleId: string;
  reason: "INACTIVITY_DUE" | "SUBSCRIPTION_EXPIRED" | "UNPAID_TERMINAL_DUE" | "HOLD_RELEASABLE";
}

/** No row locks. Ordered by due instant then id. Advisory only: the decision is remade under locks. */
export async function listDueLifecycles(
  db: { query: Pool["query"] },
  limit: number,
): Promise<DueLifecycleCandidate[]> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000)
    throw new RangeError("LIFECYCLE_SWEEP_LIMIT_INVALID");
  const inactivity = await db.query<{ id: string; due: string } & QueryResultRow>(
    `SELECT l.id, ${instantSql("l.inactivity_deadline_at")} AS due
       FROM account_lifecycles l
      WHERE l.state='OPEN' AND l.inactivity_deadline_at <= public.prop_venturas_risk_now()
      ORDER BY l.inactivity_deadline_at, l.id
      LIMIT $1`,
    [limit],
  );
  const expiry = await db.query<{ id: string; due: string; unpaid: boolean } & QueryResultRow>(
    `SELECT l.id, ${instantSql("s.paid_through")} AS due,
            (s.paid_through + ${TERMINAL_WINDOW_INTERVAL} <= public.prop_venturas_risk_now()) AS unpaid
       FROM account_lifecycles l
       JOIN weekly_subscriptions s
         ON (l.scope='EVALUATION' AND s.evaluation_challenge_id=l.challenge_id AND s.funded_account_id IS NULL)
         OR (l.scope='FUNDED' AND s.funded_account_id=l.funded_account_id AND s.evaluation_challenge_id IS NULL)
      WHERE l.state='OPEN' AND s.paid_through <= public.prop_venturas_risk_now()
      ORDER BY s.paid_through, l.id
      LIMIT $1`,
    [limit],
  );
  // Phase 5: an OPEN lifecycle whose SUBSCRIPTION_EXPIRY hold can now be released (a RECONCILED
  // intent with the same generation key and active coverage). Advisory like the others.
  const releasable = await db.query<{ id: string; due: string } & QueryResultRow>(
    `SELECT l.id, ${instantSql("MIN(h.created_at)")} AS due
       FROM account_lifecycles l
       JOIN account_lifecycle_holds h
         ON h.lifecycle_id=l.id AND h.reason='SUBSCRIPTION_EXPIRY' AND h.status='ACTIVE'
       JOIN account_liquidation_intents i
         ON i.lifecycle_id=l.id AND i.cause='SUBSCRIPTION_EXPIRY'
        AND i.source_generation_key=h.source_operation_key AND i.state='RECONCILED'
       JOIN weekly_subscriptions s
         ON (l.scope='EVALUATION' AND s.evaluation_challenge_id=l.challenge_id AND s.funded_account_id IS NULL)
         OR (l.scope='FUNDED' AND s.funded_account_id=l.funded_account_id AND s.evaluation_challenge_id IS NULL)
      WHERE l.state='OPEN' AND s.paid_through > public.prop_venturas_risk_now()
      GROUP BY l.id
      ORDER BY MIN(h.created_at), l.id
      LIMIT $1`,
    [limit],
  );
  const merged = new Map<string, { due: string; candidate: DueLifecycleCandidate }>();
  for (const row of inactivity.rows)
    merged.set(row.id, {
      due: row.due,
      candidate: { lifecycleId: row.id, reason: "INACTIVITY_DUE" },
    });
  for (const row of expiry.rows)
    if (!merged.has(row.id))
      merged.set(row.id, {
        due: row.due,
        candidate: {
          lifecycleId: row.id,
          reason: row.unpaid ? "UNPAID_TERMINAL_DUE" : "SUBSCRIPTION_EXPIRED",
        },
      });
  for (const row of releasable.rows)
    if (!merged.has(row.id))
      merged.set(row.id, {
        due: row.due,
        candidate: { lifecycleId: row.id, reason: "HOLD_RELEASABLE" },
      });
  return [...merged.values()]
    .sort((left, right) =>
      left.due === right.due
        ? left.candidate.lifecycleId < right.candidate.lifecycleId
          ? -1
          : 1
        : left.due < right.due
          ? -1
          : 1,
    )
    .slice(0, limit)
    .map((entry) => entry.candidate);
}

export type SweepItemResult =
  | "TERMINALIZED"
  | "EXPIRY_MATERIALIZED"
  | "EXPIRY_ALREADY_RECORDED"
  | "EXTENDED_OR_RENEWED"
  | "HOLD_RELEASED"
  | "ALREADY_TERMINAL"
  | "SKIPPED_LOCKED"
  | "UNRESOLVED_COVERAGE";

function lagMilliseconds(nowText: string, dueText: string): number {
  return Math.max(
    0,
    dateFromInstantText(nowText).getTime() - dateFromInstantText(dueText).getTime(),
  );
}

/**
 * One transaction per lifecycle (never two accounts in one). A lock timeout that exhausts its
 * retries throws; the caller counts it as SKIPPED_LOCKED. The decision is made after the lock
 * wait with the database clock, so a sweeper that waited behind an activity or renewal commit
 * rereads the extended deadline.
 */
export async function processDueLifecycle(
  pool: Pool,
  lifecycleId: string,
): Promise<{ result: SweepItemResult; lagMs: number | null }> {
  return withTransaction(
    pool,
    async (tx) => {
      const locked = await lockLifecycleAuthority(
        tx,
        { by: "lifecycle", lifecycleId },
        { subscription: true },
      );
      if (!locked) return { result: "ALREADY_TERMINAL" as const, lagMs: null };
      const outcome = await enforceLifecycleDeadlines(tx, locked.lifecycle, {
        coverage: locked.coverage,
      });
      switch (outcome.kind) {
        case "TERMINAL_COMMITTED":
          return {
            result: "TERMINALIZED" as const,
            lagMs: lagMilliseconds(outcome.now.text, outcome.effectiveText),
          };
        case "EXPIRED": {
          const paidThrough =
            locked.coverage.kind === "RESOLVED" ? locked.coverage.paidThroughText : null;
          return {
            result: outcome.materialized
              ? ("EXPIRY_MATERIALIZED" as const)
              : ("EXPIRY_ALREADY_RECORDED" as const),
            lagMs:
              outcome.materialized && paidThrough
                ? lagMilliseconds(outcome.now.text, paidThrough)
                : null,
          };
        }
        case "ALREADY_TERMINAL":
        case "COMPLETED":
          return { result: "ALREADY_TERMINAL" as const, lagMs: null };
        case "NOT_ACTIVATED":
          return { result: "EXTENDED_OR_RENEWED" as const, lagMs: null };
        case "CLEAR": {
          if (locked.coverage.kind === "UNRESOLVED_LEGACY_SHARED")
            return { result: "UNRESOLVED_COVERAGE" as const, lagMs: null };
          // Phase 5: the Engine reconciled after the renewal; release the hold exactly once.
          const release = await releaseSatisfiedLifecycleHolds(tx, outcome.lifecycle);
          return {
            result:
              release.released > 0 ? ("HOLD_RELEASED" as const) : ("EXTENDED_OR_RENEWED" as const),
            lagMs: null,
          };
        }
      }
    },
    {
      lockTimeoutMilliseconds: 1000,
      statementTimeoutMilliseconds: 5000,
      maximumAttempts: 3,
      initialRetryDelayMilliseconds: 50,
    },
  );
}

// ---------------------------------------------------------------------------------------------
// 3.12 Savepoint wrapper for entry writes
// ---------------------------------------------------------------------------------------------

/**
 * Entry writes (order, position, fill) followed by activity recording run inside one savepoint.
 * If the database clock crosses the deadline between the gate and the activity insert, the entry
 * writes are undone but the terminalization is re-applied and kept. Never nested; opens no
 * transaction.
 */
export async function withLifecycleSavepoint<T>(
  tx: DatabaseTransaction,
  tradingAccountId: string,
  body: () => Promise<{ done: true; value: T } | { done: false }>,
): Promise<
  | { kind: "DONE"; value: T }
  | { kind: "BLOCKED"; gate: Extract<LifecycleGate, { kind: "BLOCKED" }> }
> {
  await tx.query("SAVEPOINT lifecycle_entry", []);
  let result: { done: true; value: T } | { done: false };
  try {
    result = await body();
  } catch (error: unknown) {
    try {
      await tx.query("ROLLBACK TO SAVEPOINT lifecycle_entry", []);
      await tx.query("RELEASE SAVEPOINT lifecycle_entry", []);
    } catch {
      // The transaction is already unusable; surface the original failure.
    }
    throw error;
  }
  if (result.done) {
    await tx.query("RELEASE SAVEPOINT lifecycle_entry", []);
    return { kind: "DONE", value: result.value };
  }
  await tx.query("ROLLBACK TO SAVEPOINT lifecycle_entry", []);
  await tx.query("RELEASE SAVEPOINT lifecycle_entry", []);
  const gate = await gateLifecycleForCommand(tx, tradingAccountId, "ENTRY");
  if (gate.kind !== "BLOCKED") throw new Error("LIFECYCLE_SAVEPOINT_BLOCK_NOT_REAPPLIED");
  return { kind: "BLOCKED", gate };
}
