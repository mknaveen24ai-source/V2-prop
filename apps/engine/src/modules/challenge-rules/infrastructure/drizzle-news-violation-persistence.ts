import { createHash, randomUUID } from "node:crypto";
import { withTransaction, type DatabaseClient } from "@propfirm/database";
import type { ChallengeNewsBreachEvidence } from "../../risk/application/index.js";
import { CHALLENGE_NEWS_RULE_ID } from "../../risk/domain/index.js";
import { claimChallengeTerminalBreachInTransaction } from "../../risk/infrastructure/index.js";
import type {
  ChallengeNewsViolationPersistencePort,
  RecordNewsViolationInput,
  RecordNewsViolationResult,
} from "../application/index.js";
import {
  evaluateNewsRestriction,
  type NewsInstrumentRelevancePort,
  type NormalizedEconomicEventFact,
} from "../domain/index.js";

interface LifecycleRow extends Record<string, unknown> {
  readonly attempt_id: string;
  readonly challenge_status: string;
  readonly phase_status: string;
  readonly attempt_status: string;
  readonly account_status: string;
  readonly account_purpose: string;
  readonly account_version: string | bigint;
  readonly balance: string;
  readonly equity_snapshot: string;
  readonly rule_snapshot_version: number;
  readonly challenge_model_id: string | null;
  readonly active_rule_version: number | null;
  readonly news_strike_limit: number | null;
}

interface EventRow extends Record<string, unknown> {
  readonly id: string;
  readonly provider: string;
  readonly provider_event_id: string;
  readonly title: string;
  readonly currency: string;
  readonly impact: string;
  readonly scheduled_at: Date;
}

interface ExistingViolationRow extends Record<string, unknown> {
  readonly id: string;
  readonly event_key: string;
  readonly violation_number: number;
  readonly disposition: "WARNING" | "BREACH";
}

export class ChallengeNewsViolationError extends Error {
  constructor(
    readonly code: "NEWS_LIFECYCLE_NOT_ELIGIBLE",
    message: string,
  ) {
    super(message);
    this.name = "ChallengeNewsViolationError";
  }
}

function logicalEventKey(input: RecordNewsViolationInput): string {
  return createHash("sha256")
    .update([input.tradingAccountId, input.economicEventId].join(":"))
    .digest("hex");
}

function recorded(row: ExistingViolationRow, replayed: boolean): RecordNewsViolationResult {
  return {
    type: "RECORDED",
    newsRuleEventId: row.id,
    eventKey: row.event_key,
    violationNumber: row.violation_number,
    disposition: row.disposition,
    replayed,
  };
}

function toEvent(row: EventRow): NormalizedEconomicEventFact {
  return {
    id: row.id,
    provider: row.provider,
    providerEventId: row.provider_event_id,
    title: row.title,
    currency: row.currency.toUpperCase(),
    impact: row.impact.toUpperCase(),
    scheduledAt: row.scheduled_at,
  };
}

function toBigInt(value: string | bigint): bigint {
  return typeof value === "bigint" ? value : BigInt(value);
}

export class DrizzleChallengeNewsViolationPersistence implements ChallengeNewsViolationPersistencePort {
  constructor(
    private readonly database: DatabaseClient,
    private readonly relevance?: NewsInstrumentRelevancePort,
  ) {}

  record(input: RecordNewsViolationInput): Promise<RecordNewsViolationResult> {
    const eventKey = logicalEventKey(input);
    return withTransaction(this.database.pool, async (transaction) => {
      const lifecycleResult = await transaction.query<LifecycleRow>(
        `SELECT a.id AS attempt_id, c.status AS challenge_status, p.status AS phase_status,
                a.status AS attempt_status, t.status AS account_status,
                t.purpose AS account_purpose, t.version AS account_version,
                t.balance, t.equity_snapshot, t.rule_snapshot_version,
                c.challenge_model_id, rv.rule_version AS active_rule_version,
                rv.news_strike_limit
           FROM trading_accounts t
           JOIN challenge_phase_attempts a ON a.trading_account_id = t.id
           JOIN challenge_phases p ON p.id = a.challenge_phase_id
           JOIN challenges c ON c.id = p.challenge_id
           LEFT JOIN challenge_model_rule_versions rv
             ON rv.model_id = c.challenge_model_id AND rv.status = 'ACTIVE'
            AND rv.effective_at <= $2
          WHERE t.id = $1
          FOR UPDATE OF t, a, p, c`,
        [input.tradingAccountId, input.occurredAt],
      );
      const lifecycle = lifecycleResult.rows[0];
      if (lifecycle === undefined) {
        throw new ChallengeNewsViolationError(
          "NEWS_LIFECYCLE_NOT_ELIGIBLE",
          "Challenge account was not found",
        );
      }
      const replayResult = await transaction.query<ExistingViolationRow>(
        `SELECT id, event_key, violation_number, disposition
           FROM news_rule_events WHERE event_key = $1`,
        [eventKey],
      );
      const replay = replayResult.rows[0];
      if (replay !== undefined) return recorded(replay, true);

      const strikeLimit = lifecycle.challenge_model_id === null ? 2 : lifecycle.news_strike_limit;
      if (
        strikeLimit === null ||
        !Number.isInteger(strikeLimit) ||
        strikeLimit < 1 ||
        strikeLimit > 10 ||
        (lifecycle.challenge_model_id !== null && lifecycle.active_rule_version === null)
      ) {
        throw new ChallengeNewsViolationError(
          "NEWS_LIFECYCLE_NOT_ELIGIBLE",
          "Active challenge news rule is unavailable",
        );
      }

      if (
        lifecycle.account_purpose !== "CHALLENGE" ||
        lifecycle.account_status !== "ACTIVE" ||
        lifecycle.attempt_status !== "ACTIVE" ||
        lifecycle.phase_status !== "ACTIVE" ||
        lifecycle.challenge_status !== "ACTIVE"
      ) {
        throw new ChallengeNewsViolationError(
          "NEWS_LIFECYCLE_NOT_ELIGIBLE",
          "Challenge lifecycle is not ACTIVE",
        );
      }

      const eventResult = await transaction.query<EventRow>(
        `SELECT id, provider, provider_event_id, title, currency, impact, scheduled_at
           FROM economic_events WHERE id = $1`,
        [input.economicEventId],
      );
      const eventRow = eventResult.rows[0];
      let mappedRelevant = false;
      if (eventRow !== undefined && input.instrument.kind === "MAPPED") {
        const mapped = await transaction.query(
          `SELECT 1 FROM news_symbol_mappings
            WHERE provider=$1 AND currency=$2 AND symbol=$3 AND active=true LIMIT 1`,
          [eventRow.provider, eventRow.currency.toUpperCase(), input.instrument.symbol],
        );
        mappedRelevant = mapped.rowCount === 1;
      }
      const evaluation = evaluateNewsRestriction({
        calendarAvailable: eventRow !== undefined,
        event: eventRow === undefined ? null : toEvent(eventRow),
        occurredAt: input.occurredAt,
        instrument: input.instrument,
        mappedRelevance: {
          isRelevant: (currency, instrument) =>
            mappedRelevant || this.relevance?.isRelevant(currency, instrument) === true,
        },
      });
      if (evaluation.type === "CALENDAR_UNAVAILABLE") return evaluation;
      if (evaluation.type === "NOT_RESTRICTED") return evaluation;

      const countResult = await transaction.query<
        { violation_count: string } & Record<string, unknown>
      >(
        `SELECT COUNT(*)::text AS violation_count
           FROM news_rule_events WHERE trading_account_id = $1`,
        [input.tradingAccountId],
      );
      const count = BigInt(countResult.rows[0]?.violation_count ?? "0");
      if (count >= BigInt(strikeLimit)) {
        throw new ChallengeNewsViolationError(
          "NEWS_LIFECYCLE_NOT_ELIGIBLE",
          "Challenge news strike limit has already been reached",
        );
      }
      if (count > 0n) {
        const terminal = await transaction.query(
          `SELECT 1 FROM risk_breaches WHERE trading_account_id = $1 LIMIT 1`,
          [input.tradingAccountId],
        );
        if (terminal.rowCount !== 0) {
          throw new ChallengeNewsViolationError(
            "NEWS_LIFECYCLE_NOT_ELIGIBLE",
            "Challenge already has a terminal breach",
          );
        }
      }
      const violationNumber = Number(count) + 1;
      const disposition = violationNumber < strikeLimit ? "WARNING" : "BREACH";
      const newsRuleEventId = randomUUID();
      const evidence = {
        economicEventId: evaluation.event.id,
        provider: evaluation.event.provider,
        providerEventId: evaluation.event.providerEventId,
        title: evaluation.event.title,
        currency: evaluation.event.currency,
        impact: "HIGH" as const,
        scheduledAt: evaluation.event.scheduledAt.toISOString(),
        windowStart: evaluation.windowStart.toISOString(),
        windowEnd: evaluation.windowEnd.toISOString(),
        actionType: input.actionType,
        symbol: input.instrument.symbol,
        ...(input.relatedOrderId === undefined ? {} : { relatedOrderId: input.relatedOrderId }),
        ...(input.relatedExecutionId === undefined
          ? {}
          : { relatedExecutionId: input.relatedExecutionId }),
        logicalActionId: input.logicalActionId,
        eventKey,
        occurredAt: input.occurredAt.toISOString(),
        violationNumber,
        strikeLimit,
        ruleSnapshotVersion: lifecycle.active_rule_version ?? lifecycle.rule_snapshot_version,
      };
      await transaction.query(
        `INSERT INTO news_rule_events
           (id, trading_account_id, economic_event_id, action_type, related_order_id,
            related_execution_id, violation_number, disposition, evidence, occurred_at, event_key)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)`,
        [
          newsRuleEventId,
          input.tradingAccountId,
          input.economicEventId,
          input.actionType,
          input.relatedOrderId ?? null,
          input.relatedExecutionId ?? null,
          violationNumber,
          disposition,
          JSON.stringify(evidence),
          input.occurredAt,
          eventKey,
        ],
      );

      if (disposition === "WARNING") {
        const warningKey = `NEWS_RESTRICTION_WARNING:${eventKey}`;
        await transaction.query(
          `INSERT INTO risk_warnings
             (id, trading_account_id, warning_type, warning_key, evidence, occurred_at, cleared_at)
           VALUES ($1, $2, 'NEWS_RESTRICTION_WARNING', $3, $4::jsonb, $5, NULL)`,
          [
            randomUUID(),
            input.tradingAccountId,
            warningKey,
            JSON.stringify(evidence),
            input.occurredAt,
          ],
        );
        await transaction.query(
          `INSERT INTO outbox_messages
             (id, event_type, aggregate_type, aggregate_id, payload, created_at, available_at,
              published_at, attempt_count)
           VALUES ($1, 'ChallengeNewsWarningIssued', 'NewsRuleEvent', $2, $3::jsonb,
                   $4, $4, NULL, 0)`,
          [
            randomUUID(),
            newsRuleEventId,
            JSON.stringify({
              tradingAccountId: input.tradingAccountId,
              attemptId: lifecycle.attempt_id,
              newsRuleEventId,
              economicEventId: input.economicEventId,
              actionType: input.actionType,
              occurredAt: input.occurredAt.toISOString(),
            }),
            input.occurredAt,
          ],
        );
      } else {
        const breachEvidence: ChallengeNewsBreachEvidence = {
          causeType: "NEWS_RULE",
          triggeredRuleIds: [CHALLENGE_NEWS_RULE_ID],
          ...evidence,
        };
        await claimChallengeTerminalBreachInTransaction(transaction, {
          kind: "NEWS_RULE",
          riskBreachId: randomUUID(),
          tradingAccountId: input.tradingAccountId,
          lifecycleVersion: toBigInt(lifecycle.account_version),
          evidence: breachEvidence,
          observedBalance: lifecycle.balance,
          observedEquity: lifecycle.equity_snapshot,
          detectedAt: input.occurredAt,
        });
      }

      return {
        type: "RECORDED",
        newsRuleEventId,
        eventKey,
        violationNumber,
        disposition,
        replayed: false,
      };
    });
  }
}
