import { createHash, randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import {
  lockCompetitionTradingAccounts,
  assertCompetitionAccountMembership,
  allocateDisplayNumber,
  withTransaction,
  type DatabaseClient,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import {
  assertCompetitionRuleSnapshot,
  type CompetitionRuleSnapshot,
} from "@propfirm/shared/competitions";
import { recordAdminAuditEvent } from "../../platform/audit/index.js";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import type {
  AdminCompetitionAction,
  CompetitionListQuery,
  CorrectEntryInput,
  CreateTestParticipantInput,
  CreateCompetitionInput,
  DisqualifyEntryInput,
  LeaderboardQuery,
  SupportCompetitionQuery,
  UpdateCompetitionInput,
} from "./competition.schemas.js";

interface CompetitionRow extends QueryResultRow {
  readonly id: string;
  readonly public_competition_id: string;
  readonly slug: string;
  readonly title: string;
  readonly description: string;
  readonly status: string;
  readonly visibility: string;
  readonly start_mode: "FIXED_SCHEDULE" | "PARTICIPANT_THRESHOLD";
  readonly registration_opens_at: Date;
  readonly registration_closes_at: Date;
  readonly scheduled_start_at: Date | null;
  readonly participant_threshold: number | null;
  readonly duration_seconds: number;
  readonly starts_at: Date | null;
  readonly ends_at: Date | null;
  readonly ended_at: Date | null;
  readonly finalized_at: Date | null;
  readonly completed_at: Date | null;
  readonly cancelled_at: Date | null;
  readonly cancellation_reason: string | null;
  readonly max_real_participants: number | null;
  readonly real_participant_count: number;
  readonly eligibility_config: unknown;
  readonly current_rule_version: number;
  readonly rank_version: string | bigint;
  readonly final_rank_validated: boolean;
  readonly rule_snapshot?: unknown;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly version: string | bigint;
}

interface EntryRow extends QueryResultRow {
  readonly id: string;
  readonly public_entry_id: string;
  readonly competition_id: string;
  readonly user_id: string;
  readonly trading_account_id: string;
  readonly public_account_id?: string;
  readonly participant_type: string;
  readonly status: string;
  readonly public_alias: string;
  readonly rule_version: number;
  readonly registered_at: Date;
  readonly activated_at: Date | null;
  readonly ended_at: Date | null;
  readonly disqualified_at: Date | null;
  readonly final_balance: string | null;
  readonly final_equity: string | null;
  readonly maximum_drawdown_percent: string;
  readonly version: string | bigint;
}

interface IdempotencyRow extends QueryResultRow {
  readonly request_fingerprint: string;
  readonly status: string;
  readonly result_reference_id: string | null;
}

interface UserAuthorityRow extends QueryResultRow {
  readonly id: string;
  readonly display_number: string | bigint;
  readonly email_verified_at: Date | null;
  readonly status: string;
  readonly created_at: Date;
  readonly country_code: string;
}

interface LeaderboardRow extends QueryResultRow {
  readonly rank: number | null;
  readonly prize_rank: number | null;
  readonly user_id: string;
  readonly public_alias: string;
  readonly public_entry_id: string;
  readonly status: string;
  readonly score: string;
  readonly profit_percent: string;
  readonly net_pnl: string;
  readonly maximum_drawdown_percent: string;
  readonly prize_eligible: boolean;
  readonly is_final: boolean;
  readonly rank_version: string | bigint;
  readonly calculated_at: Date;
}

interface EligibilityConfig {
  readonly excludedCountries: readonly string[];
  readonly minimumAccountAgeDays: number;
  readonly requireKycAtEntry: boolean;
}

interface CompetitionAdminContext {
  readonly adminId: string;
  readonly actorRole: "ADMIN" | "SUPER_ADMIN";
  readonly requestId: string;
  readonly correlationId: string | null;
}

export class CompetitionServiceError extends Error {
  override readonly name = "CompetitionServiceError";

  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const COMPETITION_SELECT = `
SELECT c.id,c.public_competition_id,c.slug,c.title,c.description,c.status,c.visibility,
       c.start_mode,c.registration_opens_at,c.registration_closes_at,c.scheduled_start_at,
       c.participant_threshold,c.duration_seconds,c.starts_at,c.ends_at,c.ended_at,
       c.finalized_at,c.completed_at,c.cancelled_at,c.cancellation_reason,
       c.max_real_participants,c.real_participant_count,c.eligibility_config,
       c.current_rule_version,c.rank_version,c.final_rank_validated,c.created_at,c.updated_at,
       c.version`;

function asBigInt(value: string | bigint): bigint {
  return typeof value === "bigint" ? value : BigInt(value);
}

function date(value: Date | null): string | null {
  return value?.toISOString() ?? null;
}

function leaderboardEntry(row: LeaderboardRow) {
  return Object.freeze({
    rank: row.rank,
    prizeRank: row.prize_rank,
    publicAlias: row.public_alias,
    publicEntryId: row.public_entry_id,
    status: row.status,
    score: row.score,
    profitPercent: row.profit_percent,
    netPnl: row.net_pnl,
    maximumDrawdownPercent: row.maximum_drawdown_percent,
    prizeEligible: row.prize_eligible,
    rankVersion: asBigInt(row.rank_version).toString(),
    calculatedAt: row.calculated_at.toISOString(),
  });
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function formatPublicId(prefix: string, value: bigint): string {
  return `${prefix}-${value.toString().padStart(8, "0")}`;
}

function eligibility(value: unknown): EligibilityConfig {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CompetitionServiceError(
      "COMPETITION_CONFIGURATION_INVALID",
      "Eligibility configuration is invalid",
    );
  }
  const row = value as Record<string, unknown>;
  if (
    !Array.isArray(row["excludedCountries"]) ||
    row["excludedCountries"].some((item) => typeof item !== "string") ||
    typeof row["minimumAccountAgeDays"] !== "number" ||
    typeof row["requireKycAtEntry"] !== "boolean"
  ) {
    throw new CompetitionServiceError(
      "COMPETITION_CONFIGURATION_INVALID",
      "Eligibility configuration is invalid",
    );
  }
  return {
    excludedCountries: row["excludedCountries"] as string[],
    minimumAccountAgeDays: row["minimumAccountAgeDays"],
    requireKycAtEntry: row["requireKycAtEntry"],
  };
}

function competitionSummary(row: CompetitionRow) {
  return Object.freeze({
    id: row.id,
    publicCompetitionId: row.public_competition_id,
    slug: row.slug,
    title: row.title,
    description: row.description,
    status: row.status,
    startMode: row.start_mode,
    registrationOpensAt: row.registration_opens_at.toISOString(),
    registrationClosesAt: row.registration_closes_at.toISOString(),
    scheduledStartAt: date(row.scheduled_start_at),
    participantThreshold: row.participant_threshold,
    durationSeconds: row.duration_seconds,
    startsAt: date(row.starts_at),
    endsAt: date(row.ends_at),
    endedAt: date(row.ended_at),
    finalizedAt: date(row.finalized_at),
    completedAt: date(row.completed_at),
    cancelledAt: date(row.cancelled_at),
    capacity: Object.freeze({
      maximum: row.max_real_participants,
      registered: row.real_participant_count,
      remaining:
        row.max_real_participants === null
          ? null
          : row.max_real_participants - row.real_participant_count,
    }),
    currentRuleVersion: row.current_rule_version,
    rankVersion: asBigInt(row.rank_version).toString(),
    finalRankValidated: row.final_rank_validated,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    version: asBigInt(row.version).toString(),
  });
}

function entryResult(row: EntryRow): Readonly<Record<string, unknown>> {
  return Object.freeze({
    id: row.id,
    publicEntryId: row.public_entry_id,
    competitionId: row.competition_id,
    tradingAccountId: row.trading_account_id,
    publicAccountId: row.public_account_id ?? null,
    participantType: row.participant_type,
    status: row.status,
    publicAlias: row.public_alias,
    ruleVersion: row.rule_version,
    registeredAt: row.registered_at.toISOString(),
    activatedAt: date(row.activated_at),
    endedAt: date(row.ended_at),
    disqualifiedAt: date(row.disqualified_at),
    finalBalance: row.final_balance,
    finalEquity: row.final_equity,
    maximumDrawdownPercent: row.maximum_drawdown_percent,
    version: asBigInt(row.version).toString(),
  });
}

async function appendOutbox(
  transaction: DatabaseTransaction,
  eventType: string,
  competitionId: string,
  payload: Readonly<Record<string, unknown>>,
  now: Date,
): Promise<void> {
  await transaction.query(
    `INSERT INTO outbox_messages
       (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
     VALUES ($1,$2,'Competition',$3,$4::jsonb,$5,$5,0)`,
    [randomUUID(), eventType, competitionId, JSON.stringify(payload), now],
  );
}

async function appendAudit(
  transaction: DatabaseTransaction,
  input: Readonly<{
    competitionId: string;
    entryId?: string;
    eventType: string;
    actorType: string;
    actorId?: string;
    reason?: string;
    before?: unknown;
    after?: unknown;
    requestId?: string;
    correlationId?: string | null;
  }>,
  now: Date,
): Promise<void> {
  await transaction.query(
    `INSERT INTO competition_audit_events
       (id,competition_id,entry_id,event_type,actor_type,actor_id,reason,before_snapshot,
        after_snapshot,request_id,correlation_id,created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12)`,
    [
      randomUUID(),
      input.competitionId,
      input.entryId ?? null,
      input.eventType,
      input.actorType,
      input.actorId ?? null,
      input.reason ?? null,
      input.before === undefined ? null : JSON.stringify(input.before),
      input.after === undefined ? null : JSON.stringify(input.after),
      input.requestId ?? null,
      input.correlationId ?? null,
      now,
    ],
  );
  // O-02: administrative competition actions also land in the single admin audit trail, in the
  // same transaction. Trader and system events are not administrative and write nothing here.
  if (input.actorType === "ADMIN" || input.actorType === "SUPER_ADMIN") {
    await recordAdminAuditEvent(transaction, {
      targetId: input.entryId ?? input.competitionId,
      before: input.before,
      after: {
        ...(typeof input.after === "object" && input.after !== null && !Array.isArray(input.after)
          ? input.after
          : input.after === undefined
            ? {}
            : { result: input.after }),
        eventType: input.eventType,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
      },
      ...(input.actorId === undefined
        ? {}
        : { actor: { id: input.actorId, role: input.actorType } }),
    });
  }
}

/** Retry only a changed discovery set, from a rolled-back whole transaction.
 * The membership check precedes domain/idempotency writes; no lower account
 * lock is acquired while the parent is held. Other business/SQL errors retain
 * their existing behavior. */
async function withCompetitionTransaction<Result>(
  pool: DatabaseClient["pool"],
  operation: (transaction: DatabaseTransaction) => Promise<Result>,
): Promise<Result> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await withTransaction(pool, operation);
    } catch (error: unknown) {
      if (
        attempt >= 3 ||
        !(error instanceof Error) ||
        error.message !== "COMPETITION_ACCOUNT_MEMBERSHIP_CHANGED"
      )
        throw error;
    }
  }
}

async function loadCompetition(
  transaction: Pick<DatabaseTransaction, "query">,
  idOrSlug: string,
  lock: boolean,
): Promise<CompetitionRow> {
  let lockedAccountIds: readonly string[] = [];
  if (lock) {
    const identity = await transaction.query<{ id: string } & QueryResultRow>(
      "SELECT id FROM competitions WHERE id::text=$1 OR slug=$1 OR public_competition_id=$1",
      [idOrSlug],
    );
    if (identity.rows[0] !== undefined)
      lockedAccountIds = await lockCompetitionTradingAccounts(transaction, identity.rows[0].id);
  }
  const result = await transaction.query<CompetitionRow>(
    `${COMPETITION_SELECT} FROM competitions c
      WHERE (c.id::text=$1 OR c.slug=$1 OR c.public_competition_id=$1)
      ${lock ? "FOR UPDATE OF c" : ""}`,
    [idOrSlug],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new CompetitionServiceError("COMPETITION_NOT_FOUND", "Competition was not found");
  }
  if (lock) await assertCompetitionAccountMembership(transaction, row.id, lockedAccountIds);
  return row;
}

async function loadEntry(
  transaction: Pick<DatabaseTransaction, "query">,
  entryId: string,
  lock: boolean,
): Promise<EntryRow> {
  if (lock) {
    const identity = await transaction.query<{ trading_account_id: string } & QueryResultRow>(
      "SELECT trading_account_id FROM competition_entries WHERE id=$1",
      [entryId],
    );
    if (identity.rows[0] !== undefined)
      await transaction.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [
        identity.rows[0].trading_account_id,
      ]);
  }
  const result = await transaction.query<EntryRow>(
    `SELECT entry.*,account.public_account_id
       FROM competition_entries entry
       JOIN trading_accounts account ON account.id=entry.trading_account_id
      WHERE entry.id=$1 ${lock ? "FOR UPDATE OF entry,account" : ""}`,
    [entryId],
  );
  const row = result.rows[0];
  if (row === undefined) {
    throw new CompetitionServiceError(
      "COMPETITION_ENTRY_NOT_FOUND",
      "Competition entry was not found",
    );
  }
  return row;
}

async function beginIdempotency(
  transaction: DatabaseTransaction,
  input: Readonly<{
    scope: string;
    key: string;
    actorType: string;
    actorId: string;
    requestFingerprint: string;
    now: Date;
  }>,
): Promise<string | null> {
  const inserted = await transaction.query(
    `INSERT INTO idempotency_records
       (scope,idempotency_key,actor_type,actor_id,request_fingerprint,status,created_at,updated_at)
     VALUES ($1,$2,$3,$4,$5,'IN_PROGRESS',$6,$6)
     ON CONFLICT(scope,idempotency_key) DO NOTHING
     RETURNING idempotency_key`,
    [input.scope, input.key, input.actorType, input.actorId, input.requestFingerprint, input.now],
  );
  if (inserted.rowCount === 1) return null;
  const existing = await transaction.query<IdempotencyRow>(
    `SELECT request_fingerprint,status,result_reference_id
       FROM idempotency_records
      WHERE scope=$1 AND idempotency_key=$2
      FOR UPDATE`,
    [input.scope, input.key],
  );
  const row = existing.rows[0];
  if (row === undefined) {
    throw new CompetitionServiceError(
      "IDEMPOTENCY_STATE_INVALID",
      "Idempotency state is unavailable",
    );
  }
  if (row.request_fingerprint !== input.requestFingerprint) {
    throw new CompetitionServiceError(
      "IDEMPOTENCY_KEY_CONFLICT",
      "Idempotency key was used for a different request",
    );
  }
  if (row.status === "COMPLETED" && row.result_reference_id !== null)
    return row.result_reference_id;
  throw new CompetitionServiceError(
    "IDEMPOTENCY_REQUEST_IN_PROGRESS",
    "Idempotent request is already in progress",
  );
}

async function completeIdempotency(
  transaction: DatabaseTransaction,
  scope: string,
  key: string,
  resultId: string,
  response: unknown,
  now: Date,
): Promise<void> {
  await transaction.query(
    `UPDATE idempotency_records
        SET status='COMPLETED',result_reference_type='CompetitionEntry',result_reference_id=$3,
            response_snapshot=$4::jsonb,updated_at=$5
      WHERE scope=$1 AND idempotency_key=$2 AND status='IN_PROGRESS'`,
    [scope, key, resultId, JSON.stringify(response), now],
  );
}

@Injectable()
export class CompetitionService {
  constructor(private readonly clients: RuntimeClients) {}

  async listForTrader(query: CompetitionListQuery) {
    const result = await this.clients.database.query<CompetitionRow>(
      `${COMPETITION_SELECT} FROM competitions c
        WHERE c.status <> 'DRAFT'
          AND ($1::text IS NULL OR c.status=$1)
          AND ($2::uuid IS NULL OR c.id < $2)
        ORDER BY c.created_at DESC,c.id DESC LIMIT $3`,
      [query.status ?? null, query.cursor ?? null, query.limit],
    );
    return Object.freeze(result.rows.map(competitionSummary));
  }

  async listForAdmin(query: CompetitionListQuery) {
    const result = await this.clients.database.query<CompetitionRow>(
      `${COMPETITION_SELECT} FROM competitions c
        WHERE ($1::text IS NULL OR c.status=$1)
          AND ($2::uuid IS NULL OR c.id < $2)
        ORDER BY c.created_at DESC,c.id DESC LIMIT $3`,
      [query.status ?? null, query.cursor ?? null, query.limit],
    );
    return Object.freeze(result.rows.map(competitionSummary));
  }

  async detail(idOrSlug: string, includeDraft = false) {
    const competition = await loadCompetition(this.clients.database, idOrSlug, false);
    if (!includeDraft && competition.status === "DRAFT") {
      throw new CompetitionServiceError("COMPETITION_NOT_FOUND", "Competition was not found");
    }
    const [rules, rewards] = await Promise.all([
      this.clients.database.query<
        { version: number; rule_snapshot: unknown; created_at: Date } & QueryResultRow
      >(
        `SELECT version,rule_snapshot,created_at FROM competition_rule_versions
          WHERE competition_id=$1 AND version=$2`,
        [competition.id, competition.current_rule_version],
      ),
      this.clients.database.query<
        {
          placement_from: number;
          placement_to: number;
          reward_type: string;
          reward_config: unknown;
        } & QueryResultRow
      >(
        `SELECT placement_from,placement_to,reward_type,reward_config
           FROM competition_reward_definitions WHERE competition_id=$1
          ORDER BY placement_from,reward_type,id`,
        [competition.id],
      ),
    ]);
    const rule = rules.rows[0];
    if (rule === undefined) {
      throw new CompetitionServiceError(
        "COMPETITION_CONFIGURATION_INVALID",
        "Competition rules are unavailable",
      );
    }
    return Object.freeze({
      ...competitionSummary(competition),
      eligibility: competition.eligibility_config,
      rules: Object.freeze({ version: rule.version, snapshot: rule.rule_snapshot }),
      rewards: Object.freeze(
        rewards.rows.map((reward) =>
          Object.freeze({
            placementFrom: reward.placement_from,
            placementTo: reward.placement_to,
            rewardType: reward.reward_type,
            config: reward.reward_config,
          }),
        ),
      ),
    });
  }

  async operationsHealth(idOrSlug: string, now = new Date()) {
    const competition = await loadCompetition(this.clients.database, idOrSlug, false);
    const result = await this.clients.database.query<
      {
        rank_calculated_at: Date | null;
        pending_operations: number;
        running_operations: number;
        stale_operations: number;
        failed_operations: number;
        open_critical_issues: number;
        unsettled_real_entries: number;
        rewards_ready: number;
        rewards_failed: number;
        rewards_stale_fulfilling: number;
        unpublished_events: number;
      } & QueryResultRow
    >(
      `SELECT
         (SELECT MAX(calculated_at) FROM competition_rank_projections WHERE competition_id=$1) AS rank_calculated_at,
         (SELECT COUNT(*)::integer FROM competition_operations
           WHERE competition_id=$1 AND status IN ('PENDING','RETRYABLE_FAILURE')) AS pending_operations,
         (SELECT COUNT(*)::integer FROM competition_operations
           WHERE competition_id=$1 AND status='RUNNING') AS running_operations,
         (SELECT COUNT(*)::integer FROM competition_operations
           WHERE competition_id=$1 AND status='RUNNING' AND locked_at<$2) AS stale_operations,
         (SELECT COUNT(*)::integer FROM competition_operations
           WHERE competition_id=$1 AND status='FINAL_FAILURE') AS failed_operations,
         (SELECT COUNT(*)::integer FROM competition_reconciliation_issues
           WHERE competition_id=$1 AND severity='CRITICAL' AND status='OPEN') AS open_critical_issues,
         (SELECT COUNT(*)::integer FROM competition_entries
           WHERE competition_id=$1 AND participant_type='REAL'
             AND (final_balance IS NULL OR final_equity IS NULL)) AS unsettled_real_entries,
         (SELECT COUNT(*)::integer FROM competition_prize_awards
           WHERE competition_id=$1 AND status='READY') AS rewards_ready,
         (SELECT COUNT(*)::integer FROM competition_prize_awards
           WHERE competition_id=$1 AND status='FAILED') AS rewards_failed,
         (SELECT COUNT(*)::integer FROM competition_prize_awards
           WHERE competition_id=$1 AND status='FULFILLING' AND fulfillment_started_at<$3) AS rewards_stale_fulfilling,
         (SELECT COUNT(*)::integer FROM outbox_messages
           WHERE aggregate_type='Competition' AND aggregate_id=$1 AND published_at IS NULL) AS unpublished_events`,
      [competition.id, new Date(now.getTime() - 60_000), new Date(now.getTime() - 5 * 60_000)],
    );
    const row = result.rows[0];
    if (row === undefined) {
      throw new CompetitionServiceError(
        "COMPETITION_HEALTH_UNAVAILABLE",
        "Competition operational health is unavailable",
      );
    }
    return Object.freeze({
      competitionId: competition.id,
      generatedAt: now.toISOString(),
      rankCalculatedAt: date(row.rank_calculated_at),
      rankLagSeconds:
        row.rank_calculated_at === null
          ? null
          : Math.max(0, Math.floor((now.getTime() - row.rank_calculated_at.getTime()) / 1_000)),
      pendingOperations: row.pending_operations,
      runningOperations: row.running_operations,
      staleOperations: row.stale_operations,
      failedOperations: row.failed_operations,
      openCriticalIssues: row.open_critical_issues,
      unsettledRealEntries: row.unsettled_real_entries,
      rewardsReady: row.rewards_ready,
      rewardsFailed: row.rewards_failed,
      rewardsStaleFulfilling: row.rewards_stale_fulfilling,
      unpublishedEvents: row.unpublished_events,
    });
  }

  async leaderboard(idOrSlug: string, query: LeaderboardQuery) {
    const competition = await loadCompetition(this.clients.database, idOrSlug, false);
    if (competition.status === "DRAFT") {
      throw new CompetitionServiceError("COMPETITION_NOT_FOUND", "Competition was not found");
    }
    const result = await this.clients.database.query<LeaderboardRow>(
      `SELECT rank.rank,rank.prize_rank,entry.user_id,entry.public_alias,entry.public_entry_id,entry.status,
              rank.score,rank.profit_percent,rank.net_pnl,rank.maximum_drawdown_percent,
              rank.prize_eligible,rank.is_final,rank.rank_version,rank.calculated_at
         FROM competition_rank_projections rank
         JOIN competition_entries entry ON entry.id=rank.entry_id
        WHERE rank.competition_id=$1 AND rank.participant_type='REAL'
          AND rank.rank>$2
        ORDER BY rank.rank,entry.public_entry_id LIMIT $3`,
      [competition.id, query.afterRank, query.limit],
    );
    return Object.freeze({
      competitionId: competition.id,
      status: competition.status,
      authoritative: true,
      rankVersion: asBigInt(competition.rank_version).toString(),
      freshness: result.rows[0]?.calculated_at.toISOString() ?? null,
      final: competition.status === "COMPLETED" && competition.final_rank_validated,
      entries: Object.freeze(result.rows.map(leaderboardEntry)),
    });
  }

  async leaderboardAroundMe(idOrSlug: string, userId: string) {
    const competition = await loadCompetition(this.clients.database, idOrSlug, false);
    if (competition.status === "DRAFT") {
      throw new CompetitionServiceError("COMPETITION_NOT_FOUND", "Competition was not found");
    }
    const result = await this.clients.database.query<LeaderboardRow>(
      `WITH own AS (
         SELECT projection.rank
           FROM competition_rank_projections projection
           JOIN competition_entries entry ON entry.id=projection.entry_id
          WHERE projection.competition_id=$1 AND entry.user_id=$2
            AND entry.participant_type='REAL' AND projection.participant_type='REAL'
       )
       SELECT rank.rank,rank.prize_rank,entry.user_id,entry.public_alias,entry.public_entry_id,
              entry.status,rank.score,rank.profit_percent,rank.net_pnl,
              rank.maximum_drawdown_percent,rank.prize_eligible,rank.is_final,
              rank.rank_version,rank.calculated_at
         FROM competition_rank_projections rank
         JOIN competition_entries entry ON entry.id=rank.entry_id
         CROSS JOIN own
        WHERE rank.competition_id=$1 AND rank.participant_type='REAL'
          AND rank.rank BETWEEN GREATEST(1,own.rank-5) AND own.rank+5
        ORDER BY rank.rank,entry.public_entry_id`,
      [competition.id, userId],
    );
    return Object.freeze({
      competitionId: competition.id,
      status: competition.status,
      authoritative: true,
      rankVersion: asBigInt(competition.rank_version).toString(),
      freshness: result.rows[0]?.calculated_at.toISOString() ?? null,
      final: competition.status === "COMPLETED" && competition.final_rank_validated,
      ownRank: result.rows.find((row) => row.user_id === userId)?.rank ?? null,
      entries: Object.freeze(result.rows.map(leaderboardEntry)),
    });
  }

  async myEntry(userId: string, idOrSlug: string) {
    const competition = await loadCompetition(this.clients.database, idOrSlug, false);
    const result = await this.clients.database.query<EntryRow>(
      `SELECT entry.*,account.public_account_id
         FROM competition_entries entry
         JOIN trading_accounts account ON account.id=entry.trading_account_id
        WHERE entry.competition_id=$1 AND entry.user_id=$2 AND entry.participant_type='REAL'`,
      [competition.id, userId],
    );
    const row = result.rows[0];
    return row === undefined ? null : entryResult(row);
  }

  async myAwards(userId: string) {
    const result = await this.clients.database.query<
      {
        id: string;
        public_competition_id: string;
        title: string;
        placement: number;
        reward_type: string;
        configured_value: unknown;
        status: string;
        created_at: Date;
        fulfilled_at: Date | null;
      } & QueryResultRow
    >(
      `SELECT award.id,competition.public_competition_id,competition.title,award.placement,
              award.reward_type,award.configured_value,award.status,award.created_at,award.fulfilled_at
         FROM competition_prize_awards award
         JOIN competitions competition ON competition.id=award.competition_id
        WHERE award.user_id=$1
        ORDER BY award.created_at DESC,award.id`,
      [userId],
    );
    return Object.freeze(
      result.rows.map((row) =>
        Object.freeze({
          id: row.id,
          publicCompetitionId: row.public_competition_id,
          competitionTitle: row.title,
          placement: row.placement,
          rewardType: row.reward_type,
          configuredValue: row.configured_value,
          status: row.status,
          createdAt: row.created_at.toISOString(),
          fulfilledAt: date(row.fulfilled_at),
        }),
      ),
    );
  }

  async join(userId: string, idOrSlug: string, idempotencyKey: string, now = new Date()) {
    return withCompetitionTransaction(this.clients.database.pool, async (transaction) => {
      const competition = await loadCompetition(transaction, idOrSlug, true);
      const scope = `COMPETITION_JOIN:${competition.id}`;
      const requestFingerprint = fingerprint({
        competitionId: competition.id,
        userId,
        participantType: "REAL",
      });
      const replayId = await beginIdempotency(transaction, {
        scope,
        key: idempotencyKey,
        actorType: "TRADER",
        actorId: userId,
        requestFingerprint,
        now,
      });
      if (replayId !== null) return entryResult(await loadEntry(transaction, replayId, false));
      if (
        competition.status !== "REGISTRATION_OPEN" ||
        now < competition.registration_opens_at ||
        now >= competition.registration_closes_at
      ) {
        throw new CompetitionServiceError(
          "COMPETITION_REGISTRATION_CLOSED",
          "Competition registration is not open",
        );
      }
      const userResult = await transaction.query<UserAuthorityRow>(
        `SELECT user_account.id,user_account.display_number,user_account.email_verified_at,
                user_account.status,user_account.created_at,profile.country_code
           FROM users user_account
           JOIN trader_profiles profile ON profile.user_id=user_account.id
          WHERE user_account.id=$1 FOR UPDATE OF user_account`,
        [userId],
      );
      const user = userResult.rows[0];
      if (user === undefined || user.status !== "ACTIVE" || user.email_verified_at === null) {
        throw new CompetitionServiceError(
          "COMPETITION_ELIGIBILITY_DENIED",
          "An active verified trader account is required",
        );
      }
      const eligibilityConfig = eligibility(competition.eligibility_config);
      if (eligibilityConfig.excludedCountries.includes(user.country_code)) {
        throw new CompetitionServiceError(
          "COMPETITION_COUNTRY_INELIGIBLE",
          "Trader country is not eligible for this competition",
        );
      }
      const minimumAge = eligibilityConfig.minimumAccountAgeDays * 86_400_000;
      if (now.getTime() - user.created_at.getTime() < minimumAge) {
        throw new CompetitionServiceError(
          "COMPETITION_ACCOUNT_AGE_INELIGIBLE",
          "Trader account does not meet the minimum age",
        );
      }
      if (eligibilityConfig.requireKycAtEntry) {
        const kyc = await transaction.query(
          `SELECT 1 FROM kyc_cases
            WHERE user_id=$1 AND trigger_type='COMPETITION' AND status='APPROVED' LIMIT 1`,
          [userId],
        );
        if (kyc.rowCount !== 1) {
          throw new CompetitionServiceError(
            "COMPETITION_KYC_REQUIRED",
            "Approved Competition KYC is required",
          );
        }
      }
      const existing = await transaction.query<EntryRow>(
        `SELECT entry.*,account.public_account_id
           FROM competition_entries entry
           JOIN trading_accounts account ON account.id=entry.trading_account_id
          WHERE entry.competition_id=$1 AND entry.user_id=$2 AND entry.participant_type='REAL'`,
        [competition.id, userId],
      );
      if (existing.rows[0] !== undefined) {
        throw new CompetitionServiceError(
          "COMPETITION_ALREADY_JOINED",
          "Trader already has a real entry",
        );
      }
      if (
        competition.max_real_participants !== null &&
        competition.real_participant_count >= competition.max_real_participants
      ) {
        throw new CompetitionServiceError(
          "COMPETITION_CAPACITY_REACHED",
          "Competition capacity has been reached",
        );
      }
      const ruleResult = await transaction.query<
        { rule_snapshot: CompetitionRuleSnapshot } & QueryResultRow
      >(
        `SELECT rule_snapshot FROM competition_rule_versions
          WHERE competition_id=$1 AND version=$2`,
        [competition.id, competition.current_rule_version],
      );
      const rule = ruleResult.rows[0]?.rule_snapshot;
      if (rule === undefined) {
        throw new CompetitionServiceError(
          "COMPETITION_CONFIGURATION_INVALID",
          "Competition rules are unavailable",
        );
      }
      assertCompetitionRuleSnapshot(rule);
      const entryId = randomUUID();
      const accountId = randomUUID();
      const entryNumber = await allocateDisplayNumber(transaction, "COMPETITION_ENTRY");
      const accountNumber = await allocateDisplayNumber(transaction, "COMPETITION_ACCOUNT");
      const publicEntryId = formatPublicId("PZ-CE", entryNumber);
      const publicAccountId = formatPublicId("PZ-CA", accountNumber);
      const publicAlias = `Trader ${asBigInt(user.display_number).toString().slice(-6).padStart(6, "0")}`;
      await transaction.query(
        `INSERT INTO trading_accounts
           (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
            floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,lock_reason,
            rule_snapshot,rule_snapshot_version,created_at,updated_at,version)
         VALUES ($1,$2,$3,'COMPETITION','USD',$4,$4,$4,0,0,0,'PENDING',NULL,$5::jsonb,$6,$7,$7,0)`,
        [
          accountId,
          userId,
          publicAccountId,
          rule.startingBalance,
          JSON.stringify(rule),
          competition.current_rule_version,
          now,
        ],
      );
      await transaction.query(
        `INSERT INTO competition_entries
           (id,public_entry_id,competition_id,user_id,trading_account_id,participant_type,status,
            registration_sequence,public_alias,rule_version,registered_at,maximum_drawdown_percent,
            created_at,updated_at,version)
         VALUES ($1,$2,$3,$4,$5,'REAL','REGISTERED',$6,$7,$8,$9,0,$9,$9,0)`,
        [
          entryId,
          publicEntryId,
          competition.id,
          userId,
          accountId,
          entryNumber.toString(),
          publicAlias,
          competition.current_rule_version,
          now,
        ],
      );
      const nextCount = competition.real_participant_count + 1;
      const thresholdReached =
        competition.start_mode === "PARTICIPANT_THRESHOLD" &&
        competition.participant_threshold !== null &&
        nextCount >= competition.participant_threshold;
      await transaction.query(
        `UPDATE competitions
            SET real_participant_count=$2,
                status=CASE WHEN $3 THEN 'WAITING_FOR_START' ELSE status END,
                updated_at=$4,version=version+1
          WHERE id=$1`,
        [competition.id, nextCount, thresholdReached, now],
      );
      if (thresholdReached) {
        await transaction.query(
          `INSERT INTO competition_operations
             (id,competition_id,operation_type,deduplication_key,status,attempt_count,
              available_at,created_at)
           VALUES ($1,$2,'START',$3,'PENDING',0,$4,$4)
           ON CONFLICT(deduplication_key) DO NOTHING`,
          [randomUUID(), competition.id, `START:THRESHOLD:${competition.id}`, now],
        );
      }
      const response = entryResult({
        id: entryId,
        public_entry_id: publicEntryId,
        competition_id: competition.id,
        user_id: userId,
        trading_account_id: accountId,
        public_account_id: publicAccountId,
        participant_type: "REAL",
        status: "REGISTERED",
        public_alias: publicAlias,
        rule_version: competition.current_rule_version,
        registered_at: now,
        activated_at: null,
        ended_at: null,
        disqualified_at: null,
        final_balance: null,
        final_equity: null,
        maximum_drawdown_percent: "0",
        version: 0n,
      });
      await appendOutbox(
        transaction,
        "CompetitionJoined",
        competition.id,
        {
          competitionId: competition.id,
          entryId,
          userId,
          participantType: "REAL",
          joinedAt: now.toISOString(),
        },
        now,
      );
      await appendAudit(
        transaction,
        {
          competitionId: competition.id,
          entryId,
          eventType: "ENTRY_JOINED",
          actorType: "TRADER",
          actorId: userId,
          after: response,
        },
        now,
      );
      await completeIdempotency(transaction, scope, idempotencyKey, entryId, response, now);
      return response;
    });
  }

  async createTestParticipant(
    competitionId: string,
    input: CreateTestParticipantInput,
    context: CompetitionAdminContext,
    now = new Date(),
  ) {
    return withCompetitionTransaction(this.clients.database.pool, async (transaction) => {
      const competition = await loadCompetition(transaction, competitionId, true);
      if (!["DRAFT", "REGISTRATION_OPEN", "WAITING_FOR_START"].includes(competition.status)) {
        throw new CompetitionServiceError(
          "COMPETITION_CONFIGURATION_LOCKED",
          "Non-real participants can be created only before the competition starts",
        );
      }
      const scope = `COMPETITION_TEST_PARTICIPANT:${competition.id}`;
      const replayId = await beginIdempotency(transaction, {
        scope,
        key: input.idempotencyKey,
        actorType: context.actorRole,
        actorId: context.adminId,
        requestFingerprint: fingerprint({
          competitionId: competition.id,
          userId: input.userId,
          participantType: input.participantType,
          publicAlias: input.publicAlias,
        }),
        now,
      });
      if (replayId !== null) return entryResult(await loadEntry(transaction, replayId, false));
      const userResult = await transaction.query<{ id: string; status: string } & QueryResultRow>(
        `SELECT id,status FROM users WHERE id=$1 FOR UPDATE`,
        [input.userId],
      );
      if (userResult.rows[0]?.status !== "ACTIVE") {
        throw new CompetitionServiceError(
          "COMPETITION_TEST_USER_INVALID",
          "An active test user is required",
        );
      }
      const ruleResult = await transaction.query<
        { rule_snapshot: CompetitionRuleSnapshot } & QueryResultRow
      >(
        `SELECT rule_snapshot FROM competition_rule_versions
          WHERE competition_id=$1 AND version=$2`,
        [competition.id, competition.current_rule_version],
      );
      const rule = ruleResult.rows[0]?.rule_snapshot;
      if (rule === undefined) {
        throw new CompetitionServiceError(
          "COMPETITION_CONFIGURATION_INVALID",
          "Competition rules are unavailable",
        );
      }
      assertCompetitionRuleSnapshot(rule);
      const entryId = randomUUID();
      const accountId = randomUUID();
      const entryNumber = await allocateDisplayNumber(transaction, "COMPETITION_ENTRY");
      const accountNumber = await allocateDisplayNumber(transaction, "COMPETITION_ACCOUNT");
      const publicEntryId = formatPublicId("PZ-CE", entryNumber);
      const publicAccountId = formatPublicId("PZ-CA", accountNumber);
      await transaction.query(
        `INSERT INTO trading_accounts
           (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,
            floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,lock_reason,
            rule_snapshot,rule_snapshot_version,created_at,updated_at,version)
         VALUES ($1,$2,$3,'COMPETITION','USD',$4,$4,$4,0,0,0,'PENDING',NULL,$5::jsonb,$6,$7,$7,0)`,
        [
          accountId,
          input.userId,
          publicAccountId,
          rule.startingBalance,
          JSON.stringify(rule),
          competition.current_rule_version,
          now,
        ],
      );
      await transaction.query(
        `INSERT INTO competition_entries
           (id,public_entry_id,competition_id,user_id,trading_account_id,participant_type,status,
            registration_sequence,public_alias,rule_version,registered_at,maximum_drawdown_percent,
            created_at,updated_at,version)
         VALUES ($1,$2,$3,$4,$5,$6,'REGISTERED',$7,$8,$9,$10,0,$10,$10,0)`,
        [
          entryId,
          publicEntryId,
          competition.id,
          input.userId,
          accountId,
          input.participantType,
          entryNumber.toString(),
          input.publicAlias,
          competition.current_rule_version,
          now,
        ],
      );
      const response = entryResult({
        id: entryId,
        public_entry_id: publicEntryId,
        competition_id: competition.id,
        user_id: input.userId,
        trading_account_id: accountId,
        public_account_id: publicAccountId,
        participant_type: input.participantType,
        status: "REGISTERED",
        public_alias: input.publicAlias,
        rule_version: competition.current_rule_version,
        registered_at: now,
        activated_at: null,
        ended_at: null,
        disqualified_at: null,
        final_balance: null,
        final_equity: null,
        maximum_drawdown_percent: "0",
        version: 0n,
      });
      await appendAudit(
        transaction,
        {
          competitionId: competition.id,
          entryId,
          eventType: "TEST_PARTICIPANT_CREATED",
          actorType: context.actorRole,
          actorId: context.adminId,
          reason: input.reason,
          after: response,
          requestId: context.requestId,
          correlationId: context.correlationId,
        },
        now,
      );
      await appendOutbox(
        transaction,
        "CompetitionTestParticipantCreated",
        competition.id,
        {
          competitionId: competition.id,
          entryId,
          participantType: input.participantType,
          createdAt: now.toISOString(),
        },
        now,
      );
      await completeIdempotency(transaction, scope, input.idempotencyKey, entryId, response, now);
      return response;
    });
  }

  async create(input: CreateCompetitionInput, context: CompetitionAdminContext, now = new Date()) {
    if (input.ruleSnapshot.version !== 1) {
      throw new CompetitionServiceError(
        "COMPETITION_RULE_VERSION_INVALID",
        "Initial rule version must be 1",
      );
    }
    const rules = assertCompetitionRuleSnapshot(input.ruleSnapshot);
    const competitionId = await withCompetitionTransaction(
      this.clients.database.pool,
      async (transaction) => {
        const competitionId = randomUUID();
        const publicNumber = await allocateDisplayNumber(transaction, "COMPETITION");
        const publicCompetitionId = formatPublicId("PZ-COMP", publicNumber);
        await transaction.query(
          `INSERT INTO competitions
           (id,public_competition_id,slug,title,description,status,visibility,start_mode,
            registration_opens_at,registration_closes_at,scheduled_start_at,participant_threshold,
            duration_seconds,max_real_participants,real_participant_count,real_entries_per_user,
            eligibility_config,current_rule_version,rank_version,final_rank_validated,
            created_by_admin_id,created_at,updated_at,version)
         VALUES ($1,$2,$3,$4,$5,'DRAFT','PUBLIC',$6,$7,$8,$9,$10,$11,$12,0,1,$13::jsonb,
                 1,0,false,$14,$15,$15,0)`,
          [
            competitionId,
            publicCompetitionId,
            input.slug,
            input.title,
            input.description,
            input.startMode,
            input.registrationOpensAt,
            input.registrationClosesAt,
            input.scheduledStartAt,
            input.participantThreshold,
            input.durationSeconds,
            input.maxRealParticipants,
            JSON.stringify(input.eligibility),
            context.adminId,
            now,
          ],
        );
        await transaction.query(
          `INSERT INTO competition_rule_versions
           (id,competition_id,version,rule_snapshot,change_summary,created_by_admin_id,created_at)
         VALUES ($1,$2,1,$3::jsonb,'Initial competition rules',$4,$5)`,
          [randomUUID(), competitionId, JSON.stringify(rules), context.adminId, now],
        );
        for (const reward of input.rewards) {
          await transaction.query(
            `INSERT INTO competition_reward_definitions
             (id,competition_id,placement_from,placement_to,reward_type,reward_config,
              config_version,created_by_admin_id,created_at)
           VALUES ($1,$2,$3,$4,$5,$6::jsonb,1,$7,$8)`,
            [
              randomUUID(),
              competitionId,
              reward.placementFrom,
              reward.placementTo,
              reward.rewardType,
              JSON.stringify(reward.config),
              context.adminId,
              now,
            ],
          );
        }
        await appendAudit(
          transaction,
          {
            competitionId,
            eventType: "COMPETITION_CREATED",
            actorType: context.actorRole,
            actorId: context.adminId,
            after: { publicCompetitionId, ...input },
            requestId: context.requestId,
            correlationId: context.correlationId,
          },
          now,
        );
        await appendOutbox(
          transaction,
          "CompetitionCreated",
          competitionId,
          { competitionId, publicCompetitionId, createdAt: now.toISOString() },
          now,
        );
        return competitionId;
      },
    );
    return this.detail(competitionId, true);
  }

  async update(
    competitionId: string,
    input: UpdateCompetitionInput,
    context: CompetitionAdminContext,
    now = new Date(),
  ) {
    await withCompetitionTransaction(this.clients.database.pool, async (transaction) => {
      const current = await loadCompetition(transaction, competitionId, true);
      if (!["DRAFT", "REGISTRATION_OPEN", "WAITING_FOR_START"].includes(current.status)) {
        throw new CompetitionServiceError(
          "COMPETITION_CONFIGURATION_LOCKED",
          "Active competition configuration is immutable",
        );
      }
      if (context.actorRole !== "SUPER_ADMIN" && current.status !== "DRAFT") {
        throw new CompetitionServiceError(
          "COMPETITION_CONFIGURATION_LOCKED",
          "Scoped Admins can update only draft competitions",
        );
      }
      const opensAt = input.registrationOpensAt ?? current.registration_opens_at;
      const closesAt = input.registrationClosesAt ?? current.registration_closes_at;
      const maximum =
        input.maxRealParticipants === undefined
          ? current.max_real_participants
          : input.maxRealParticipants;
      if (closesAt <= opensAt || (maximum !== null && maximum < current.real_participant_count)) {
        throw new CompetitionServiceError(
          "COMPETITION_CONFIGURATION_INVALID",
          "Updated competition window or capacity is invalid",
        );
      }
      let nextRuleVersion = current.current_rule_version;
      if (input.ruleSnapshot !== undefined) {
        nextRuleVersion += 1;
        if (input.ruleSnapshot.version !== nextRuleVersion) {
          throw new CompetitionServiceError(
            "COMPETITION_RULE_VERSION_INVALID",
            "Rule snapshot version must be sequential",
          );
        }
        const rule = assertCompetitionRuleSnapshot(input.ruleSnapshot);
        await transaction.query(
          `INSERT INTO competition_rule_versions
             (id,competition_id,version,rule_snapshot,change_summary,created_by_admin_id,created_at)
           VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7)`,
          [
            randomUUID(),
            current.id,
            nextRuleVersion,
            JSON.stringify(rule),
            input.changeSummary,
            context.adminId,
            now,
          ],
        );
        await transaction.query(
          `UPDATE trading_accounts account
              SET rule_snapshot=$2::jsonb,rule_snapshot_version=$3,updated_at=$4,version=account.version+1
             FROM competition_entries entry
            WHERE entry.competition_id=$1 AND entry.trading_account_id=account.id
              AND account.status='PENDING'`,
          [current.id, JSON.stringify(rule), nextRuleVersion, now],
        );
        await transaction.query(
          `UPDATE competition_entries SET rule_version=$2,updated_at=$3,version=version+1
            WHERE competition_id=$1 AND status='REGISTERED'`,
          [current.id, nextRuleVersion, now],
        );
      }
      await transaction.query(
        `UPDATE competitions
            SET title=$2,description=$3,registration_opens_at=$4,registration_closes_at=$5,
                max_real_participants=$6,eligibility_config=$7::jsonb,current_rule_version=$8,
                updated_at=$9,version=version+1
          WHERE id=$1`,
        [
          current.id,
          input.title ?? current.title,
          input.description ?? current.description,
          opensAt,
          closesAt,
          maximum,
          JSON.stringify(input.eligibility ?? current.eligibility_config),
          nextRuleVersion,
          now,
        ],
      );
      await appendAudit(
        transaction,
        {
          competitionId: current.id,
          eventType: "COMPETITION_CONFIGURATION_UPDATED",
          actorType: context.actorRole,
          actorId: context.adminId,
          reason: input.changeSummary,
          before: competitionSummary(current),
          after: input,
          requestId: context.requestId,
          correlationId: context.correlationId,
        },
        now,
      );
      await appendOutbox(
        transaction,
        "CompetitionConfigurationChanged",
        current.id,
        {
          competitionId: current.id,
          ruleVersion: nextRuleVersion,
          changeSummary: input.changeSummary,
        },
        now,
      );
    });
    return this.detail(competitionId, true);
  }

  async openRegistration(
    competitionId: string,
    input: AdminCompetitionAction,
    context: CompetitionAdminContext,
    now = new Date(),
  ) {
    if (input.confirmation !== "OPEN REGISTRATION") {
      throw new CompetitionServiceError(
        "COMPETITION_CONFIRMATION_INVALID",
        "Typed confirmation does not match the action",
      );
    }
    await withCompetitionTransaction(this.clients.database.pool, async (transaction) => {
      const competition = await loadCompetition(transaction, competitionId, true);
      if (competition.status !== "DRAFT") {
        throw new CompetitionServiceError(
          "COMPETITION_STATE_CONFLICT",
          "Only a draft competition can open registration",
        );
      }
      if (competition.registration_closes_at <= now) {
        throw new CompetitionServiceError(
          "COMPETITION_CONFIGURATION_INVALID",
          "Registration close is in the past",
        );
      }
      await transaction.query(
        `UPDATE competitions SET status='REGISTRATION_OPEN',updated_at=$2,version=version+1 WHERE id=$1`,
        [competition.id, now],
      );
      await appendAudit(
        transaction,
        {
          competitionId: competition.id,
          eventType: "REGISTRATION_OPENED",
          actorType: context.actorRole,
          actorId: context.adminId,
          reason: input.reason,
          before: { status: competition.status },
          after: { status: "REGISTRATION_OPEN" },
          requestId: context.requestId,
          correlationId: context.correlationId,
        },
        now,
      );
      await appendOutbox(
        transaction,
        "CompetitionRegistrationOpened",
        competition.id,
        { competitionId: competition.id },
        now,
      );
    });
    return this.detail(competitionId, true);
  }

  async enqueueAction(
    competitionId: string,
    operationType:
      "START" | "END" | "FINALIZE" | "REBUILD_RANKING" | "FULFILL_REWARDS" | "RECONCILE",
    input: AdminCompetitionAction,
    context: CompetitionAdminContext,
    now = new Date(),
  ) {
    const confirmations: Readonly<Record<typeof operationType, string>> = {
      START: "START COMPETITION",
      END: "END COMPETITION",
      FINALIZE: "FINALIZE COMPETITION",
      REBUILD_RANKING: "REBUILD RANKING",
      FULFILL_REWARDS: "FULFILL REWARDS",
      RECONCILE: "RECONCILE COMPETITION",
    };
    if (input.confirmation !== confirmations[operationType]) {
      throw new CompetitionServiceError(
        "COMPETITION_CONFIRMATION_INVALID",
        "Typed confirmation does not match the action",
      );
    }
    return withCompetitionTransaction(this.clients.database.pool, async (transaction) => {
      const competition = await loadCompetition(transaction, competitionId, true);
      const allowed: Readonly<Record<typeof operationType, readonly string[]>> = {
        START: ["REGISTRATION_OPEN", "WAITING_FOR_START"],
        END: ["ACTIVE"],
        FINALIZE: ["ENDED", "FINALIZING"],
        REBUILD_RANKING: ["ACTIVE", "ENDED", "FINALIZING"],
        FULFILL_REWARDS: ["COMPLETED"],
        RECONCILE: [
          "REGISTRATION_OPEN",
          "WAITING_FOR_START",
          "ACTIVE",
          "ENDED",
          "FINALIZING",
          "COMPLETED",
        ],
      };
      if (!allowed[operationType].includes(competition.status)) {
        throw new CompetitionServiceError(
          "COMPETITION_STATE_CONFLICT",
          `Cannot run ${operationType} from ${competition.status}`,
        );
      }
      const operationId = randomUUID();
      const inserted = await transaction.query<{ id: string } & QueryResultRow>(
        `INSERT INTO competition_operations
           (id,competition_id,operation_type,deduplication_key,status,attempt_count,available_at,created_at)
         VALUES ($1,$2,$3,$4,'PENDING',0,$5,$5)
         ON CONFLICT(deduplication_key) DO UPDATE SET deduplication_key=EXCLUDED.deduplication_key
         RETURNING id`,
        [
          operationId,
          competition.id,
          operationType,
          `${operationType}:ADMIN:${competition.id}:${input.idempotencyKey}`,
          now,
        ],
      );
      const id = inserted.rows[0]?.id;
      if (id === undefined)
        throw new CompetitionServiceError(
          "COMPETITION_OPERATION_FAILED",
          "Operation could not be queued",
        );
      await appendAudit(
        transaction,
        {
          competitionId: competition.id,
          eventType: `OPERATION_${operationType}_QUEUED`,
          actorType: context.actorRole,
          actorId: context.adminId,
          reason: input.reason,
          after: { operationId: id },
          requestId: context.requestId,
          correlationId: context.correlationId,
        },
        now,
      );
      return Object.freeze({ operationId: id, operationType, status: "PENDING" });
    });
  }

  async cancel(
    competitionId: string,
    input: AdminCompetitionAction,
    context: CompetitionAdminContext,
    now = new Date(),
  ) {
    if (input.confirmation !== "CANCEL COMPETITION") {
      throw new CompetitionServiceError(
        "COMPETITION_CONFIRMATION_INVALID",
        "Typed confirmation does not match the action",
      );
    }
    await withCompetitionTransaction(this.clients.database.pool, async (transaction) => {
      const competition = await loadCompetition(transaction, competitionId, true);
      if (["COMPLETED", "CANCELLED"].includes(competition.status)) {
        throw new CompetitionServiceError(
          "COMPETITION_STATE_CONFLICT",
          "Competition cannot be cancelled from its current state",
        );
      }
      await transaction.query(
        `UPDATE competitions SET status='CANCELLED',cancelled_at=$2,cancellation_reason=$3,
                updated_at=$2,version=version+1 WHERE id=$1`,
        [competition.id, now, input.reason],
      );
      await transaction.query(
        `UPDATE trading_accounts account SET status='LOCKED',lock_reason='COMPETITION_CANCELLED',
                updated_at=$2,version=account.version+1
           FROM competition_entries entry
          WHERE entry.competition_id=$1 AND entry.trading_account_id=account.id
            AND account.status IN ('PENDING','ACTIVE')`,
        [competition.id, now],
      );
      await transaction.query(
        `INSERT INTO competition_operations
           (id,competition_id,operation_type,deduplication_key,status,attempt_count,available_at,created_at)
         VALUES ($1,$2,'END',$3,'PENDING',0,$4,$4)
         ON CONFLICT(deduplication_key) DO NOTHING`,
        [randomUUID(), competition.id, `END:CANCEL:${competition.id}:${input.idempotencyKey}`, now],
      );
      await appendAudit(
        transaction,
        {
          competitionId: competition.id,
          eventType: "COMPETITION_CANCELLED",
          actorType: context.actorRole,
          actorId: context.adminId,
          reason: input.reason,
          before: { status: competition.status },
          after: { status: "CANCELLED" },
          requestId: context.requestId,
          correlationId: context.correlationId,
        },
        now,
      );
      await appendOutbox(
        transaction,
        "CompetitionCancelled",
        competition.id,
        { competitionId: competition.id, reason: input.reason },
        now,
      );
    });
    return this.detail(competitionId, true);
  }

  async participants(competitionId: string, limit = 200) {
    await loadCompetition(this.clients.database, competitionId, false);
    const result = await this.clients.database.query<EntryRow>(
      `SELECT entry.*,account.public_account_id
         FROM competition_entries entry
         JOIN trading_accounts account ON account.id=entry.trading_account_id
        WHERE entry.competition_id=$1
        ORDER BY entry.registration_sequence LIMIT $2`,
      [competitionId, limit],
    );
    return Object.freeze(result.rows.map(entryResult));
  }

  async rewards(competitionId: string) {
    await loadCompetition(this.clients.database, competitionId, false);
    const [definitions, awards] = await Promise.all([
      this.clients.database.query<
        {
          id: string;
          placement_from: number;
          placement_to: number;
          reward_type: string;
          reward_config: unknown;
          config_version: number;
        } & QueryResultRow
      >(
        `SELECT id,placement_from,placement_to,reward_type,reward_config,config_version
           FROM competition_reward_definitions WHERE competition_id=$1
          ORDER BY placement_from,reward_type,id`,
        [competitionId],
      ),
      this.clients.database.query<
        {
          id: string;
          entry_id: string;
          public_entry_id: string;
          public_alias: string;
          user_id: string;
          placement: number;
          reward_type: string;
          configured_value: unknown;
          status: string;
          failure_code: string | null;
          created_at: Date;
          fulfilled_at: Date | null;
          kyc_status: string | null;
          payout_status: string | null;
          challenge_id: string | null;
          public_certificate_id: string | null;
          badge_key: string | null;
        } & QueryResultRow
      >(
        `SELECT award.id,award.entry_id,entry.public_entry_id,entry.public_alias,award.user_id,
                award.placement,award.reward_type,award.configured_value,award.status,
                award.failure_code,award.created_at,award.fulfilled_at,
                (SELECT kyc.status FROM kyc_cases kyc
                  WHERE kyc.user_id=award.user_id AND kyc.trigger_type='COMPETITION'
                  ORDER BY (kyc.status='APPROVED') DESC,kyc.created_at DESC LIMIT 1) AS kyc_status,
                payout.status AS payout_status,challenge.id AS challenge_id,
                certificate.public_certificate_id,badge.badge_key
           FROM competition_prize_awards award
           JOIN competition_entries entry ON entry.id=award.entry_id
           LEFT JOIN payout_requests payout ON payout.competition_prize_award_id=award.id
           LEFT JOIN challenge_orders challenge_order ON challenge_order.competition_prize_award_id=award.id
           LEFT JOIN challenges challenge ON challenge.challenge_order_id=challenge_order.id
           LEFT JOIN competition_certificates certificate ON certificate.award_id=award.id
           LEFT JOIN competition_badges badge ON badge.award_id=award.id
          WHERE award.competition_id=$1
          ORDER BY award.placement,award.reward_type,award.id`,
        [competitionId],
      ),
    ]);
    return Object.freeze({
      definitions: Object.freeze(
        definitions.rows.map((row) =>
          Object.freeze({
            id: row.id,
            placementFrom: row.placement_from,
            placementTo: row.placement_to,
            rewardType: row.reward_type,
            config: row.reward_config,
            configVersion: row.config_version,
          }),
        ),
      ),
      awards: Object.freeze(
        awards.rows.map((row) =>
          Object.freeze({
            id: row.id,
            entryId: row.entry_id,
            publicEntryId: row.public_entry_id,
            publicAlias: row.public_alias,
            userId: row.user_id,
            placement: row.placement,
            rewardType: row.reward_type,
            configuredValue: row.configured_value,
            status: row.status,
            failureCode: row.failure_code,
            kycStatus: row.kyc_status,
            payoutStatus: row.payout_status,
            challengeId: row.challenge_id,
            publicCertificateId: row.public_certificate_id,
            badgeKey: row.badge_key,
            createdAt: row.created_at.toISOString(),
            fulfilledAt: date(row.fulfilled_at),
          }),
        ),
      ),
    });
  }

  async disqualify(
    competitionId: string,
    entryId: string,
    input: DisqualifyEntryInput,
    context: CompetitionAdminContext,
    now = new Date(),
  ) {
    return withCompetitionTransaction(this.clients.database.pool, async (transaction) => {
      const competition = await loadCompetition(transaction, competitionId, true);
      const entry = await loadEntry(transaction, entryId, true);
      if (entry.competition_id !== competition.id) {
        throw new CompetitionServiceError(
          "COMPETITION_ENTRY_NOT_FOUND",
          "Competition entry was not found",
        );
      }
      if (!["ACTIVE", "ENDED", "FINALIZING"].includes(competition.status)) {
        throw new CompetitionServiceError(
          "COMPETITION_STATE_CONFLICT",
          "Entry cannot be disqualified now",
        );
      }
      const scope = `COMPETITION_DQ:${competition.id}:${entry.id}`;
      const requestFingerprint = fingerprint(input);
      const replay = await beginIdempotency(transaction, {
        scope,
        key: input.idempotencyKey,
        actorType: context.actorRole,
        actorId: context.adminId,
        requestFingerprint,
        now,
      });
      if (replay !== null) return entryResult(await loadEntry(transaction, replay, false));
      if (entry.status === "DISQUALIFIED") {
        throw new CompetitionServiceError(
          "COMPETITION_ENTRY_ALREADY_DISQUALIFIED",
          "Entry is already disqualified",
        );
      }
      await transaction.query(
        `UPDATE competition_entries SET status='DISQUALIFIED',disqualified_at=$2,
                updated_at=$2,version=version+1 WHERE id=$1`,
        [entry.id, now],
      );
      await transaction.query(
        `UPDATE trading_accounts SET status='LOCKED',lock_reason=$2,updated_at=$3,version=version+1
          WHERE id=$1 AND status IN ('PENDING','ACTIVE')`,
        [entry.trading_account_id, `COMPETITION_DQ:${input.ruleCode}`, now],
      );
      await transaction.query(
        `INSERT INTO competition_disqualifications
           (id,competition_id,entry_id,source,rule_code,reason,evidence,actor_type,actor_id,created_at)
         VALUES ($1,$2,$3,'MANUAL',$4,$5,$6::jsonb,$7,$8,$9)`,
        [
          randomUUID(),
          competition.id,
          entry.id,
          input.ruleCode,
          input.reason,
          JSON.stringify(input.evidence),
          context.actorRole,
          context.adminId,
          now,
        ],
      );
      await transaction.query(
        `INSERT INTO competition_operations
           (id,competition_id,operation_type,deduplication_key,status,attempt_count,available_at,created_at)
         VALUES ($1,$2,'REBUILD_RANKING',$3,'PENDING',0,$4,$4)
         ON CONFLICT(deduplication_key) DO NOTHING`,
        [randomUUID(), competition.id, `REBUILD:DQ:${entry.id}:${input.idempotencyKey}`, now],
      );
      await appendAudit(
        transaction,
        {
          competitionId: competition.id,
          entryId: entry.id,
          eventType: "ENTRY_DISQUALIFIED",
          actorType: context.actorRole,
          actorId: context.adminId,
          reason: input.reason,
          before: entryResult(entry),
          after: { status: "DISQUALIFIED", ruleCode: input.ruleCode, evidence: input.evidence },
          requestId: context.requestId,
          correlationId: context.correlationId,
        },
        now,
      );
      await appendOutbox(
        transaction,
        "CompetitionEntryDisqualified",
        competition.id,
        {
          competitionId: competition.id,
          entryId: entry.id,
          userId: entry.user_id,
          ruleCode: input.ruleCode,
        },
        now,
      );
      const updated = await loadEntry(transaction, entry.id, false);
      const response = entryResult(updated);
      await completeIdempotency(transaction, scope, input.idempotencyKey, entry.id, response, now);
      return response;
    });
  }

  async correct(
    competitionId: string,
    entryId: string,
    input: CorrectEntryInput,
    context: CompetitionAdminContext,
    now = new Date(),
  ) {
    return withCompetitionTransaction(this.clients.database.pool, async (transaction) => {
      const competition = await loadCompetition(transaction, competitionId, true);
      const entry = await loadEntry(transaction, entryId, true);
      if (entry.competition_id !== competition.id) {
        throw new CompetitionServiceError(
          "COMPETITION_ENTRY_NOT_FOUND",
          "Competition entry was not found",
        );
      }
      if (!["ENDED", "FINALIZING"].includes(competition.status)) {
        throw new CompetitionServiceError(
          "COMPETITION_CORRECTION_WINDOW_CLOSED",
          "Corrections are allowed only before completion while finalization is held",
        );
      }
      const scope = `COMPETITION_CORRECTION:${competition.id}:${entry.id}`;
      const replay = await beginIdempotency(transaction, {
        scope,
        key: input.idempotencyKey,
        actorType: context.actorRole,
        actorId: context.adminId,
        requestFingerprint: fingerprint(input),
        now,
      });
      if (replay !== null) return entryResult(await loadEntry(transaction, replay, false));
      const before = entryResult(entry);
      const nextStatus =
        input.correctionType === "DQ_REVERSAL" && entry.status === "DISQUALIFIED"
          ? "ENDED"
          : entry.status;
      await transaction.query(
        `UPDATE competition_entries
            SET status=$2,disqualified_at=CASE WHEN $2='ENDED' THEN NULL ELSE disqualified_at END,
                final_balance=$3,final_equity=$4,maximum_drawdown_percent=$5,
                updated_at=$6,version=version+1
          WHERE id=$1`,
        [
          entry.id,
          nextStatus,
          input.correctedBalance,
          input.correctedEquity,
          input.correctedMaximumDrawdownPercent,
          now,
        ],
      );
      const after = await loadEntry(transaction, entry.id, false);
      await transaction.query(
        `INSERT INTO competition_corrections
           (id,competition_id,entry_id,correction_type,before_snapshot,after_snapshot,
            impact_assessment,reason,created_by_admin_id,created_at)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,$9,$10)`,
        [
          randomUUID(),
          competition.id,
          entry.id,
          input.correctionType,
          JSON.stringify(before),
          JSON.stringify(entryResult(after)),
          input.impactAssessment,
          input.reason,
          context.adminId,
          now,
        ],
      );
      await transaction.query(
        `UPDATE competitions SET final_rank_validated=false,status='FINALIZING',updated_at=$2,
                version=version+1 WHERE id=$1`,
        [competition.id, now],
      );
      await transaction.query(
        `INSERT INTO competition_operations
           (id,competition_id,operation_type,deduplication_key,status,attempt_count,available_at,created_at)
         VALUES ($1,$2,'REBUILD_RANKING',$3,'PENDING',0,$4,$4)
         ON CONFLICT(deduplication_key) DO NOTHING`,
        [
          randomUUID(),
          competition.id,
          `REBUILD:CORRECTION:${entry.id}:${input.idempotencyKey}`,
          now,
        ],
      );
      await appendAudit(
        transaction,
        {
          competitionId: competition.id,
          entryId: entry.id,
          eventType: "ENTRY_RESULT_CORRECTED",
          actorType: context.actorRole,
          actorId: context.adminId,
          reason: input.reason,
          before,
          after: entryResult(after),
          requestId: context.requestId,
          correlationId: context.correlationId,
        },
        now,
      );
      await appendOutbox(
        transaction,
        "CompetitionResultCorrected",
        competition.id,
        {
          competitionId: competition.id,
          entryId: entry.id,
          impactAssessment: input.impactAssessment,
        },
        now,
      );
      const response = entryResult(after);
      await completeIdempotency(transaction, scope, input.idempotencyKey, entry.id, response, now);
      return response;
    });
  }

  async reconciliationIssues(competitionId: string) {
    await loadCompetition(this.clients.database, competitionId, false);
    const result = await this.clients.database.query<
      {
        id: string;
        entry_id: string | null;
        issue_code: string;
        severity: string;
        evidence: unknown;
        status: string;
        detected_at: Date;
        resolved_at: Date | null;
        resolution: string | null;
      } & QueryResultRow
    >(
      `SELECT id,entry_id,issue_code,severity,evidence,status,detected_at,resolved_at,resolution
         FROM competition_reconciliation_issues WHERE competition_id=$1
        ORDER BY (status='OPEN') DESC,detected_at DESC,id`,
      [competitionId],
    );
    return Object.freeze(
      result.rows.map((row) =>
        Object.freeze({
          id: row.id,
          entryId: row.entry_id,
          issueCode: row.issue_code,
          severity: row.severity,
          evidence: row.evidence,
          status: row.status,
          detectedAt: row.detected_at.toISOString(),
          resolvedAt: date(row.resolved_at),
          resolution: row.resolution,
        }),
      ),
    );
  }

  async supportLookup(query: SupportCompetitionQuery) {
    const parameters = [query.competitionId ?? null, query.entryId ?? null, query.publicId ?? null];
    const result = await this.clients.database.query<
      {
        competition_id: string;
        public_competition_id: string;
        competition_title: string;
        competition_status: string;
        entry_id: string | null;
        public_entry_id: string | null;
        public_account_id: string | null;
        participant_type: string | null;
        entry_status: string | null;
        registered_at: Date | null;
        disqualified_at: Date | null;
        rank: number | null;
        prize_rank: number | null;
        prize_eligible: boolean | null;
        score: string | null;
        profit_percent: string | null;
        net_pnl: string | null;
        maximum_drawdown_percent: string | null;
        calculated_at: Date | null;
        ranking_config: unknown;
        latest_disqualification: unknown;
        correction_history: unknown;
        recent_trades: unknown;
        recent_risk_events: unknown;
        known_incidents: unknown;
      } & QueryResultRow
    >(
      `SELECT competition.id AS competition_id,competition.public_competition_id,
              competition.title AS competition_title,competition.status AS competition_status,
              entry.id AS entry_id,entry.public_entry_id,account.public_account_id,
              entry.participant_type,entry.status AS entry_status,entry.registered_at,
              entry.disqualified_at,rank.rank,rank.prize_rank,rank.prize_eligible,
              rank.score,rank.profit_percent,rank.net_pnl,rank.maximum_drawdown_percent,
              rank.calculated_at,rule.rule_snapshot->'ranking' AS ranking_config,
              COALESCE((
                SELECT jsonb_build_object(
                  'ruleCode',dq.rule_code,'reason',dq.reason,'source',dq.source,
                  'evidence',dq.evidence,'createdAt',dq.created_at
                )
                  FROM competition_disqualifications dq
                 WHERE dq.entry_id=entry.id ORDER BY dq.created_at DESC,dq.id DESC LIMIT 1
              ),'null'::jsonb) AS latest_disqualification,
              COALESCE((
                SELECT jsonb_agg(jsonb_build_object(
                  'correctionType',correction.correction_type,'reason',correction.reason,
                  'impactAssessment',correction.impact_assessment,'createdAt',correction.created_at
                ) ORDER BY correction.created_at DESC)
                  FROM competition_corrections correction WHERE correction.entry_id=entry.id
              ),'[]'::jsonb) AS correction_history,
              COALESCE((
                SELECT jsonb_agg(to_jsonb(recent_trade) ORDER BY recent_trade.executed_at DESC)
                  FROM (
                    SELECT execution_type AS "executionType",symbol,side,volume,
                           execution_price AS "executionPrice",commission,swap,
                           net_realized_pnl AS "netRealizedPnl",executed_at
                      FROM trade_executions
                     WHERE trading_account_id=entry.trading_account_id
                     ORDER BY executed_at DESC,id DESC LIMIT 10
                  ) recent_trade
              ),'[]'::jsonb) AS recent_trades,
              COALESCE((
                SELECT jsonb_agg(to_jsonb(risk_event) ORDER BY risk_event.detected_at DESC)
                  FROM (
                    SELECT rule_type AS "ruleType",threshold,reference_value AS "referenceValue",
                           observed_balance AS "observedBalance",observed_equity AS "observedEquity",
                           status,detected_at
                      FROM risk_breaches
                     WHERE trading_account_id=entry.trading_account_id AND profile_type='COMPETITION'
                     ORDER BY detected_at DESC,id DESC LIMIT 10
                  ) risk_event
              ),'[]'::jsonb) AS recent_risk_events,
              COALESCE((
                SELECT jsonb_agg(jsonb_build_object(
                  'code',issue.issue_code,'severity',issue.severity,'status',issue.status,
                  'detectedAt',issue.detected_at,'resolution',issue.resolution
                ) ORDER BY issue.detected_at DESC)
                  FROM competition_reconciliation_issues issue
                 WHERE issue.competition_id=competition.id AND issue.status='OPEN'
              ),'[]'::jsonb) AS known_incidents
         FROM competitions competition
         JOIN competition_rule_versions rule
           ON rule.competition_id=competition.id AND rule.version=competition.current_rule_version
         LEFT JOIN competition_entries entry ON entry.competition_id=competition.id
         LEFT JOIN trading_accounts account ON account.id=entry.trading_account_id
         LEFT JOIN competition_rank_projections rank ON rank.entry_id=entry.id
        WHERE ($1::uuid IS NOT NULL AND competition.id=$1)
           OR ($2::uuid IS NOT NULL AND entry.id=$2)
           OR ($3::text IS NOT NULL AND ($3 IN (competition.public_competition_id,competition.slug,entry.public_entry_id,account.public_account_id)))
        ORDER BY entry.registration_sequence NULLS FIRST LIMIT 250`,
      parameters,
    );
    if (result.rows.length === 0) {
      throw new CompetitionServiceError(
        "COMPETITION_NOT_FOUND",
        "Competition context was not found",
      );
    }
    return Object.freeze(
      result.rows.map((row) =>
        Object.freeze({
          competitionId: row.competition_id,
          publicCompetitionId: row.public_competition_id,
          competitionTitle: row.competition_title,
          competitionStatus: row.competition_status,
          entryId: row.entry_id,
          publicEntryId: row.public_entry_id,
          publicAccountId: row.public_account_id,
          participantType: row.participant_type,
          entryStatus: row.entry_status,
          registeredAt: date(row.registered_at),
          disqualifiedAt: date(row.disqualified_at),
          rank: row.rank,
          prizeRank: row.prize_rank,
          prizeEligible: row.prize_eligible,
          score: row.score,
          profitPercent: row.profit_percent,
          netPnl: row.net_pnl,
          maximumDrawdownPercent: row.maximum_drawdown_percent,
          calculatedAt: date(row.calculated_at),
          rankingConfig: row.ranking_config,
          latestDisqualification: row.latest_disqualification,
          correctionHistory: row.correction_history,
          recentTrades: row.recent_trades,
          recentRiskEvents: row.recent_risk_events,
          knownIncidents: row.known_incidents,
          readOnly: true,
        }),
      ),
    );
  }
}
