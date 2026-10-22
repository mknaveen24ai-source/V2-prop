import { performance } from "node:perf_hooks";
import { Injectable } from "@nestjs/common";
import { loadApiConfig } from "@propfirm/config/server";
import type { QueryResultRow } from "@propfirm/database";
import { AdminSystemHealthDatabaseProbe } from "./admin-system-health-database-probe.js";

export type SystemHealthStatus = "HEALTHY" | "DEGRADED" | "UNAVAILABLE" | "UNKNOWN";

export interface SystemDependencyCheck {
  readonly id: "api" | "database" | "engine" | "outbox-publisher" | "plisio";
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

export type PaymentProviderHealthSnapshot =
  | Readonly<{
      status: "OBSERVED";
      source: "payments + payment_events + payment_provider_invoices + payment_reconciliation_attempts";
      observedAt: string;
      activeProvider: "PLISIO" | "MOCK";
      configurationValid: boolean;
      providerHealth: SystemHealthStatus;
      activePaymentCount: string;
      reconciliationBacklogCount: string;
      reconciliationFailures24Hours: string;
      callbackVerificationFailures24Hours: string;
      lastSuccessfulProviderObservationAt: string | null;
      lastInvoiceCreatedAt: string | null;
      lastVerifiedCallbackAt: string | null;
      interpretation: string;
    }>
  | Readonly<{
      status: "UNAVAILABLE";
      source: "payments + payment_events + payment_provider_invoices + payment_reconciliation_attempts";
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
  readonly callback_verification_failures_24_hours: string;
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
                  WHERE payment.provider='PLISIO'
                    AND payment.status IN ('CREATED','CREATE_UNKNOWN','AWAITING_PAYMENT','DETECTED','CONFIRMING'))
                  AS active_payment_count,
                (SELECT COUNT(*)::text
                   FROM payments payment
                  WHERE payment.provider='PLISIO'
                    AND payment.status IN ('CREATED','CREATE_UNKNOWN','AWAITING_PAYMENT','DETECTED','CONFIRMING')
                    AND COALESCE(payment.next_reconciliation_at,payment.updated_at) <= observation.database_time)
                  AS reconciliation_backlog_count,
                (SELECT COUNT(*)::text
                   FROM payment_reconciliation_attempts attempt
                  WHERE attempt.provider='PLISIO' AND attempt.outcome='FAILED'
                    AND attempt.completed_at >= observation.database_time-INTERVAL '24 hours')
                  AS reconciliation_failures_24_hours,
                (SELECT COUNT(*)::text
                   FROM security_events event
                  WHERE event.event_type='PLISIO_CALLBACK_SIGNATURE_INVALID'
                    AND event.created_at >= observation.database_time-INTERVAL '24 hours')
                  AS callback_verification_failures_24_hours,
                GREATEST(
                  (SELECT MAX(invoice.last_seen_at) FROM payment_provider_invoices invoice WHERE invoice.provider='PLISIO'),
                  (SELECT MAX(attempt.completed_at) FROM payment_reconciliation_attempts attempt WHERE attempt.provider='PLISIO' AND attempt.outcome='SUCCEEDED')
                ) AS last_successful_provider_observation_at,
                (SELECT MAX(invoice.first_seen_at) FROM payment_provider_invoices invoice WHERE invoice.provider='PLISIO')
                  AS last_invoice_created_at,
                (SELECT MAX(event.received_at) FROM payment_events event WHERE event.provider='PLISIO' AND event.payment_id IS NOT NULL)
                  AS last_verified_callback_at
           FROM observation CROSS JOIN summary`,
        [],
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
          id: "plisio",
          label: "Plisio payment collection",
          status: paymentProvider.providerHealth,
          critical: false,
          observedAt,
          latencyMilliseconds: null,
          source: paymentProvider.source,
          detail: paymentProvider.interpretation,
          phase: this.config.payment.provider === "plisio" ? "PLISIO" : "MOCK",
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
          id: "plisio",
          label: "Plisio payment collection",
          status: "UNKNOWN",
          critical: false,
          observedAt,
          latencyMilliseconds: null,
          source: "Durable payment operations query",
          detail: "Plisio health evidence is unavailable because its database query failed.",
          phase: this.config.payment.provider === "plisio" ? "PLISIO" : "MOCK",
        }),
        paymentProvider: Object.freeze({
          status: "UNAVAILABLE",
          source:
            "payments + payment_events + payment_provider_invoices + payment_reconciliation_attempts",
          observedAt,
          detail:
            "Plisio health evidence is unavailable because its durable database query failed.",
        }),
      });
    }
  }

  private paymentProviderSnapshot(
    row: OperationalProbeRow,
    observedAt: string,
  ): Extract<PaymentProviderHealthSnapshot, { status: "OBSERVED" }> {
    const configurationValid =
      this.config.payment.provider === "plisio" &&
      this.config.payment.plisio.apiKey !== null &&
      this.config.payment.plisio.callbackUrl !== null &&
      this.config.payment.plisio.successUrl !== null &&
      this.config.payment.plisio.failureUrl !== null;
    const activePaymentCount = exactInteger(row.active_payment_count);
    const reconciliationBacklogCount = exactInteger(row.reconciliation_backlog_count);
    const reconciliationFailures24Hours = exactInteger(row.reconciliation_failures_24_hours);
    const callbackVerificationFailures24Hours = exactInteger(
      row.callback_verification_failures_24_hours,
    );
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
      this.config.payment.reconciliation.staleAfterSeconds * 5_000,
    );
    const observationIsRecent =
      lastSuccessfulProviderObservationAt !== null &&
      Date.parse(observedAt) - Date.parse(lastSuccessfulProviderObservationAt) <=
        staleAfterMilliseconds;
    let providerHealth: SystemHealthStatus;
    let interpretation: string;
    if (!configurationValid) {
      providerHealth = "UNKNOWN";
      interpretation =
        "Plisio is not the configured active provider with complete server-side credentials. Configuration alone is never reported healthy.";
    } else if (reconciliationBacklogCount !== "0" || reconciliationFailures24Hours !== "0") {
      providerHealth = "DEGRADED";
      interpretation =
        "Plisio is configured, but durable payment evidence shows due reconciliation work or a failed reconciliation in the last 24 hours.";
    } else if (observationIsRecent) {
      providerHealth = "HEALTHY";
      interpretation =
        "Plisio is configured and a recent successful invoice or reconciliation observation is durable, with no due reconciliation backlog.";
    } else if (activePaymentCount !== "0") {
      providerHealth = "DEGRADED";
      interpretation =
        "Active Plisio payments exist without a recent successful provider observation.";
    } else {
      providerHealth = "UNKNOWN";
      interpretation =
        "Plisio is configured, but no recent successful provider observation exists. Environment variables alone are not health evidence.";
    }
    return Object.freeze({
      status: "OBSERVED",
      source:
        "payments + payment_events + payment_provider_invoices + payment_reconciliation_attempts",
      observedAt,
      activeProvider: this.config.payment.provider === "plisio" ? "PLISIO" : "MOCK",
      configurationValid,
      providerHealth,
      activePaymentCount,
      reconciliationBacklogCount,
      reconciliationFailures24Hours,
      callbackVerificationFailures24Hours,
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
