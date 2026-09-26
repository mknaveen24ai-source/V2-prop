import { adminClient, AdminApiError } from "./api-client";

export type SystemHealthStatus = "HEALTHY" | "DEGRADED" | "UNAVAILABLE" | "UNKNOWN";

export interface SystemDependencyCheck {
  id: "api" | "database" | "engine" | "outbox-publisher" | "plisio";
  label: string;
  status: SystemHealthStatus;
  critical: boolean;
  observedAt: string;
  latencyMilliseconds: number | null;
  source: string;
  detail: string;
  phase: string | null;
}

export interface SystemHealthSnapshot {
  schemaVersion: 1;
  generatedAt: string;
  overall: { status: SystemHealthStatus; basis: string };
  dependencies: SystemDependencyCheck[];
  outbox:
    | {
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
        eventBacklogLimit: 10;
        eventBacklogTruncated: boolean;
        eventBacklog: { eventType: string; pendingCount: string }[];
        interpretation: string;
      }
    | {
        status: "UNAVAILABLE";
        source: "outbox_messages";
        observedAt: string;
        detail: string;
      };
  paymentProvider:
    | {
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
      }
    | {
        status: "UNAVAILABLE";
        source: "payments + payment_events + payment_provider_invoices + payment_reconciliation_attempts";
        observedAt: string;
        detail: string;
      };
}

type ValueRecord = Record<string, unknown>;

function invalid(): AdminApiError {
  return new AdminApiError(
    200,
    "INVALID_RESPONSE",
    "The service returned invalid system health data.",
  );
}

function record(value: unknown): ValueRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid();
  return value as ValueRecord;
}

function text(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw invalid();
  return value;
}

function isoDate(value: unknown): string {
  const result = text(value);
  if (Number.isNaN(new Date(result).valueOf())) throw invalid();
  return result;
}

function nullableIsoDate(value: unknown): string | null {
  return value === null ? null : isoDate(value);
}

function nullableText(value: unknown): string | null {
  return value === null ? null : text(value);
}

function boolean(value: unknown): boolean {
  if (typeof value !== "boolean") throw invalid();
  return value;
}

function nullableDuration(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw invalid();
  return value;
}

function exactInteger(value: unknown): string {
  const result = text(value);
  if (!/^\d+$/.test(result)) throw invalid();
  return result;
}

function exactDecimal(value: unknown): string {
  const result = text(value);
  if (!/^-?\d+(?:\.\d+)?$/.test(result)) throw invalid();
  return result;
}

function status(value: unknown): SystemHealthStatus {
  if (
    value !== "HEALTHY" &&
    value !== "DEGRADED" &&
    value !== "UNAVAILABLE" &&
    value !== "UNKNOWN"
  ) {
    throw invalid();
  }
  return value;
}

function dependencyId(value: unknown): SystemDependencyCheck["id"] {
  if (
    value !== "api" &&
    value !== "database" &&
    value !== "engine" &&
    value !== "outbox-publisher" &&
    value !== "plisio"
  ) {
    throw invalid();
  }
  return value;
}

export function parseSystemHealth(value: unknown): SystemHealthSnapshot {
  const root = record(value);
  if (root["schemaVersion"] !== 1) throw invalid();
  const overall = record(root["overall"]);
  if (!Array.isArray(root["dependencies"])) throw invalid();
  const dependencies = root["dependencies"].map((item) => {
    const row = record(item);
    return {
      id: dependencyId(row["id"]),
      label: text(row["label"]),
      status: status(row["status"]),
      critical: boolean(row["critical"]),
      observedAt: isoDate(row["observedAt"]),
      latencyMilliseconds: nullableDuration(row["latencyMilliseconds"]),
      source: text(row["source"]),
      detail: text(row["detail"]),
      phase: nullableText(row["phase"]),
    };
  });
  if (
    dependencies.length !== 5 ||
    new Set(dependencies.map((dependency) => dependency.id)).size !== dependencies.length
  ) {
    throw invalid();
  }
  const parsedOverallStatus = status(overall["status"]);
  if (
    parsedOverallStatus === "HEALTHY" &&
    dependencies.some((dependency) => dependency.status !== "HEALTHY")
  ) {
    throw invalid();
  }
  const outbox = record(root["outbox"]);
  let parsedOutbox: SystemHealthSnapshot["outbox"];
  if (outbox["status"] === "OBSERVED") {
    if (
      outbox["source"] !== "outbox_messages" ||
      outbox["eventBacklogLimit"] !== 10 ||
      !Array.isArray(outbox["eventBacklog"])
    ) {
      throw invalid();
    }
    parsedOutbox = {
      status: "OBSERVED",
      source: "outbox_messages",
      observedAt: isoDate(outbox["observedAt"]),
      pendingCount: exactInteger(outbox["pendingCount"]),
      availableCount: exactInteger(outbox["availableCount"]),
      retryingCount: exactInteger(outbox["retryingCount"]),
      failedCount: exactInteger(outbox["failedCount"]),
      lockedCount: exactInteger(outbox["lockedCount"]),
      oldestPendingAt: nullableIsoDate(outbox["oldestPendingAt"]),
      oldestPendingAgeSeconds:
        outbox["oldestPendingAgeSeconds"] === null
          ? null
          : exactDecimal(outbox["oldestPendingAgeSeconds"]),
      eventBacklogLimit: 10,
      eventBacklogTruncated: boolean(outbox["eventBacklogTruncated"]),
      eventBacklog: outbox["eventBacklog"].map((item) => {
        const row = record(item);
        return {
          eventType: text(row["eventType"]),
          pendingCount: exactInteger(row["pendingCount"]),
        };
      }),
      interpretation: text(outbox["interpretation"]),
    };
    if (
      parsedOutbox.eventBacklog.length > parsedOutbox.eventBacklogLimit ||
      (parsedOutbox.eventBacklogTruncated &&
        parsedOutbox.eventBacklog.length !== parsedOutbox.eventBacklogLimit)
    ) {
      throw invalid();
    }
  } else if (outbox["status"] === "UNAVAILABLE") {
    if (outbox["source"] !== "outbox_messages") throw invalid();
    parsedOutbox = {
      status: "UNAVAILABLE",
      source: "outbox_messages",
      observedAt: isoDate(outbox["observedAt"]),
      detail: text(outbox["detail"]),
    };
  } else {
    throw invalid();
  }
  const paymentProvider = record(root["paymentProvider"]);
  let parsedPaymentProvider: SystemHealthSnapshot["paymentProvider"];
  const paymentSource =
    "payments + payment_events + payment_provider_invoices + payment_reconciliation_attempts";
  if (paymentProvider["source"] !== paymentSource) throw invalid();
  if (paymentProvider["status"] === "OBSERVED") {
    const activeProvider = paymentProvider["activeProvider"];
    if (activeProvider !== "PLISIO" && activeProvider !== "MOCK") throw invalid();
    parsedPaymentProvider = {
      status: "OBSERVED",
      source: paymentSource,
      observedAt: isoDate(paymentProvider["observedAt"]),
      activeProvider,
      configurationValid: boolean(paymentProvider["configurationValid"]),
      providerHealth: status(paymentProvider["providerHealth"]),
      activePaymentCount: exactInteger(paymentProvider["activePaymentCount"]),
      reconciliationBacklogCount: exactInteger(paymentProvider["reconciliationBacklogCount"]),
      reconciliationFailures24Hours: exactInteger(paymentProvider["reconciliationFailures24Hours"]),
      callbackVerificationFailures24Hours: exactInteger(
        paymentProvider["callbackVerificationFailures24Hours"],
      ),
      lastSuccessfulProviderObservationAt: nullableIsoDate(
        paymentProvider["lastSuccessfulProviderObservationAt"],
      ),
      lastInvoiceCreatedAt: nullableIsoDate(paymentProvider["lastInvoiceCreatedAt"]),
      lastVerifiedCallbackAt: nullableIsoDate(paymentProvider["lastVerifiedCallbackAt"]),
      interpretation: text(paymentProvider["interpretation"]),
    };
  } else if (paymentProvider["status"] === "UNAVAILABLE") {
    parsedPaymentProvider = {
      status: "UNAVAILABLE",
      source: paymentSource,
      observedAt: isoDate(paymentProvider["observedAt"]),
      detail: text(paymentProvider["detail"]),
    };
  } else {
    throw invalid();
  }
  return {
    schemaVersion: 1,
    generatedAt: isoDate(root["generatedAt"]),
    overall: { status: parsedOverallStatus, basis: text(overall["basis"]) },
    dependencies,
    outbox: parsedOutbox,
    paymentProvider: parsedPaymentProvider,
  };
}

export async function systemHealth(signal?: AbortSignal): Promise<SystemHealthSnapshot> {
  return parseSystemHealth(
    await adminClient.request("/api/v1/admin/system-health", {
      authenticated: true,
      signal,
    }),
  );
}
