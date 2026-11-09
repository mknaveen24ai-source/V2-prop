import { adminClient, AdminApiError } from "./api-client";

export type SystemHealthStatus = "HEALTHY" | "DEGRADED" | "UNAVAILABLE" | "UNKNOWN";

export interface SystemDependencyCheck {
  id: "api" | "database" | "engine" | "outbox-publisher" | "payment-provider";
  label: string;
  status: SystemHealthStatus;
  critical: boolean;
  observedAt: string;
  latencyMilliseconds: number | null;
  source: string;
  detail: string;
  phase: string | null;
}

export const PAYMENT_HEALTH_SOURCE =
  "payments + payment_events + payment_provider_invoices + payment_reconciliation_attempts + payment_provider_inbox + security_events" as const;
export const PAYMENT_INBOX_STATES = [
  "PENDING",
  "PROCESSING",
  "COMPLETED",
  "UNBOUND",
  "FAILED_REVIEW",
] as const;
export type PaymentInboxState = (typeof PAYMENT_INBOX_STATES)[number];
export const PAYMENT_IPN_PROFILES = [
  "SORTED_RECURSIVE_JS_NUMBERS",
  "SORTED_RECURSIVE_RAW_TOKENS",
  "SORTED_TOP_LEVEL_JS_NUMBERS",
] as const;
export type PaymentIpnProfile = (typeof PAYMENT_IPN_PROFILES)[number];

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
        source: typeof PAYMENT_HEALTH_SOURCE;
        observedAt: string;
        activeProvider: "NOWPAYMENTS" | "MOCK";
        configurationValid: boolean;
        providerHealth: SystemHealthStatus;
        createEnabled: boolean;
        signatureProfileState: "PINNED" | "NOT_CONFIGURED";
        pinnedSignatureProfile: PaymentIpnProfile | null;
        listingCredentialsConfigured: boolean;
        activePaymentCount: string;
        reconciliationBacklogCount: string;
        reconciliationFailures24Hours: string;
        ipnSignatureFailures24Hours: string;
        inbox: { state: PaymentInboxState; count: string; oldestAgeSeconds: string | null }[];
        unboundCount: string;
        failedReviewCount: string;
        ipnMatchesByProfile: { profile: PaymentIpnProfile; count: string }[];
        maximumConsecutiveFailures: number;
        maxConsecutiveFailuresObserved: string;
        lastSuccessAgeSeconds: string | null;
        merchantCoinCheck: { state: "NOT_REPORTED"; detail: string };
        retiredProviderOpenPaymentCount: string;
        lastSuccessfulProviderObservationAt: string | null;
        lastInvoiceCreatedAt: string | null;
        lastVerifiedCallbackAt: string | null;
        interpretation: string;
      }
    | {
        status: "UNAVAILABLE";
        source: typeof PAYMENT_HEALTH_SOURCE;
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

function enumeration<const T extends readonly string[]>(value: unknown, allowed: T): T[number] {
  const found = allowed.find((candidate) => candidate === value);
  if (found === undefined) throw invalid();
  return found;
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
    value !== "payment-provider"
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
  if (paymentProvider["source"] !== PAYMENT_HEALTH_SOURCE) throw invalid();
  if (paymentProvider["status"] === "OBSERVED") {
    const activeProvider = paymentProvider["activeProvider"];
    if (activeProvider !== "NOWPAYMENTS" && activeProvider !== "MOCK") throw invalid();
    const signatureProfileState = paymentProvider["signatureProfileState"];
    if (signatureProfileState !== "PINNED" && signatureProfileState !== "NOT_CONFIGURED") {
      throw invalid();
    }
    const pinned =
      paymentProvider["pinnedSignatureProfile"] === null
        ? null
        : enumeration(paymentProvider["pinnedSignatureProfile"], PAYMENT_IPN_PROFILES);
    if ((signatureProfileState === "PINNED") !== (pinned !== null)) throw invalid();
    if (!Array.isArray(paymentProvider["inbox"])) throw invalid();
    if (!Array.isArray(paymentProvider["ipnMatchesByProfile"])) throw invalid();
    const maximum = paymentProvider["maximumConsecutiveFailures"];
    if (typeof maximum !== "number" || !Number.isSafeInteger(maximum) || maximum < 1) {
      throw invalid();
    }
    const coin = record(paymentProvider["merchantCoinCheck"]);
    if (coin["state"] !== "NOT_REPORTED") throw invalid();
    parsedPaymentProvider = {
      status: "OBSERVED",
      source: PAYMENT_HEALTH_SOURCE,
      observedAt: isoDate(paymentProvider["observedAt"]),
      activeProvider,
      configurationValid: boolean(paymentProvider["configurationValid"]),
      providerHealth: status(paymentProvider["providerHealth"]),
      createEnabled: boolean(paymentProvider["createEnabled"]),
      signatureProfileState,
      pinnedSignatureProfile: pinned,
      listingCredentialsConfigured: boolean(paymentProvider["listingCredentialsConfigured"]),
      activePaymentCount: exactInteger(paymentProvider["activePaymentCount"]),
      reconciliationBacklogCount: exactInteger(paymentProvider["reconciliationBacklogCount"]),
      reconciliationFailures24Hours: exactInteger(paymentProvider["reconciliationFailures24Hours"]),
      ipnSignatureFailures24Hours: exactInteger(paymentProvider["ipnSignatureFailures24Hours"]),
      inbox: paymentProvider["inbox"].map((item) => {
        const row = record(item);
        return {
          state: enumeration(row["state"], PAYMENT_INBOX_STATES),
          count: exactInteger(row["count"]),
          oldestAgeSeconds:
            row["oldestAgeSeconds"] === null ? null : exactDecimal(row["oldestAgeSeconds"]),
        };
      }),
      unboundCount: exactInteger(paymentProvider["unboundCount"]),
      failedReviewCount: exactInteger(paymentProvider["failedReviewCount"]),
      ipnMatchesByProfile: paymentProvider["ipnMatchesByProfile"].map((item) => {
        const row = record(item);
        return {
          profile: enumeration(row["profile"], PAYMENT_IPN_PROFILES),
          count: exactInteger(row["count"]),
        };
      }),
      maximumConsecutiveFailures: maximum,
      maxConsecutiveFailuresObserved: exactInteger(
        paymentProvider["maxConsecutiveFailuresObserved"],
      ),
      lastSuccessAgeSeconds:
        paymentProvider["lastSuccessAgeSeconds"] === null
          ? null
          : exactDecimal(paymentProvider["lastSuccessAgeSeconds"]),
      merchantCoinCheck: { state: "NOT_REPORTED", detail: text(coin["detail"]) },
      retiredProviderOpenPaymentCount: exactInteger(
        paymentProvider["retiredProviderOpenPaymentCount"],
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
      source: PAYMENT_HEALTH_SOURCE,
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
