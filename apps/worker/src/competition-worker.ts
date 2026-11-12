import { createHash, randomUUID } from "node:crypto";
import {
  withTransaction,
  type DatabaseClient,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import {
  assertCompetitionRuleSnapshot,
  rankCompetitionEntries,
  type CompetitionEntryStatus,
  type CompetitionParticipantType,
  type CompetitionRankInput,
  type CompetitionRuleSnapshot,
} from "@propfirm/shared/competitions";
import type { CompetitionRewardApiClient } from "./competition-reward-api.client.js";
import { InFlightTracker } from "./in-flight.js";

type WorkerOperationType = "REBUILD_RANKING" | "FINALIZE" | "FULFILL_REWARDS" | "RECONCILE";

interface OperationRow extends QueryResultRow {
  readonly id: string;
  readonly competition_id: string;
  readonly operation_type: WorkerOperationType;
  readonly attempt_count: number;
}

interface CompetitionRow extends QueryResultRow {
  readonly id: string;
  readonly status: string;
  readonly current_rule_version: number;
  readonly rank_version: string | bigint;
  readonly rule_snapshot: unknown;
}

interface RankEntryRow extends QueryResultRow {
  readonly id: string;
  readonly public_entry_id: string;
  readonly participant_type: CompetitionParticipantType;
  readonly status: CompetitionEntryStatus;
  readonly starting_balance: string;
  readonly balance: string;
  readonly equity_snapshot: string;
  readonly final_balance: string | null;
  readonly final_equity: string | null;
  readonly maximum_drawdown_percent: string;
  readonly score_reached_at: Date | null;
  readonly registered_at: Date;
  readonly previous_score: string | null;
}

interface RewardRow extends QueryResultRow {
  readonly id: string;
  readonly competition_id: string;
  readonly entry_id: string;
  readonly user_id: string;
  readonly placement: number;
  readonly reward_type: "FREE_CHALLENGE" | "CERTIFICATE" | "BADGE";
  readonly configured_value: unknown;
}

interface ClaimedRewardRow extends RewardRow {
  readonly claimId: string;
}

interface ReconciliationIssue {
  readonly key: string;
  readonly code: string;
  readonly severity: "WARNING" | "CRITICAL";
  readonly entryId: string | null;
  readonly evidence: Readonly<Record<string, unknown>>;
}

function errorCode(error: unknown): string {
  const value = error instanceof Error ? error.message : "UNKNOWN_ERROR";
  return value
    .replace(/[^A-Z0-9_:-]/gi, "_")
    .slice(0, 160)
    .toUpperCase();
}

function canonicalDecimal(value: string): string {
  const normalized = value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "") : value;
  return normalized === "-0" || normalized === "" ? "0" : normalized;
}

function asBigInt(value: string | bigint): bigint {
  return typeof value === "bigint" ? value : BigInt(value);
}

function objectConfig(value: unknown): Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("COMPETITION_REWARD_CONFIGURATION_INVALID");
  }
  return value as Readonly<Record<string, unknown>>;
}

async function appendOutbox(
  transaction: DatabaseTransaction,
  eventType: string,
  aggregateId: string,
  payload: Readonly<Record<string, unknown>>,
  now: Date,
): Promise<void> {
  await transaction.query(
    `INSERT INTO outbox_messages
       (id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
     VALUES ($1,$2,'Competition',$3,$4::jsonb,$5,$5,0)`,
    [randomUUID(), eventType, aggregateId, JSON.stringify(payload), now],
  );
}

export class CompetitionWorker {
  #timer: ReturnType<typeof setInterval> | undefined;
  #running = false;
  #stopping = false;
  readonly #inFlight = new InFlightTracker();

  constructor(
    private readonly database: DatabaseClient,
    private readonly rewards: CompetitionRewardApiClient,
    private readonly instanceId = `competition-worker-${randomUUID()}`,
    private readonly intervalMilliseconds = 1_000,
  ) {}

  /** R-09: set by `startLoop`; called after each completed run. */
  onTick: () => void = () => undefined;

  start(): void {
    if (this.#timer !== undefined) return;
    this.#stopping = false;
    void this.runOnce(new Date()).catch((error: unknown) => {
      console.error(
        JSON.stringify({ event: "competition_worker_tick_failed", code: errorCode(error) }),
      );
    });
    this.#timer = setInterval(() => {
      void this.runOnce(new Date()).catch((error: unknown) => {
        console.error(
          JSON.stringify({ event: "competition_worker_tick_failed", code: errorCode(error) }),
        );
      });
    }, this.intervalMilliseconds);
  }

  /** R-03: stops scheduling, claims no further operation, and resolves once the running one ends. */
  async stop(): Promise<void> {
    this.#stopping = true;
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#inFlight.drain();
  }

  runOnce(now: Date, operationLimit = 25): Promise<number> {
    return this.#inFlight.track(this.#runOnce(now, operationLimit));
  }

  async #runOnce(now: Date, operationLimit: number): Promise<number> {
    if (this.#running) return 0;
    this.#running = true;
    try {
      await this.#schedule(now);
      let processed = 0;
      while (processed < operationLimit && !this.#stopping) {
        const operation = await this.#claimOperation(now);
        if (operation === undefined) break;
        try {
          await this.#process(operation, now);
          await this.#completeOperation(operation.id, now);
        } catch (error: unknown) {
          await this.#failOperation(operation, error, now);
        }
        processed += 1;
      }
      this.onTick();
      return processed;
    } finally {
      this.#running = false;
    }
  }

  async #schedule(now: Date): Promise<void> {
    const rankingBucket = Math.floor(now.getTime() / 5_000).toString();
    const reconciliationBucket = Math.floor(now.getTime() / 60_000).toString();
    const staleReward = new Date(now.getTime() - 5 * 60_000);
    await withTransaction(this.database.pool, async (transaction) => {
      await transaction.query(
        `UPDATE competitions
            SET status='WAITING_FOR_START',updated_at=$1,version=version+1
          WHERE status='REGISTRATION_OPEN' AND registration_closes_at<=$1`,
        [now],
      );
      await transaction.query(
        `INSERT INTO competition_operations
           (id,competition_id,operation_type,deduplication_key,status,attempt_count,available_at,created_at)
         SELECT gen_random_uuid(),id,'START','START:SCHEDULE:' || id,'PENDING',0,$1,$1
           FROM competitions
          WHERE start_mode='FIXED_SCHEDULE' AND status IN ('REGISTRATION_OPEN','WAITING_FOR_START')
            AND scheduled_start_at<=$1
         ON CONFLICT (deduplication_key) DO NOTHING`,
        [now],
      );
      await transaction.query(
        `INSERT INTO competition_operations
           (id,competition_id,operation_type,deduplication_key,status,attempt_count,available_at,created_at)
         SELECT gen_random_uuid(),id,'END','END:SCHEDULE:' || id,'PENDING',0,$1,$1
           FROM competitions WHERE status='ACTIVE' AND ends_at<=$1
         ON CONFLICT (deduplication_key) DO NOTHING`,
        [now],
      );
      await transaction.query(
        `INSERT INTO competition_operations
           (id,competition_id,operation_type,deduplication_key,status,attempt_count,available_at,created_at)
         SELECT gen_random_uuid(),id,'REBUILD_RANKING','REBUILD_RANKING:LIVE:' || id || ':' || $2,
                'PENDING',0,$1,$1
           FROM competitions WHERE status='ACTIVE'
         ON CONFLICT (deduplication_key) DO NOTHING`,
        [now, rankingBucket],
      );
      await transaction.query(
        `INSERT INTO competition_operations
           (id,competition_id,operation_type,deduplication_key,status,attempt_count,available_at,created_at)
         SELECT gen_random_uuid(),id,'RECONCILE','RECONCILE:PERIODIC:' || id || ':' || $2,
                'PENDING',0,$1,$1
           FROM competitions WHERE status IN ('ENDED','FINALIZING')
         ON CONFLICT (deduplication_key) DO NOTHING`,
        [now, reconciliationBucket],
      );
      await transaction.query(
        `INSERT INTO competition_operations
           (id,competition_id,operation_type,deduplication_key,status,attempt_count,available_at,created_at)
         SELECT gen_random_uuid(),competition.id,'FULFILL_REWARDS',
                'FULFILL_REWARDS:RECOVER:' || competition.id || ':' || $2,'PENDING',0,$1,$1
           FROM competitions competition
          WHERE competition.status='COMPLETED'
            AND EXISTS (
              SELECT 1 FROM competition_prize_awards award
               WHERE award.competition_id=competition.id
                 AND (
                   (award.reward_type IN ('FREE_CHALLENGE','CERTIFICATE','BADGE')
                    AND (award.status='READY' OR
                      (award.status='FULFILLING' AND award.fulfillment_started_at<$3)))
                   OR
                   (award.reward_type='CASH' AND award.status='KYC_REQUIRED'
                    AND EXISTS (
                      SELECT 1 FROM kyc_cases kyc
                       WHERE kyc.user_id=award.user_id AND kyc.trigger_type='COMPETITION'
                         AND kyc.status='APPROVED'
                    ))
                 )
            )
         ON CONFLICT (deduplication_key) DO NOTHING`,
        [now, reconciliationBucket, staleReward],
      );
    });
  }

  async #claimOperation(now: Date): Promise<OperationRow | undefined> {
    const staleLock = new Date(now.getTime() - 60_000);
    return withTransaction(this.database.pool, async (transaction) => {
      const selected = await transaction.query<OperationRow>(
        `SELECT id,competition_id,operation_type,attempt_count
           FROM competition_operations
          WHERE operation_type IN ('REBUILD_RANKING','FINALIZE','FULFILL_REWARDS','RECONCILE')
            AND available_at<=$1
            AND (status IN ('PENDING','RETRYABLE_FAILURE') OR (status='RUNNING' AND locked_at<$2))
          ORDER BY available_at,created_at,id
          FOR UPDATE SKIP LOCKED LIMIT 1`,
        [now, staleLock],
      );
      const operation = selected.rows[0];
      if (operation === undefined) return undefined;
      const claimed = await transaction.query<OperationRow>(
        `UPDATE competition_operations
            SET status='RUNNING',locked_by=$2,locked_at=$3,attempt_count=attempt_count+1,
                last_error_code=NULL
          WHERE id=$1
          RETURNING id,competition_id,operation_type,attempt_count`,
        [operation.id, this.instanceId, now],
      );
      return claimed.rows[0];
    });
  }

  async #process(operation: OperationRow, now: Date): Promise<void> {
    if (operation.operation_type === "REBUILD_RANKING") {
      await withTransaction(this.database.pool, async (transaction) => {
        await this.#rebuildRanking(transaction, operation.competition_id, false, now);
      });
    } else if (operation.operation_type === "FINALIZE") {
      await this.#finalize(operation.competition_id, operation.id, now);
    } else if (operation.operation_type === "FULFILL_REWARDS") {
      await this.#fulfillRewards(operation.competition_id, now);
    } else {
      await this.#reconcile(operation.competition_id, now, false);
    }
  }

  async #completeOperation(operationId: string, now: Date): Promise<void> {
    await this.database.query(
      `UPDATE competition_operations
          SET status='SUCCEEDED',completed_at=$2,locked_by=NULL,locked_at=NULL,last_error_code=NULL
        WHERE id=$1 AND locked_by=$3`,
      [operationId, now, this.instanceId],
    );
  }

  async #failOperation(operation: OperationRow, error: unknown, now: Date): Promise<void> {
    const terminal = operation.attempt_count >= 20;
    const code = errorCode(error);
    await withTransaction(this.database.pool, async (transaction) => {
      const updated = await transaction.query(
        `UPDATE competition_operations
            SET status=$2,last_error_code=$3,available_at=$4,locked_by=NULL,locked_at=NULL,
                completed_at=CASE WHEN $2='FINAL_FAILURE' THEN $5::timestamptz ELSE NULL END
          WHERE id=$1 AND locked_by=$6`,
        [
          operation.id,
          terminal ? "FINAL_FAILURE" : "RETRYABLE_FAILURE",
          code,
          new Date(
            now.getTime() + Math.min(60_000, 1_000 * 2 ** Math.min(operation.attempt_count, 6)),
          ),
          now,
          this.instanceId,
        ],
      );
      if (updated.rowCount === 1 && terminal) {
        await transaction.query(
          `INSERT INTO competition_reconciliation_issues
             (id,competition_id,entry_id,deduplication_key,issue_code,severity,evidence,status,detected_at)
           VALUES ($1,$2,NULL,$3,'WORKER_OPERATION_FINAL_FAILURE','CRITICAL',$4::jsonb,'OPEN',$5)
           ON CONFLICT (deduplication_key) DO UPDATE
             SET evidence=EXCLUDED.evidence,detected_at=EXCLUDED.detected_at,status='OPEN',
                 resolved_at=NULL,resolved_by_admin_id=NULL,resolution=NULL`,
          [
            randomUUID(),
            operation.competition_id,
            `worker-final-failure:${operation.id}`,
            JSON.stringify({
              operationId: operation.id,
              operationType: operation.operation_type,
              errorCode: code,
            }),
            now,
          ],
        );
      }
    });
  }

  async #rebuildRanking(
    transaction: DatabaseTransaction,
    competitionId: string,
    final: boolean,
    now: Date,
  ): Promise<number> {
    const competitionResult = await transaction.query<CompetitionRow>(
      `SELECT competition.id,competition.status,competition.current_rule_version,
              competition.rank_version,rules.rule_snapshot
         FROM competitions competition
         JOIN competition_rule_versions rules
           ON rules.competition_id=competition.id AND rules.version=competition.current_rule_version
        WHERE competition.id=$1
        FOR UPDATE OF competition,rules`,
      [competitionId],
    );
    const competition = competitionResult.rows[0];
    if (competition === undefined) throw new Error("COMPETITION_NOT_FOUND");
    if (competition.status === "COMPLETED" && !final)
      return Number(asBigInt(competition.rank_version));
    if (final && !["ENDED", "FINALIZING"].includes(competition.status)) {
      throw new Error("COMPETITION_FINAL_RANK_STATE_INVALID");
    }
    if (!final && !["ACTIVE", "ENDED", "FINALIZING"].includes(competition.status)) {
      throw new Error("COMPETITION_LIVE_RANK_STATE_INVALID");
    }
    const rules = assertCompetitionRuleSnapshot(
      competition.rule_snapshot as CompetitionRuleSnapshot,
    );
    const entryResult = await transaction.query<RankEntryRow>(
      `SELECT entry.id,entry.public_entry_id,entry.participant_type,entry.status,
              account.starting_balance,account.balance,account.equity_snapshot,
              entry.final_balance,entry.final_equity,entry.maximum_drawdown_percent,
              entry.score_reached_at,entry.registered_at,projection.score AS previous_score
         FROM competition_entries entry
         JOIN trading_accounts account ON account.id=entry.trading_account_id
         LEFT JOIN competition_rank_projections projection ON projection.entry_id=entry.id
        WHERE entry.competition_id=$1 AND entry.participant_type='REAL'
        ORDER BY entry.registration_sequence,entry.id
        FOR UPDATE OF entry`,
      [competitionId],
    );
    const baseInputs: CompetitionRankInput[] = entryResult.rows.map((entry) => {
      if (final && (entry.final_balance === null || entry.final_equity === null)) {
        throw new Error("COMPETITION_ENTRY_NOT_SETTLED");
      }
      return {
        entryId: entry.id,
        publicEntryId: entry.public_entry_id,
        participantType: entry.participant_type,
        status: entry.status,
        startingBalance: entry.starting_balance,
        balance: final ? (entry.final_balance ?? entry.balance) : entry.balance,
        equity: final ? (entry.final_equity ?? entry.equity_snapshot) : entry.equity_snapshot,
        maximumDrawdownPercent: entry.maximum_drawdown_percent,
        scoreReachedAt: entry.score_reached_at,
        registeredAt: entry.registered_at,
      };
    });
    const initial = rankCompetitionEntries(baseInputs, rules.ranking, {
      final,
      includeNonReal: false,
    });
    const initialByEntry = new Map(initial.map((ranked) => [ranked.entryId, ranked.score]));
    const adjustedInputs = baseInputs.map((input, index) => {
      const source = entryResult.rows[index];
      if (source === undefined) throw new Error("COMPETITION_RANK_INPUT_MISMATCH");
      const score = initialByEntry.get(input.entryId);
      if (score === undefined) throw new Error("COMPETITION_RANK_SCORE_MISSING");
      const unchanged =
        source.previous_score !== null &&
        canonicalDecimal(source.previous_score) === canonicalDecimal(score);
      return { ...input, scoreReachedAt: unchanged ? input.scoreReachedAt : now };
    });
    const rankedEntries = rankCompetitionEntries(adjustedInputs, rules.ranking, {
      final,
      includeNonReal: false,
    });
    const nextVersion = asBigInt(competition.rank_version) + 1n;
    await transaction.query(`DELETE FROM competition_rank_projections WHERE competition_id=$1`, [
      competitionId,
    ]);
    const sourceById = new Map(entryResult.rows.map((entry) => [entry.id, entry]));
    const adjustedById = new Map(adjustedInputs.map((input) => [input.entryId, input]));
    const projectionPayload = rankedEntries.map((ranked) => {
      const source = sourceById.get(ranked.entryId);
      const adjusted = adjustedById.get(ranked.entryId);
      if (source === undefined || adjusted === undefined)
        throw new Error("COMPETITION_RANK_SOURCE_MISSING");
      return {
        entry_id: ranked.entryId,
        participant_type: source.participant_type,
        rank: ranked.rank,
        prize_rank: ranked.prizeRank,
        score: ranked.score,
        profit_percent: ranked.profitPercent,
        net_pnl: ranked.netPnl,
        maximum_drawdown_percent: source.maximum_drawdown_percent,
        prize_eligible: ranked.prizeEligible,
        score_reached_at: adjusted.scoreReachedAt,
      };
    });
    if (projectionPayload.length > 0) {
      await transaction.query(
        `INSERT INTO competition_rank_projections
           (competition_id,entry_id,participant_type,rank,prize_rank,score,profit_percent,
            net_pnl,maximum_drawdown_percent,prize_eligible,is_final,rank_version,calculated_at)
         SELECT $1,record.entry_id,record.participant_type,record.rank,record.prize_rank,
                record.score,record.profit_percent,record.net_pnl,
                record.maximum_drawdown_percent,record.prize_eligible,$3,$4,$5
           FROM jsonb_to_recordset($2::jsonb) AS record
             (entry_id uuid,participant_type text,rank integer,prize_rank integer,
              score numeric,profit_percent numeric,net_pnl numeric,
              maximum_drawdown_percent numeric,prize_eligible boolean,score_reached_at timestamptz)`,
        [competitionId, JSON.stringify(projectionPayload), final, nextVersion.toString(), now],
      );
      await transaction.query(
        `UPDATE competition_entries entry
            SET score_reached_at=record.score_reached_at,updated_at=$2,version=entry.version+1
           FROM jsonb_to_recordset($1::jsonb) AS record
             (entry_id uuid,score_reached_at timestamptz)
          WHERE entry.id=record.entry_id`,
        [JSON.stringify(projectionPayload), now],
      );
    }
    await transaction.query(
      `UPDATE competitions SET rank_version=$2,updated_at=$3,version=version+1 WHERE id=$1`,
      [competitionId, nextVersion.toString(), now],
    );
    await appendOutbox(
      transaction,
      final ? "CompetitionFinalRankingPrepared" : "CompetitionLeaderboardUpdated",
      competitionId,
      {
        competitionId,
        rankVersion: nextVersion.toString(),
        final,
        calculatedAt: now.toISOString(),
      },
      now,
    );
    return Number(nextVersion);
  }

  async #reconcile(competitionId: string, now: Date, expectFinalRank: boolean): Promise<number> {
    return withTransaction(this.database.pool, async (transaction) => {
      const competitionResult = await transaction.query<{ status: string } & QueryResultRow>(
        `SELECT status FROM competitions WHERE id=$1 FOR UPDATE`,
        [competitionId],
      );
      const competition = competitionResult.rows[0];
      if (competition === undefined) throw new Error("COMPETITION_NOT_FOUND");
      const issues: ReconciliationIssue[] = [];
      const countResult = await transaction.query<
        { stored_count: number; actual_count: number } & QueryResultRow
      >(
        `SELECT competition.real_participant_count::integer AS stored_count,
                count(entry.id) FILTER (WHERE entry.participant_type='REAL')::integer AS actual_count
           FROM competitions competition
           LEFT JOIN competition_entries entry ON entry.competition_id=competition.id
          WHERE competition.id=$1 GROUP BY competition.real_participant_count`,
        [competitionId],
      );
      const counts = countResult.rows[0];
      if (counts !== undefined && counts.stored_count !== counts.actual_count) {
        issues.push({
          key: `reconcile:${competitionId}:PARTICIPANT_COUNT_MISMATCH`,
          code: "PARTICIPANT_COUNT_MISMATCH",
          severity: "CRITICAL",
          entryId: null,
          evidence: { storedCount: counts.stored_count, actualCount: counts.actual_count },
        });
      }
      const bindingResult = await transaction.query<
        {
          entry_id: string;
          entry_user_id: string;
          account_user_id: string;
          purpose: string;
        } & QueryResultRow
      >(
        `SELECT entry.id AS entry_id,entry.user_id AS entry_user_id,account.user_id AS account_user_id,
                account.purpose
           FROM competition_entries entry
           JOIN trading_accounts account ON account.id=entry.trading_account_id
          WHERE entry.competition_id=$1
            AND (account.purpose<>'COMPETITION' OR account.user_id<>entry.user_id)`,
        [competitionId],
      );
      for (const row of bindingResult.rows) {
        issues.push({
          key: `reconcile:${competitionId}:ACCOUNT_BINDING:${row.entry_id}`,
          code: "ACCOUNT_BINDING_INVALID",
          severity: "CRITICAL",
          entryId: row.entry_id,
          evidence: {
            entryUserId: row.entry_user_id,
            accountUserId: row.account_user_id,
            purpose: row.purpose,
          },
        });
      }
      if (["ENDED", "FINALIZING", "COMPLETED"].includes(competition.status)) {
        const settlementResult = await transaction.query<
          {
            entry_id: string;
            account_status: string;
            final_balance: string | null;
            final_equity: string | null;
            open_positions: number;
            open_orders: number;
          } & QueryResultRow
        >(
          `SELECT entry.id AS entry_id,account.status AS account_status,entry.final_balance,
                  entry.final_equity,
                  (SELECT count(*)::integer FROM positions position
                    WHERE position.trading_account_id=account.id AND position.status='OPEN') AS open_positions,
                  (SELECT count(*)::integer FROM orders active_order
                    WHERE active_order.trading_account_id=account.id
                      AND active_order.status IN ('PENDING','ACCEPTED','TRIGGERED')) AS open_orders
             FROM competition_entries entry
             JOIN trading_accounts account ON account.id=entry.trading_account_id
            WHERE entry.competition_id=$1
              AND (account.status<>'CLOSED' OR entry.final_balance IS NULL OR entry.final_equity IS NULL
                   OR EXISTS (SELECT 1 FROM positions position
                               WHERE position.trading_account_id=account.id AND position.status='OPEN')
                   OR EXISTS (SELECT 1 FROM orders active_order
                               WHERE active_order.trading_account_id=account.id
                                 AND active_order.status IN ('PENDING','ACCEPTED','TRIGGERED')))`,
          [competitionId],
        );
        for (const row of settlementResult.rows) {
          issues.push({
            key: `reconcile:${competitionId}:ENTRY_NOT_SETTLED:${row.entry_id}`,
            code: "ENTRY_NOT_SETTLED",
            severity: "CRITICAL",
            entryId: row.entry_id,
            evidence: {
              accountStatus: row.account_status,
              finalBalancePresent: row.final_balance !== null,
              finalEquityPresent: row.final_equity !== null,
              openPositions: row.open_positions,
              openOrders: row.open_orders,
            },
          });
        }
      }
      const nonRealAuthority = await transaction.query<
        { projections: number; awards: number } & QueryResultRow
      >(
        `SELECT
           (SELECT count(*)::integer FROM competition_rank_projections
             WHERE competition_id=$1 AND participant_type<>'REAL') AS projections,
           (SELECT count(*)::integer FROM competition_prize_awards
             WHERE competition_id=$1 AND participant_type<>'REAL') AS awards`,
        [competitionId],
      );
      const nonReal = nonRealAuthority.rows[0];
      if (nonReal !== undefined && (nonReal.projections > 0 || nonReal.awards > 0)) {
        issues.push({
          key: `reconcile:${competitionId}:NON_REAL_AUTHORITY_LEAK`,
          code: "NON_REAL_AUTHORITY_LEAK",
          severity: "CRITICAL",
          entryId: null,
          evidence: { projections: nonReal.projections, awards: nonReal.awards },
        });
      }
      if (expectFinalRank || competition.status === "COMPLETED") {
        const rankResult = await transaction.query<
          { real_entries: number; final_projections: number; invalid_rows: number } & QueryResultRow
        >(
          `SELECT
             (SELECT count(*)::integer FROM competition_entries
               WHERE competition_id=$1 AND participant_type='REAL') AS real_entries,
             (SELECT count(*)::integer FROM competition_rank_projections
               WHERE competition_id=$1 AND participant_type='REAL' AND is_final=true) AS final_projections,
             (SELECT count(*)::integer FROM competition_rank_projections projection
               JOIN competition_entries entry ON entry.id=projection.entry_id
              WHERE projection.competition_id=$1 AND
                (projection.is_final=false OR projection.rank IS NULL
                 OR (entry.status IN ('DISQUALIFIED','WITHDRAWN') AND projection.prize_eligible=true)
                 OR (entry.status NOT IN ('DISQUALIFIED','WITHDRAWN')
                     AND (projection.prize_eligible=false OR projection.prize_rank IS NULL)))) AS invalid_rows`,
          [competitionId],
        );
        const ranks = rankResult.rows[0];
        if (
          ranks === undefined ||
          ranks.real_entries !== ranks.final_projections ||
          ranks.invalid_rows !== 0
        ) {
          issues.push({
            key: `reconcile:${competitionId}:FINAL_RANK_MISMATCH`,
            code: "FINAL_RANK_MISMATCH",
            severity: "CRITICAL",
            entryId: null,
            evidence: {
              realEntries: ranks?.real_entries ?? null,
              finalProjections: ranks?.final_projections ?? null,
              invalidRows: ranks?.invalid_rows ?? null,
            },
          });
        }
      }
      if (competition.status === "COMPLETED") {
        const awardResult = await transaction.query<
          { missing_awards: number; invalid_awards: number } & QueryResultRow
        >(
          `SELECT
             (SELECT count(*)::integer
                FROM competition_rank_projections rank
                JOIN competition_reward_definitions reward
                  ON reward.competition_id=rank.competition_id
                 AND rank.prize_rank BETWEEN reward.placement_from AND reward.placement_to
               WHERE rank.competition_id=$1 AND rank.participant_type='REAL'
                 AND rank.is_final=true AND rank.prize_eligible=true
                 AND NOT EXISTS (
                   SELECT 1 FROM competition_prize_awards award
                    WHERE award.competition_id=rank.competition_id
                      AND award.entry_id=rank.entry_id
                      AND award.reward_definition_id=reward.id
                 )) AS missing_awards,
             (SELECT count(*)::integer
                FROM competition_prize_awards award
                JOIN competition_entries entry ON entry.id=award.entry_id
                JOIN competition_reward_definitions reward ON reward.id=award.reward_definition_id
                LEFT JOIN competition_rank_projections rank ON rank.entry_id=award.entry_id
               WHERE award.competition_id=$1
                 AND (entry.competition_id<>award.competition_id
                   OR entry.user_id<>award.user_id OR entry.participant_type<>'REAL'
                   OR entry.status IN ('DISQUALIFIED','WITHDRAWN')
                   OR reward.competition_id<>award.competition_id
                   OR award.placement NOT BETWEEN reward.placement_from AND reward.placement_to
                   OR award.reward_type<>reward.reward_type
                   OR rank.entry_id IS NULL OR rank.competition_id<>award.competition_id
                   OR rank.is_final=false OR rank.prize_eligible=false
                   OR rank.prize_rank IS DISTINCT FROM award.placement)) AS invalid_awards`,
          [competitionId],
        );
        const awards = awardResult.rows[0];
        if (awards !== undefined && (awards.missing_awards > 0 || awards.invalid_awards > 0)) {
          issues.push({
            key: `reconcile:${competitionId}:PRIZE_AWARD_MISMATCH`,
            code: "PRIZE_AWARD_MISMATCH",
            severity: "CRITICAL",
            entryId: null,
            evidence: {
              missingAwards: awards.missing_awards,
              invalidAwards: awards.invalid_awards,
            },
          });
        }
        const fulfillmentResult = await transaction.query<
          { missing_fulfillment: number } & QueryResultRow
        >(
          `SELECT count(*)::integer AS missing_fulfillment
             FROM competition_prize_awards award
            WHERE award.competition_id=$1 AND award.status='FULFILLED'
              AND (
                (award.reward_type='CASH' AND NOT EXISTS (
                  SELECT 1 FROM payout_requests payout
                   WHERE payout.competition_prize_award_id=award.id
                     AND payout.payout_type='COMPETITION_PRIZE' AND payout.status='PAID'))
                OR (award.reward_type='FREE_CHALLENGE' AND NOT EXISTS (
                  SELECT 1 FROM challenge_orders challenge_order
                   WHERE challenge_order.competition_prize_award_id=award.id
                     AND challenge_order.source='COMPETITION' AND challenge_order.status='COMPLETED'))
                OR (award.reward_type='CERTIFICATE' AND NOT EXISTS (
                  SELECT 1 FROM competition_certificates certificate
                   WHERE certificate.award_id=award.id))
                OR (award.reward_type='BADGE' AND NOT EXISTS (
                  SELECT 1 FROM competition_badges badge WHERE badge.award_id=award.id))
              )`,
          [competitionId],
        );
        const missingFulfillment = fulfillmentResult.rows[0]?.missing_fulfillment ?? 0;
        if (missingFulfillment > 0) {
          issues.push({
            key: `reconcile:${competitionId}:PRIZE_FULFILLMENT_MISMATCH`,
            code: "PRIZE_FULFILLMENT_MISMATCH",
            severity: "CRITICAL",
            entryId: null,
            evidence: { missingFulfillment },
          });
        }
      }
      const breachResult = await transaction.query<{ count: number } & QueryResultRow>(
        `SELECT count(*)::integer AS count FROM risk_breaches breach
          JOIN competition_entries entry ON entry.trading_account_id=breach.trading_account_id
         WHERE entry.competition_id=$1 AND breach.status='PROCESSING'`,
        [competitionId],
      );
      const processingBreaches = breachResult.rows[0]?.count ?? 0;
      if (processingBreaches > 0) {
        issues.push({
          key: `reconcile:${competitionId}:RISK_BREACH_PROCESSING`,
          code: "RISK_BREACH_PROCESSING",
          severity: "CRITICAL",
          entryId: null,
          evidence: { processingBreaches },
        });
      }
      for (const issue of issues) {
        await transaction.query(
          `INSERT INTO competition_reconciliation_issues
             (id,competition_id,entry_id,deduplication_key,issue_code,severity,evidence,status,detected_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,'OPEN',$8)
           ON CONFLICT (deduplication_key) DO UPDATE
             SET entry_id=EXCLUDED.entry_id,issue_code=EXCLUDED.issue_code,severity=EXCLUDED.severity,
                 evidence=EXCLUDED.evidence,status='OPEN',detected_at=EXCLUDED.detected_at,
                 resolved_at=NULL,resolved_by_admin_id=NULL,resolution=NULL`,
          [
            randomUUID(),
            competitionId,
            issue.entryId,
            issue.key,
            issue.code,
            issue.severity,
            JSON.stringify(issue.evidence),
            now,
          ],
        );
      }
      await transaction.query(
        `UPDATE competition_reconciliation_issues
            SET status='RESOLVED',resolved_at=$2,resolution='Automatically cleared by authoritative reconciliation'
          WHERE competition_id=$1 AND status='OPEN' AND deduplication_key LIKE $3
            AND NOT (deduplication_key=ANY($4::text[]))`,
        [competitionId, now, `reconcile:${competitionId}:%`, issues.map((issue) => issue.key)],
      );
      await appendOutbox(
        transaction,
        "CompetitionReconciled",
        competitionId,
        {
          competitionId,
          issueCount: issues.length,
          criticalIssueCount: issues.filter((issue) => issue.severity === "CRITICAL").length,
          reconciledAt: now.toISOString(),
        },
        now,
      );
      return issues.filter((issue) => issue.severity === "CRITICAL").length;
    });
  }

  async #finalize(competitionId: string, operationId: string, now: Date): Promise<void> {
    const state = await this.database.query<{ status: string } & QueryResultRow>(
      `SELECT status FROM competitions WHERE id=$1`,
      [competitionId],
    );
    if (state.rows[0]?.status === "COMPLETED") return;
    await withTransaction(this.database.pool, async (transaction) => {
      const locked = await transaction.query<{ status: string } & QueryResultRow>(
        `SELECT status FROM competitions WHERE id=$1 FOR UPDATE`,
        [competitionId],
      );
      const status = locked.rows[0]?.status;
      if (status === undefined) throw new Error("COMPETITION_NOT_FOUND");
      if (!["ENDED", "FINALIZING"].includes(status)) {
        throw new Error("COMPETITION_FINALIZATION_STATE_INVALID");
      }
      if (status === "ENDED") {
        await transaction.query(
          `UPDATE competitions SET status='FINALIZING',updated_at=$2,version=version+1 WHERE id=$1`,
          [competitionId, now],
        );
      }
      await this.#rebuildRanking(transaction, competitionId, true, now);
    });
    const criticalIssues = await this.#reconcile(competitionId, now, true);
    if (criticalIssues > 0) throw new Error("COMPETITION_RECONCILIATION_BLOCKED");
    await withTransaction(this.database.pool, async (transaction) => {
      const locked = await transaction.query<{ status: string } & QueryResultRow>(
        `SELECT status FROM competitions WHERE id=$1 FOR UPDATE`,
        [competitionId],
      );
      const status = locked.rows[0]?.status;
      if (status === "COMPLETED") return;
      if (status !== "FINALIZING") throw new Error("COMPETITION_FINALIZATION_STATE_INVALID");
      const blockers = await transaction.query<{ count: number } & QueryResultRow>(
        `SELECT count(*)::integer AS count FROM competition_reconciliation_issues
          WHERE competition_id=$1 AND status='OPEN' AND severity='CRITICAL'`,
        [competitionId],
      );
      if ((blockers.rows[0]?.count ?? 0) !== 0) {
        throw new Error("COMPETITION_RECONCILIATION_BLOCKED");
      }
      await this.#rebuildRanking(transaction, competitionId, true, now);
      const authority = await transaction.query<
        { real_entries: number; final_ranks: number; invalid_ranks: number } & QueryResultRow
      >(
        `SELECT
           (SELECT count(*)::integer FROM competition_entries
             WHERE competition_id=$1 AND participant_type='REAL') AS real_entries,
           (SELECT count(*)::integer FROM competition_rank_projections
             WHERE competition_id=$1 AND participant_type='REAL' AND is_final=true) AS final_ranks,
           (SELECT count(*)::integer FROM competition_rank_projections
             WHERE competition_id=$1 AND (participant_type<>'REAL' OR is_final=false)) AS invalid_ranks`,
        [competitionId],
      );
      const rankAuthority = authority.rows[0];
      if (
        rankAuthority === undefined ||
        rankAuthority.real_entries !== rankAuthority.final_ranks ||
        rankAuthority.invalid_ranks !== 0
      ) {
        throw new Error("COMPETITION_FINAL_RANK_AUTHORITY_INVALID");
      }
      await transaction.query(
        `UPDATE competitions
            SET status='COMPLETED',final_rank_validated=true,finalized_at=$2,completed_at=$2,
                updated_at=$2,version=version+1
          WHERE id=$1`,
        [competitionId, now],
      );
      const insertedAwards = await transaction.query<
        {
          id: string;
          entry_id: string;
          user_id: string;
          placement: number;
          reward_type: string;
          status: string;
        } & QueryResultRow
      >(
        `INSERT INTO competition_prize_awards
           (id,competition_id,entry_id,reward_definition_id,user_id,participant_type,placement,
            reward_type,configured_value,source_config_version,status,created_at,version)
         SELECT gen_random_uuid(),rank.competition_id,rank.entry_id,reward.id,entry.user_id,'REAL',
                rank.prize_rank,reward.reward_type,reward.reward_config,reward.config_version,
                CASE
                  WHEN reward.reward_type='CASH' AND NOT EXISTS (
                    SELECT 1 FROM kyc_cases kyc
                     WHERE kyc.user_id=entry.user_id AND kyc.trigger_type='COMPETITION'
                       AND kyc.status='APPROVED'
                  ) THEN 'KYC_REQUIRED'
                  ELSE 'READY'
                END,
                $2,0
           FROM competition_rank_projections rank
           JOIN competition_entries entry ON entry.id=rank.entry_id
           JOIN competition_reward_definitions reward
             ON reward.competition_id=rank.competition_id
            AND rank.prize_rank BETWEEN reward.placement_from AND reward.placement_to
          WHERE rank.competition_id=$1 AND rank.is_final=true AND rank.prize_eligible=true
         ON CONFLICT (competition_id,entry_id,reward_definition_id) DO NOTHING
         RETURNING id,entry_id,user_id,placement,reward_type,status`,
        [competitionId, now],
      );
      await transaction.query(
        `INSERT INTO kyc_cases (id,user_id,trigger_type,source_challenge_id,status,created_at,version)
         SELECT gen_random_uuid(),award.user_id,'COMPETITION',NULL,'REQUIRED',$2,0
           FROM competition_prize_awards award
          WHERE award.competition_id=$1 AND award.reward_type='CASH' AND award.status='KYC_REQUIRED'
            AND NOT EXISTS (
              SELECT 1 FROM kyc_cases existing
               WHERE existing.user_id=award.user_id AND existing.trigger_type='COMPETITION'
                 AND existing.status IN ('REQUIRED','SUBMITTED','UNDER_REVIEW','RESUBMISSION_REQUIRED','APPROVED')
            )
          GROUP BY award.user_id`,
        [competitionId, now],
      );
      for (const award of insertedAwards.rows) {
        await appendOutbox(
          transaction,
          "CompetitionPrizeAwarded",
          competitionId,
          {
            competitionId,
            awardId: award.id,
            entryId: award.entry_id,
            userId: award.user_id,
            placement: award.placement,
            rewardType: award.reward_type,
            status: award.status,
          },
          now,
        );
      }
      await transaction.query(
        `INSERT INTO competition_operations
           (id,competition_id,operation_type,deduplication_key,status,attempt_count,available_at,created_at)
         VALUES ($1,$2,'FULFILL_REWARDS',$3,'PENDING',0,$4,$4)
         ON CONFLICT (deduplication_key) DO NOTHING`,
        [randomUUID(), competitionId, `FULFILL_REWARDS:FINALIZE:${competitionId}`, now],
      );
      await transaction.query(
        `INSERT INTO competition_audit_events
           (id,competition_id,event_type,actor_type,reason,after_snapshot,created_at)
         VALUES ($1,$2,'COMPETITION_FINALIZED','SYSTEM','Privileged finalization operation completed',
                 $3::jsonb,$4)`,
        [
          randomUUID(),
          competitionId,
          JSON.stringify({ operationId, awardCount: insertedAwards.rows.length }),
          now,
        ],
      );
      await appendOutbox(
        transaction,
        "CompetitionFinalized",
        competitionId,
        { competitionId, operationId, finalizedAt: now.toISOString() },
        now,
      );
    });
  }

  async #claimReward(competitionId: string, now: Date): Promise<ClaimedRewardRow | undefined> {
    return withTransaction(this.database.pool, async (transaction) => {
      const staleReward = new Date(now.getTime() - 5 * 60_000);
      const selected = await transaction.query<RewardRow>(
        `SELECT id,competition_id,entry_id,user_id,placement,reward_type,configured_value
           FROM competition_prize_awards
          WHERE competition_id=$1 AND reward_type IN ('FREE_CHALLENGE','CERTIFICATE','BADGE')
            AND (status IN ('READY','FAILED') OR
              (status='FULFILLING' AND fulfillment_started_at<$2))
          ORDER BY created_at,id FOR UPDATE SKIP LOCKED LIMIT 1`,
        [competitionId, staleReward],
      );
      const reward = selected.rows[0];
      if (reward === undefined) return undefined;
      const claimId = randomUUID();
      await transaction.query(
        `UPDATE competition_prize_awards
            SET status='FULFILLING',failure_code=NULL,fulfillment_claim_id=$2,
                fulfillment_started_at=$3,version=version+1
          WHERE id=$1`,
        [reward.id, claimId, now],
      );
      await transaction.query(
        `INSERT INTO competition_audit_events
           (id,competition_id,entry_id,event_type,actor_type,after_snapshot,created_at)
         VALUES ($1,$2,$3,'PRIZE_FULFILLMENT_STARTED','SYSTEM',$4::jsonb,$5)`,
        [
          randomUUID(),
          competitionId,
          reward.entry_id,
          JSON.stringify({ awardId: reward.id, claimId }),
          now,
        ],
      );
      return { ...reward, claimId };
    });
  }

  async #fulfillRewards(competitionId: string, now: Date): Promise<void> {
    await this.database.query(
      `UPDATE competition_prize_awards award
          SET status='READY',failure_code=NULL,version=version+1
        WHERE award.competition_id=$1 AND award.reward_type='CASH' AND award.status='KYC_REQUIRED'
          AND EXISTS (
            SELECT 1 FROM kyc_cases kyc WHERE kyc.user_id=award.user_id
              AND kyc.trigger_type='COMPETITION' AND kyc.status='APPROVED'
          )`,
      [competitionId],
    );
    let processed = 0;
    while (processed < 100) {
      const reward = await this.#claimReward(competitionId, now);
      if (reward === undefined) break;
      try {
        if (reward.reward_type === "FREE_CHALLENGE") {
          const result = await this.rewards.fulfillFreeChallenge(reward.id);
          await this.#markRewardFulfilled(reward, { challengeId: result.challengeId }, now);
        } else if (reward.reward_type === "CERTIFICATE") {
          await this.#fulfillCertificate(reward, now);
        } else {
          await this.#fulfillBadge(reward, now);
        }
      } catch (error: unknown) {
        await this.database.query(
          `UPDATE competition_prize_awards
              SET status='FAILED',failure_code=$2,version=version+1
            WHERE id=$1 AND status='FULFILLING' AND fulfillment_claim_id=$3`,
          [reward.id, errorCode(error), reward.claimId],
        );
        throw error;
      }
      processed += 1;
    }
    const remaining = await this.database.query<{ id: string } & QueryResultRow>(
      `SELECT id FROM competition_prize_awards
        WHERE competition_id=$1 AND reward_type IN ('FREE_CHALLENGE','CERTIFICATE','BADGE')
          AND status IN ('READY','FAILED') ORDER BY created_at,id LIMIT 1`,
      [competitionId],
    );
    const next = remaining.rows[0];
    if (next !== undefined) {
      await this.database.query(
        `INSERT INTO competition_operations
           (id,competition_id,operation_type,deduplication_key,status,attempt_count,available_at,created_at)
         VALUES ($1,$2,'FULFILL_REWARDS',$3,'PENDING',0,$4,$4)
         ON CONFLICT (deduplication_key) DO NOTHING`,
        [randomUUID(), competitionId, `FULFILL_REWARDS:CONTINUE:${competitionId}:${next.id}`, now],
      );
    }
  }

  async #fulfillCertificate(reward: ClaimedRewardRow, now: Date): Promise<void> {
    const config = objectConfig(reward.configured_value);
    if (typeof config["title"] !== "string" || config["title"].trim().length < 3) {
      throw new Error("COMPETITION_CERTIFICATE_CONFIGURATION_INVALID");
    }
    const publicCertificateId = `PZ-CERT-${reward.id.replaceAll("-", "").slice(0, 20).toUpperCase()}`;
    const verificationHash = createHash("sha256")
      .update(
        JSON.stringify({
          awardId: reward.id,
          competitionId: reward.competition_id,
          entryId: reward.entry_id,
          placement: reward.placement,
          title: config["title"],
        }),
      )
      .digest("hex");
    await withTransaction(this.database.pool, async (transaction) => {
      await transaction.query(
        `INSERT INTO competition_certificates
           (id,award_id,public_certificate_id,verification_hash,issued_at)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (award_id) DO NOTHING`,
        [randomUUID(), reward.id, publicCertificateId, verificationHash, now],
      );
      await this.#completeRewardInTransaction(
        transaction,
        reward,
        { publicCertificateId, verificationHash },
        now,
      );
    });
  }

  async #fulfillBadge(reward: ClaimedRewardRow, now: Date): Promise<void> {
    const config = objectConfig(reward.configured_value);
    const badgeKey = config["key"];
    if (typeof badgeKey !== "string" || !/^[a-z0-9-]{3,80}$/.test(badgeKey)) {
      throw new Error("COMPETITION_BADGE_CONFIGURATION_INVALID");
    }
    await withTransaction(this.database.pool, async (transaction) => {
      await transaction.query(
        `INSERT INTO competition_badges (id,award_id,user_id,badge_key,awarded_at)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (award_id) DO NOTHING`,
        [randomUUID(), reward.id, reward.user_id, badgeKey, now],
      );
      await this.#completeRewardInTransaction(transaction, reward, { badgeKey }, now);
    });
  }

  async #markRewardFulfilled(
    reward: ClaimedRewardRow,
    result: Readonly<Record<string, unknown>>,
    now: Date,
  ): Promise<void> {
    await withTransaction(this.database.pool, async (transaction) => {
      await this.#completeRewardInTransaction(transaction, reward, result, now);
    });
  }

  async #completeRewardInTransaction(
    transaction: DatabaseTransaction,
    reward: ClaimedRewardRow,
    result: Readonly<Record<string, unknown>>,
    now: Date,
  ): Promise<void> {
    const updated = await transaction.query(
      `UPDATE competition_prize_awards
          SET status='FULFILLED',failure_code=NULL,fulfilled_at=$2,version=version+1
        WHERE id=$1 AND status='FULFILLING' AND fulfillment_claim_id=$3`,
      [reward.id, now, reward.claimId],
    );
    if (updated.rowCount !== 1) throw new Error("COMPETITION_REWARD_CLAIM_LOST");
    await transaction.query(
      `INSERT INTO competition_audit_events
         (id,competition_id,entry_id,event_type,actor_type,after_snapshot,created_at)
       VALUES ($1,$2,$3,'PRIZE_FULFILLED','SYSTEM',$4::jsonb,$5)`,
      [
        randomUUID(),
        reward.competition_id,
        reward.entry_id,
        JSON.stringify({ awardId: reward.id, ...result }),
        now,
      ],
    );
    await appendOutbox(
      transaction,
      "CompetitionPrizeFulfilled",
      reward.competition_id,
      {
        competitionId: reward.competition_id,
        awardId: reward.id,
        entryId: reward.entry_id,
        userId: reward.user_id,
        rewardType: reward.reward_type,
        ...result,
      },
      now,
    );
  }
}
