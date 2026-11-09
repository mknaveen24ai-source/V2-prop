import { performance } from "node:perf_hooks";
import { Injectable } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import type { QueryResultRow } from "@propfirm/database";
import { AdminSystemHealthDatabaseProbe } from "./admin-system-health-database-probe.js";

export type SystemHealthStatus = "HEALTHY" | "DEGRADED" | "UNAVAILABLE" | "UNKNOWN";

export interface SystemDependencyCheck {
  readonly id: "api" | "database" | "engine" | "outbox-publisher" | "payment-provider";
  readonly label: string;
  readonly status: SystemHealthStatus;
  readonly critical: boolean;
  readonly observedAt: string;
  readonly latencyMilliseconds: number | null;
  readonly source: string;
  readonly detail: string;
  readonly phase: string | null;
}

export interface OutboxEventBacklog {
  readonly eventType: string;
  readonly pendingCount: string;
}

const OUTBOX_EVENT_BACKLOG_LIMIT = 10 as const;

export type OutboxHealthSnapshot =
  | Readonly<{
      status: "OBSERVED";
      source: "outbox_messages";
      observedAt: string;
      pendingCount: string;
      availableCount: string;
      retryingCount: string;
      failedCount: string;
      lockedCount: string;
      oldestPendingAt: string | null;
      oldestPendingAgeSeconds: string | null;
      eventBacklogLimit: typeof OUTBOX_EVENT_BACKLOG_LIMIT;
      eventBacklogTruncated: boolean;
      eventBacklog: readonly OutboxEventBacklog[];
      interpretation: string;
    }>
  | Readonly<{
      status: "UNAVAILABLE";
      source: "outbox_messages";
      observedAt: string;
      detail: string;
    }>;

export const PAYMENT_HEALTH_SOURCE =
  "payments + payment_events + payment_provider_invoices + payment_reconciliation_attempts + payment_provider_inbox + security_events" as const;

/** Inbox states in the order the health view lists them (every state is always reported). */
export const PAYMENT_INBOX_HEALTH_STATES = [
  "PENDING",
  "PROCESSING",
  "COMPLETED",
  "UNBOUND",
  "FAILED_REVIEW",
] as const;
export type PaymentInboxHealthState = (typeof PAYMENT_INBOX_HEALTH_STATES)[number];

/** NP-R1 IPN canonicalization profiles; health reports how many inbox rows each one matched. */
export const PAYMENT_IPN_HEALTH_PROFILES = [
  "SORTED_RECURSIVE_JS_NUMBERS",
  "SORTED_RECURSIVE_RAW_TOKENS",
  "SORTED_TOP_LEVEL_JS_NUMBERS",
] as const;
export type PaymentIpnHealthProfile = (typeof PAYMENT_IPN_HEALTH_PROFILES)[number];

export interface PaymentInboxStateHealth {
  readonly state: PaymentInboxHealthState;
  readonly count: string;
  /** Exact seconds since the oldest row of this state was received; null when none or COMPLETED. */
  readonly oldestAgeSeconds: string | null;
}

export interface PaymentIpnProfileHealth {
  readonly profile: PaymentIpnHealthProfile;
  readonly count: string;
}

export type PaymentProviderHealthSnapshot =
  | Readonly<{
      status: "OBSERVED";
      source: typeof PAYMENT_HEALTH_SOURCE;
      observedAt: string;
      activeProvider: "NOWPAYMENTS" | "MOCK";
      configurationValid: boolean;
      providerHealth: SystemHealthStatus;
      createEnabled: boolean;
      /** NP-R1: PINNED when NOWPAYMENTS_IPN_SIGNATURE_PROFILE restricts verification, else every profile is tried. */
      signatureProfileState: "PINNED" | "NOT_CONFIGURED";
      pinnedSignatureProfile: PaymentIpnHealthProfile | null;
      listingCredentialsConfigured: boolean;
      activePaymentCount: string;
      reconciliationBacklogCount: string;
      reconciliationFailures24Hours: string;
      ipnSignatureFailures24Hours: string;
      inbox: readonly PaymentInboxStateHealth[];
      unboundCount: string;
      failedReviewCount: string;
      ipnMatchesByProfile: readonly PaymentIpnProfileHealth[];
      maximumConsecutiveFailures: number;
      maxConsecutiveFailuresObserved: string;
      lastSuccessAgeSeconds: string | null;
      /** Read from a state the commerce module would expose; none exists yet, so it is not reported. */
      merchantCoinCheck: Readonly<{ state: "NOT_REPORTED"; detail: string }>;
      retiredProviderOpenPaymentCount: string;
      lastSuccessfulProviderObservationAt: string | null;
      lastInvoiceCreatedAt: string | null;
      lastVerifiedCallbackAt: string | null;
      interpretation: string;
    }>
  | Readonly<{
      status: "UNAVAILABLE";
      source: typeof PAYMENT_HEALTH_SOURCE;
      observedAt: string;
      detail: string;
    }>;

export interface AdminSystemHealthSnapshot {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly overall: Readonly<{
    status: SystemHealthStatus;
    basis: string;
  }>;
  readonly dependencies: readonly SystemDependencyCheck[];
  readonly outbox: OutboxHealthSnapshot;
  readonly paymentProvider: PaymentProviderHealthSnapshot;
}

interface OperationalProbeRow extends QueryResultRow {
  readonly database_time: Date | string;
  readonly pending_count: string;
  readonly available_count: string;
  readonly retrying_count: string;
  readonly failed_count: string;
  readonly locked_count: string;
  readonly oldest_pending_at: Date | string | null;
  readonly oldest_pending_age_seconds: string | null;
  readonly event_backlog_truncated: boolean;
  readonly event_backlog: unknown;
  readonly active_payment_count: string;
  readonly reconciliation_backlog_count: string;
  readonly reconciliation_failures_24_hours: string;
  readonly ipn_signature_failures_24_hours: string;
  readonly inbox_state_counts: unknown;
  readonly ipn_matches_by_profile: unknown;
  readonly max_consecutive_failures_observed: string;
  readonly retired_provider_open_payment_count: string;
  readonly last_successful_provider_observation_at: Date | string | null;
  readonly last_invoice_created_at: Date | string | null;
  readonly last_verified_callback_at: Date | string | null;
}

/** Engine `/ready` dimensions (engine-readiness/v2). `ready` means recovered authoritative
 * command service; trading admission is a separate, possibly partial, dimension. */
interface EngineReadinessDimensions {
  readonly recovery: string;
  readonly tradingAdmission: "AVAILABLE" | "PARTIAL" | "UNAVAILABLE";
  readonly configuredSymbols: number;
  readonly executableSymbols: number;
  readonly riskRestrictedAccounts: number;
  readonly quarantinedAccounts: number;
  /** Null when an older Engine does not report shared risk holds or continuity. */
  readonly riskHoldAccounts: number | null;
  readonly riskContinuity: string | null;
}

interface EngineReadiness {
  readonly status: "ready" | "not-ready";
  readonly phase: string;
  readonly dimensions: EngineReadinessDimensions | null;
}

const integerText = /^\d+$/;
const decimalText = /^-?\d+(?:\.\d+)?$/;

function asIsoDate(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.valueOf())) throw new Error("Invalid database timestamp");
  return date.toISOString();
}

function exactInteger(value: unknown): string {
  if (typeof value !== "string" || !integerText.test(value)) {
    throw new Error("Invalid exact count returned by the database");
  }
  return value;
}

function exactDecimal(value: unknown): string {
  if (typeof value !== "string" || !decimalText.test(value)) {
    throw new Error("Invalid exact duration returned by the database");
  }
  return value;
}

function exactBoolean(value: unknown): boolean {
  if (typeof value !== "boolean") throw new Error("Invalid boolean returned by the database");
  return value;
}

/** Exact seconds with millisecond precision from an integer millisecond difference (no floats). */
function exactSeconds(milliseconds: number): string {
  const whole = Math.max(0, Math.trunc(milliseconds));
  return `${Math.floor(whole / 1000)}.${String(whole % 1000).padStart(3, "0")}`;
}

function parseInboxStates(value: unknown): readonly PaymentInboxStateHealth[] {
  if (!Array.isArray(value)) throw new Error("Invalid payment inbox state counts");
  const byState = new Map<string, PaymentInboxStateHealth>();
  for (const item of value as readonly unknown[]) {
    if (typeof item !== "object" || item === null) throw new Error("Invalid payment inbox row");
    const entry = item as Record<string, unknown>;
    const state = PAYMENT_INBOX_HEALTH_STATES.find((candidate) => candidate === entry["state"]);
    if (state === undefined) throw new Error("Unknown payment inbox state");
    byState.set(
      state,
      Object.freeze({
        state,
        count: exactInteger(entry["count"]),
        oldestAgeSeconds:
          entry["oldestAgeSeconds"] === null || entry["oldestAgeSeconds"] === undefined
            ? null
            : exactDecimal(entry["oldestAgeSeconds"]),
      }),
    );
  }
  // Every state is always listed so an absent state reads as an explicit zero.
  return Object.freeze(
    PAYMENT_INBOX_HEALTH_STATES.map(
      (state) => byState.get(state) ?? Object.freeze({ state, count: "0", oldestAgeSeconds: null }),
    ),
  );
}

function parseProfileMatches(value: unknown): readonly PaymentIpnProfileHealth[] {
  if (!Array.isArray(value)) throw new Error("Invalid IPN profile counts");
  const byProfile = new Map<string, string>();
  for (const item of value as readonly unknown[]) {
    if (typeof item !== "object" || item === null) throw new Error("Invalid IPN profile row");
    const entry = item as Record<string, unknown>;
    const profile = PAYMENT_IPN_HEALTH_PROFILES.find((candidate) => candidate === entry["profile"]);
    if (profile === undefined) throw new Error("Unknown IPN signature profile");
    byProfile.set(profile, exactInteger(entry["count"]));
  }
  return Object.freeze(
    PAYMENT_IPN_HEALTH_PROFILES.map((profile) =>
      Object.freeze({ profile, count: byProfile.get(profile) ?? "0" }),
    ),
  );
}

function parseEventBacklog(value: unknown): readonly OutboxEventBacklog[] {
  if (!Array.isArray(value)) throw new Error("Invalid outbox event backlog");
  return Object.freeze(
    value.map((entry) => {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
        throw new Error("Invalid outbox event backlog row");
      }
      const row = entry as Record<string, unknown>;
      const eventType = row["eventType"];
      const pendingCount = row["pendingCount"];
      if (typeof eventType !== "string" || eventType.length === 0 || eventType.length > 200) {
        throw new Error("Invalid outbox event type");
      }
      return Object.freeze({ eventType, pendingCount: exactInteger(pendingCount) });
    }),
  );
}

function parseEngineReadiness(value: unknown): EngineReadiness | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const body = value as Record<string, unknown>;
  const service = body["service"];
  const status = body["status"];
  const phase = body["phase"];
  if (
    service !== "engine" ||
    (status !== "ready" && status !== "not-ready") ||
    typeof phase !== "string" ||
    phase.length === 0 ||
    phase.length > 100
  ) {
    return null;
  }
  return Object.freeze({ status, phase, dimensions: parseEngineReadinessDimensions(body) });
}

function parseEngineReadinessDimensions(
  body: Readonly<Record<string, unknown>>,
): EngineReadinessDimensions | null {
  const readiness = body["readiness"];
  if (
    body["contract"] !== "engine-readiness/v2" ||
    typeof readiness !== "object" ||
    readiness === null ||
    Array.isArray(readiness)
  )
    return null;
  const values = readiness as Record<string, unknown>;
  const count = (key: string): number | null => {
    const value = values[key];
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
  };
  const tradingAdmission = values["tradingAdmission"];
  const recovery = values["recovery"];
  const configuredSymbols = count("configuredSymbols");
  const executableSymbols = count("executableSymbols");
  const riskRestrictedAccounts = count("riskRestrictedAccounts");
  const quarantinedAccounts = count("quarantinedAccounts");
  const riskContinuity = values["riskContinuity"];
  if (
    (tradingAdmission !== "AVAILABLE" &&
      tradingAdmission !== "PARTIAL" &&
      tradingAdmission !== "UNAVAILABLE") ||
    typeof recovery !== "string" ||
    recovery.length === 0 ||
    recovery.length > 32 ||
    configuredSymbols === null ||
    executableSymbols === null ||
    riskRestrictedAccounts === null ||
    quarantinedAccounts === null
  )
    return null;
  return Object.freeze({
    recovery,
    tradingAdmission,
    configuredSymbols,
    executableSymbols,
    riskRestrictedAccounts,
    quarantinedAccounts,
    riskHoldAccounts: count("riskHoldAccounts"),
    riskContinuity:
      typeof riskContinuity === "string" && /^[A-Z_]{1,32}$/.test(riskContinuity)
        ? riskContinuity
        : null,
  });
}

/** Maps the Engine's readiness dimensions to one dependency status. Only a recovered service
 * with full trading admission is HEALTHY; partial or absent admission is DEGRADED, and a body
 * without the dimensions can never be called healthy. */
function engineDependency(
  responseOk: boolean,
  readiness: EngineReadiness,
): Pick<SystemDependencyCheck, "status" | "detail"> {
  if (!responseOk || readiness.status !== "ready")
    return {
      status: "UNAVAILABLE",
      detail:
        readiness.phase === "RECOVERY_FAILED"
          ? "The Engine answered, but mandatory durable recovery failed; command processing stays closed."
          : "The Engine answered but reports that authoritative command processing is not ready.",
    };
  const dimensions = readiness.dimensions;
  if (dimensions === null)
    return {
      status: "DEGRADED",
      detail:
        "The Engine reports command service readiness without trading-admission dimensions; trading admission is unverified.",
    };
  // A failed observation left this tenure's risk evidence unproven: whatever admission looks
  // like now, the successor will hold every account exposed since then.
  if (dimensions.riskContinuity === "UNPROVEN")
    return {
      status: "DEGRADED",
      detail:
        "The Engine command service is recovered, but its risk continuity is unproven since a failed market observation; accounts exposed since then will be held for review at the next start.",
    };
  if (dimensions.tradingAdmission === "AVAILABLE")
    return {
      status: "HEALTHY",
      detail: `The Engine reports recovered authoritative command service and executable quotes for all ${dimensions.configuredSymbols.toString()} configured symbols.`,
    };
  if (dimensions.tradingAdmission === "UNAVAILABLE")
    return {
      status: "DEGRADED",
      detail:
        "The Engine command service is recovered, but no configured symbol has an executable quote; no trading operation can execute.",
    };
  return {
    status: "DEGRADED",
    detail: `The Engine command service is recovered with partial trading admission: ${dimensions.executableSymbols.toString()} of ${dimensions.configuredSymbols.toString()} symbols executable, ${dimensions.riskRestrictedAccounts.toString()} accounts restricted from new exposure${dimensions.riskHoldAccounts === null ? "" : ` (${dimensions.riskHoldAccounts.toString()} under an unresolved risk hold)`}, ${dimensions.quarantinedAccounts.toString()} quarantined. Affected operations are refused per symbol and account.`,
  };
}

function elapsedMilliseconds(startedAt: number): number {
  return Math.round((performance.now() - startedAt) * 100) / 100;
}

function overallStatus(checks: readonly SystemDependencyCheck[]): SystemHealthStatus {
  const critical = checks.filter((check) => check.critical);
  if (critical.some((check) => check.status === "UNAVAILABLE")) return "UNAVAILABLE";
  if (critical.some((check) => check.status === "DEGRADED")) return "DEGRADED";
  if (checks.some((check) => check.status === "UNKNOWN")) return "UNKNOWN";
  return checks.every((check) => check.status === "HEALTHY") ? "HEALTHY" : "DEGRADED";
}

function overallBasis(status: SystemHealthStatus): string {
  switch (status) {
    case "HEALTHY":
      return "Every named dependency was directly observed healthy. No unknown state is represented as green.";
    case "DEGRADED":
      return "At least one dependency is impaired, but no critical dependency is unavailable.";
    case "UNAVAILABLE":
      return "At least one critical dependency is unavailable for authoritative operation.";
    case "UNKNOWN":
      return "At least one named dependency has no trusted observation source. Unknown is not healthy.";
  }
}

@Injectable()
export class AdminSystemHealthService {
  private readonly config = loadApiConfig();

  constructor(private readonly databaseProbe: AdminSystemHealthDatabaseProbe) {}

  async read(): Promise<AdminSystemHealthSnapshot> {
    const generatedAt = new Date().toISOString();
    const [database, engine] = await Promise.all([
      this.probeDatabase(generatedAt),
      this.probeEngine(),
    ]);
    const dependencies = Object.freeze<SystemDependencyCheck[]>([
      Object.freeze({
        id: "api",
        label: "Admin API",
        status: "HEALTHY",
        critical: true,
        observedAt: generatedAt,
        latencyMilliseconds: null,
        source: "This authenticated API response",
        detail: "The Admin API accepted and completed this health request.",
        phase: null,
      }),
      database.check,
      engine,
      database.paymentProviderCheck,
      Object.freeze({
        id: "outbox-publisher",
        label: "Outbox publisher worker",
        status: "UNKNOWN",
        critical: false,
        observedAt: generatedAt,
        latencyMilliseconds: null,
        source: "No durable worker heartbeat source",
        detail:
          "Publisher liveness is not observable from the current schema. Queue evidence is reported separately without inferring worker health.",
        phase: null,
      }),
    ]);
    const status = overallStatus(dependencies);
    return Object.freeze({
      schemaVersion: 1,
      generatedAt,
      overall: Object.freeze({
        status,
        basis: overallBasis(status),
      }),
      dependencies,
      outbox: database.outbox,
      paymentProvider: database.paymentProvider,
    });
  }

  private async probeDatabase(generatedAt: string): Promise<{
    readonly check: SystemDependencyCheck;
    readonly outbox: OutboxHealthSnapshot;
    readonly paymentProviderCheck: SystemDependencyCheck;
    readonly paymentProvider: PaymentProviderHealthSnapshot;
  }> {
    const startedAt = performance.now();
    try {
      const result = await this.databaseProbe.query<OperationalProbeRow>(
        `WITH observation AS (
           SELECT clock_timestamp() AS database_time
         ), summary AS (
           SELECT
             COUNT(message.id) FILTER (WHERE message.published_at IS NULL)::text AS pending_count,
             COUNT(message.id) FILTER (
               WHERE message.published_at IS NULL AND message.available_at <= observation.database_time
             )::text AS available_count,
             COUNT(message.id) FILTER (
               WHERE message.published_at IS NULL AND message.attempt_count > 0
             )::text AS retrying_count,
             COUNT(message.id) FILTER (
               WHERE message.published_at IS NULL AND message.last_error_code IS NOT NULL
             )::text AS failed_count,
             COUNT(message.id) FILTER (
               WHERE message.published_at IS NULL AND message.locked_at IS NOT NULL
             )::text AS locked_count,
             MIN(message.created_at) FILTER (WHERE message.published_at IS NULL) AS oldest_pending_at,
             CASE
               WHEN MIN(message.created_at) FILTER (WHERE message.published_at IS NULL) IS NULL THEN NULL
               ELSE ROUND(EXTRACT(EPOCH FROM (
                 observation.database_time - MIN(message.created_at)
                   FILTER (WHERE message.published_at IS NULL)
               ))::numeric, 3)::text
             END AS oldest_pending_age_seconds
           FROM observation
           LEFT JOIN outbox_messages message ON TRUE
           GROUP BY observation.database_time
         ), event_counts AS (
           SELECT message.event_type, COUNT(*) AS pending_count
           FROM outbox_messages message
           WHERE message.published_at IS NULL
           GROUP BY message.event_type
         ), top_event_counts AS (
           SELECT event_counts.event_type, event_counts.pending_count
           FROM event_counts
           ORDER BY event_counts.pending_count DESC, event_counts.event_type
           LIMIT 10
         )
         SELECT observation.database_time,
                summary.pending_count,
                summary.available_count,
                summary.retrying_count,
                summary.failed_count,
                summary.locked_count,
                summary.oldest_pending_at,
                summary.oldest_pending_age_seconds,
                ((SELECT COUNT(*) FROM event_counts) > 10) AS event_backlog_truncated,
                COALESCE(
                  (SELECT jsonb_agg(
                     jsonb_build_object(
                       'eventType', top_event_counts.event_type,
                       'pendingCount', top_event_counts.pending_count::text
                     ) ORDER BY top_event_counts.pending_count DESC, top_event_counts.event_type
                   ) FROM top_event_counts),
                  '[]'::jsonb
                ) AS event_backlog,
                (SELECT COUNT(*)::text
                   FROM payments payment
                  WHERE payment.provider=$1
                    AND payment.status IN ('CREATED','CREATE_UNKNOWN','AWAITING_PAYMENT','DETECTED','CONFIRMING','CONFIRMED'))
                  AS active_payment_count,
                (SELECT COUNT(*)::text
                   FROM payments payment
                  WHERE payment.provider=$1
                    AND payment.status IN ('AWAITING_PAYMENT','DETECTED','CONFIRMING','CONFIRMED')
                    AND COALESCE(payment.next_reconciliation_at,payment.updated_at) <= observation.database_time)
                  AS reconciliation_backlog_count,
                (SELECT COUNT(*)::text
                   FROM payment_reconciliation_attempts attempt
                  WHERE attempt.provider=$1 AND attempt.outcome='FAILED'
                    AND attempt.completed_at >= observation.database_time-INTERVAL '24 hours')
                  AS reconciliation_failures_24_hours,
                (SELECT COUNT(*)::text
                   FROM security_events event
                  WHERE event.event_type='NOWPAYMENTS_IPN_SIGNATURE_INVALID'
                    AND event.created_at >= observation.database_time-INTERVAL '24 hours')
                  AS ipn_signature_failures_24_hours,
                COALESCE(
                  (SELECT jsonb_agg(jsonb_build_object(
                            'state', grouped.state,
                            'count', grouped.row_count::text,
                            'oldestAgeSeconds', CASE
                              WHEN grouped.state='COMPLETED' OR grouped.oldest_received_at IS NULL THEN NULL
                              ELSE ROUND(EXTRACT(EPOCH FROM (
                                observation.database_time-grouped.oldest_received_at))::numeric,3)::text
                            END) ORDER BY grouped.state)
                     FROM (SELECT inbox.state, COUNT(*) AS row_count, MIN(inbox.received_at) AS oldest_received_at
                             FROM payment_provider_inbox inbox
                            WHERE inbox.provider=$1
                            GROUP BY inbox.state) grouped),
                  '[]'::jsonb) AS inbox_state_counts,
                COALESCE(
                  (SELECT jsonb_agg(jsonb_build_object(
                            'profile', matched.signature_profile,
                            'count', matched.row_count::text) ORDER BY matched.signature_profile)
                     FROM (SELECT inbox.signature_profile, COUNT(*) AS row_count
                             FROM payment_provider_inbox inbox
                            WHERE inbox.provider=$1 AND inbox.signature_profile IS NOT NULL
                            GROUP BY inbox.signature_profile) matched),
                  '[]'::jsonb) AS ipn_matches_by_profile,
                GREATEST(
                  COALESCE((SELECT MAX(payment.reconciliation_consecutive_failures)
                              FROM payments payment
                             WHERE payment.provider=$1
                               AND payment.status IN ('AWAITING_PAYMENT','DETECTED','CONFIRMING','CONFIRMED','MANUAL_REVIEW')), 0),
                  COALESCE((SELECT MAX(inbox.consecutive_failures)
                              FROM payment_provider_inbox inbox
                             WHERE inbox.provider=$1 AND inbox.state IN ('PENDING','PROCESSING','UNBOUND','FAILED_REVIEW')), 0)
                )::text AS max_consecutive_failures_observed,
                (SELECT COUNT(*)::text
                   FROM payments payment
                  WHERE payment.provider='PLISIO'
                    AND payment.status IN ('CREATED','CREATE_UNKNOWN','AWAITING_PAYMENT','DETECTED','CONFIRMING','CONFIRMED','MISMATCH_REVIEW','MANUAL_REVIEW'))
                  AS retired_provider_open_payment_count,
                GREATEST(
                  (SELECT MAX(invoice.last_seen_at) FROM payment_provider_invoices invoice WHERE invoice.provider=$1),
                  (SELECT MAX(attempt.completed_at) FROM payment_reconciliation_attempts attempt WHERE attempt.provider=$1 AND attempt.outcome='SUCCEEDED'),
                  (SELECT MAX(payment.last_reconciliation_success_at) FROM payments payment WHERE payment.provider=$1)
                ) AS last_successful_provider_observation_at,
                (SELECT MAX(invoice.first_seen_at) FROM payment_provider_invoices invoice WHERE invoice.provider=$1)
                  AS last_invoice_created_at,
                (SELECT MAX(event.received_at) FROM payment_events event WHERE event.provider=$1 AND event.payment_id IS NOT NULL)
                  AS last_verified_callback_at
           FROM observation CROSS JOIN summary`,
        [this.activeProviderId()],
      );
      const row = result.rows[0];
      if (row === undefined) throw new Error("Database health probe returned no row");
      const observedAt = asIsoDate(row.database_time);
      const oldestPendingAt =
        row.oldest_pending_at === null ? null : asIsoDate(row.oldest_pending_at);
      const outbox = Object.freeze({
        status: "OBSERVED" as const,
        source: "outbox_messages" as const,
        observedAt,
        pendingCount: exactInteger(row.pending_count),
        availableCount: exactInteger(row.available_count),
        retryingCount: exactInteger(row.retrying_count),
        failedCount: exactInteger(row.failed_count),
        lockedCount: exactInteger(row.locked_count),
        oldestPendingAt,
        oldestPendingAgeSeconds:
          row.oldest_pending_age_seconds === null
            ? null
            : exactDecimal(row.oldest_pending_age_seconds),
        eventBacklogLimit: OUTBOX_EVENT_BACKLOG_LIMIT,
        eventBacklogTruncated: exactBoolean(row.event_backlog_truncated),
        eventBacklog: parseEventBacklog(row.event_backlog),
        interpretation:
          "Exact current database counts. No queue-depth or age SLO is configured, so backlog values are evidence and are not classified as healthy or unhealthy.",
      });
      const paymentProvider = this.paymentProviderSnapshot(row, observedAt);
      return Object.freeze({
        check: Object.freeze({
          id: "database",
          label: "PostgreSQL durable store",
          status: "HEALTHY",
          critical: true,
          observedAt,
          latencyMilliseconds: elapsedMilliseconds(startedAt),
          source: "Direct PostgreSQL query",
          detail: "The database answered a read query and returned the durable outbox snapshot.",
          phase: null,
        }),
        outbox,
        paymentProviderCheck: Object.freeze({
          id: "payment-provider",
          label: "Crypto payment collection",
          status: paymentProvider.providerHealth,
          critical: false,
          observedAt,
          latencyMilliseconds: null,
          source: paymentProvider.source,
          detail: paymentProvider.interpretation,
          phase: this.activeProviderId(),
        }),
        paymentProvider,
      });
    } catch {
      const observedAt = new Date().toISOString();
      return Object.freeze({
        check: Object.freeze({
          id: "database",
          label: "PostgreSQL durable store",
          status: "UNAVAILABLE",
          critical: true,
          observedAt,
          latencyMilliseconds: elapsedMilliseconds(startedAt),
          source: "Direct PostgreSQL query",
          detail: "The database probe did not complete successfully.",
          phase: null,
        }),
        outbox: Object.freeze({
          status: "UNAVAILABLE",
          source: "outbox_messages",
          observedAt: generatedAt,
          detail: "Outbox evidence is unavailable because its durable database query failed.",
        }),
        paymentProviderCheck: Object.freeze({
          id: "payment-provider",
          label: "Crypto payment collection",
          status: "UNKNOWN",
          critical: false,
          observedAt,
          latencyMilliseconds: null,
          source: "Durable payment operations query",
          detail:
            "Payment provider health evidence is unavailable because its database query failed.",
          phase: this.activeProviderId(),
        }),
        paymentProvider: Object.freeze({
          status: "UNAVAILABLE",
          source: PAYMENT_HEALTH_SOURCE,
          observedAt,
          detail:
            "Payment provider health evidence is unavailable because its durable database query failed.",
        }),
      });
    }
  }

  private activeProviderId(): "NOWPAYMENTS" | "MOCK" {
    return this.config.payment.provider === "nowpayments" ? "NOWPAYMENTS" : "MOCK";
  }

  private paymentProviderSnapshot(
    row: OperationalProbeRow,
    observedAt: string,
  ): Extract<PaymentProviderHealthSnapshot, { status: "OBSERVED" }> {
    const { payment } = this.config;
    const provider = payment.nowpayments;
    const configurationValid =
      payment.provider === "nowpayments" &&
      provider.apiKey !== null &&
      provider.ipnSecret !== null &&
      provider.ipnCallbackUrl !== null &&
      provider.successUrl !== null &&
      provider.cancelUrl !== null;
    const activePaymentCount = exactInteger(row.active_payment_count);
    const reconciliationBacklogCount = exactInteger(row.reconciliation_backlog_count);
    const reconciliationFailures24Hours = exactInteger(row.reconciliation_failures_24_hours);
    const ipnSignatureFailures24Hours = exactInteger(row.ipn_signature_failures_24_hours);
    const inbox = parseInboxStates(row.inbox_state_counts);
    const countOf = (state: PaymentInboxHealthState): string =>
      inbox.find((entry) => entry.state === state)?.count ?? "0";
    const unboundCount = countOf("UNBOUND");
    const failedReviewCount = countOf("FAILED_REVIEW");
    const lastSuccessfulProviderObservationAt =
      row.last_successful_provider_observation_at === null
        ? null
        : asIsoDate(row.last_successful_provider_observation_at);
    const lastInvoiceCreatedAt =
      row.last_invoice_created_at === null ? null : asIsoDate(row.last_invoice_created_at);
    const lastVerifiedCallbackAt =
      row.last_verified_callback_at === null ? null : asIsoDate(row.last_verified_callback_at);
    const staleAfterMilliseconds = Math.max(
      900_000,
      payment.reconciliation.staleAfterSeconds * 5_000,
    );
    const lastSuccessAgeMilliseconds =
      lastSuccessfulProviderObservationAt === null
        ? null
        : Date.parse(observedAt) - Date.parse(lastSuccessfulProviderObservationAt);
    const observationIsRecent =
      lastSuccessAgeMilliseconds !== null && lastSuccessAgeMilliseconds <= staleAfterMilliseconds;
    const name = payment.provider === "nowpayments" ? "NOWPayments" : "The mock payment provider";
    let providerHealth: SystemHealthStatus;
    let interpretation: string;
    if (!configurationValid) {
      providerHealth = "UNKNOWN";
      interpretation =
        payment.provider === "nowpayments"
          ? "NOWPayments is selected but server-side credentials or callback URLs are incomplete. Configuration alone is never reported healthy."
          : "The mock payment provider is active; it is for local and test use and is never reported healthy.";
    } else if (
      reconciliationBacklogCount !== "0" ||
      reconciliationFailures24Hours !== "0" ||
      failedReviewCount !== "0"
    ) {
      providerHealth = "DEGRADED";
      interpretation = `${name} is configured, but durable payment evidence shows due reconciliation work, a failed reconciliation in the last 24 hours, or inbox events that need operator review.`;
    } else if (!provider.createEnabled) {
      providerHealth = "DEGRADED";
      interpretation = `${name} is configured but new checkout creation is disabled (NOWPAYMENTS_CREATE_ENABLED is false). Existing payments are still reconciled.`;
    } else if (observationIsRecent) {
      providerHealth = "HEALTHY";
      interpretation = `${name} is configured and a recent successful invoice or reconciliation observation is durable, with no due reconciliation backlog.`;
    } else if (activePaymentCount !== "0") {
      providerHealth = "DEGRADED";
      interpretation = `Active ${name} payments exist without a recent successful provider observation.`;
    } else {
      providerHealth = "UNKNOWN";
      interpretation = `${name} is configured, but no recent successful provider observation exists. Environment variables alone are not health evidence.`;
    }
    const pinned = provider.ipnSignatureProfile;
    return Object.freeze({
      status: "OBSERVED",
      source: PAYMENT_HEALTH_SOURCE,
      observedAt,
      activeProvider: this.activeProviderId(),
      configurationValid,
      providerHealth,
      createEnabled: provider.createEnabled,
      signatureProfileState: pinned === null ? ("NOT_CONFIGURED" as const) : ("PINNED" as const),
      pinnedSignatureProfile: pinned,
      listingCredentialsConfigured: provider.authEmail !== null && provider.authPassword !== null,
      activePaymentCount,
      reconciliationBacklogCount,
      reconciliationFailures24Hours,
      ipnSignatureFailures24Hours,
      inbox,
      unboundCount,
      failedReviewCount,
      ipnMatchesByProfile: parseProfileMatches(row.ipn_matches_by_profile),
      maximumConsecutiveFailures: payment.reconciliation.maximumConsecutiveFailures,
      maxConsecutiveFailuresObserved: exactInteger(row.max_consecutive_failures_observed),
      lastSuccessAgeSeconds:
        lastSuccessAgeMilliseconds === null ? null : exactSeconds(lastSuccessAgeMilliseconds),
      merchantCoinCheck: Object.freeze({
        state: "NOT_REPORTED" as const,
        detail:
          "The merchant coin preflight result is held in the provider process and is not exposed to this service.",
      }),
      retiredProviderOpenPaymentCount: exactInteger(row.retired_provider_open_payment_count),
      lastSuccessfulProviderObservationAt,
      lastInvoiceCreatedAt,
      lastVerifiedCallbackAt,
      interpretation,
    });
  }

  private async probeEngine(): Promise<SystemDependencyCheck> {
    const startedAt = performance.now();
    const abort = new AbortController();
    const timeout = setTimeout(
      () => abort.abort(),
      this.config.internal.requestTimeoutMilliseconds,
    );
    timeout.unref();
    try {
      const response = await fetch(`${this.config.internal.engineBaseUrl}/ready`, {
        method: "GET",
        signal: abort.signal,
        headers: { accept: "application/json" },
      });
      const readiness = parseEngineReadiness(await response.json().catch(() => null));
      const observedAt = new Date().toISOString();
      if (readiness === null) {
        return Object.freeze({
          id: "engine",
          label: "Authoritative trading Engine",
          status: "UNAVAILABLE",
          critical: true,
          observedAt,
          latencyMilliseconds: elapsedMilliseconds(startedAt),
          source: "Engine GET /ready",
          detail: "The Engine readiness response did not match the trusted health contract.",
          phase: null,
        });
      }
      return Object.freeze({
        id: "engine",
        label: "Authoritative trading Engine",
        ...engineDependency(response.ok, readiness),
        critical: true,
        observedAt,
        latencyMilliseconds: elapsedMilliseconds(startedAt),
        source: "Engine GET /ready",
        phase: readiness.phase,
      });
    } catch {
      return Object.freeze({
        id: "engine",
        label: "Authoritative trading Engine",
        status: "UNAVAILABLE",
        critical: true,
        observedAt: new Date().toISOString(),
        latencyMilliseconds: elapsedMilliseconds(startedAt),
        source: "Engine GET /ready",
        detail: "The Engine readiness endpoint could not be reached before the bounded timeout.",
        phase: null,
      });
    } finally {
      clearTimeout(timeout);
    }
  }
}
