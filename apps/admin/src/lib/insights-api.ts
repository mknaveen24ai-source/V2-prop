import { AdminApiError, adminClient } from "./api-client";

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new AdminApiError(200, "INVALID_RESPONSE", "Invalid insights response.");
  return value as Record<string, unknown>;
}
function string(value: unknown): string {
  if (typeof value !== "string")
    throw new AdminApiError(200, "INVALID_RESPONSE", "Invalid insights response.");
  return value;
}
function count(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new AdminApiError(200, "INVALID_RESPONSE", "Invalid insights response.");
  return value;
}
function percent(value: unknown): string | null {
  if (value === null) return null;
  return string(value);
}
function nullableString(value: unknown): string | null {
  return value === null ? null : string(value);
}

const SIGNED_DECIMAL = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;

function nullableDecimal(value: unknown): string | null {
  if (value === null) return null;
  const parsed = string(value);
  if (!SIGNED_DECIMAL.test(parsed))
    throw new AdminApiError(200, "INVALID_RESPONSE", "Invalid analytics response.");
  return parsed;
}

function decimal(value: unknown): string {
  const parsed = nullableDecimal(value);
  if (parsed === null)
    throw new AdminApiError(200, "INVALID_RESPONSE", "Invalid analytics response.");
  return parsed;
}

export interface AdminOverview {
  generatedAt: string;
  definitions: Record<string, string>;
  counts: Record<
    | "registeredTraders"
    | "activeTraders"
    | "activeChallenges"
    | "activeFunded"
    | "pendingChallengeReviews"
    | "kycQueue"
    | "fundedActivationPending"
    | "payoutQueue"
    | "manualPaymentReviews"
    | "paymentExceptions"
    | "activeReservations"
    | "expiredReservationsPendingRelease"
    | "inventorySoldOut"
    | "inventoryLowStock"
    | "outboxPending"
    | "outboxRetrying"
    | "breachesToday"
    | "paidOrders",
    number
  >;
  money: {
    currency: string;
    grossSettledSales: string;
    payoutRequestedGross: string;
    payoutPaidNet: string;
  };
}

const countKeys = [
  "registeredTraders",
  "activeTraders",
  "activeChallenges",
  "activeFunded",
  "pendingChallengeReviews",
  "kycQueue",
  "fundedActivationPending",
  "payoutQueue",
  "manualPaymentReviews",
  "paymentExceptions",
  "activeReservations",
  "expiredReservationsPendingRelease",
  "inventorySoldOut",
  "inventoryLowStock",
  "outboxPending",
  "outboxRetrying",
  "breachesToday",
  "paidOrders",
] as const;

function definitions(value: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(record(value))) result[key] = string(item);
  return result;
}

export async function adminOverview(signal?: AbortSignal): Promise<AdminOverview> {
  const response = record(
    await adminClient.request("/api/v1/admin/insights/overview", { authenticated: true, signal }),
  );
  const counts = record(response["counts"]);
  const parsedCounts = {} as AdminOverview["counts"];
  for (const key of countKeys) parsedCounts[key] = count(counts[key]);
  const money = record(response["money"]);
  return {
    generatedAt: string(response["generatedAt"]),
    definitions: definitions(response["definitions"]),
    counts: parsedCounts,
    money: {
      currency: string(money["currency"]),
      grossSettledSales: string(money["grossSettledSales"]),
      payoutRequestedGross: string(money["payoutRequestedGross"]),
      payoutPaidNet: string(money["payoutPaidNet"]),
    },
  };
}

export interface WeeklyTierInsight {
  id: string;
  modelCode: string;
  modelName: string;
  stepType: string;
  status: string;
  accountSize: string;
  basePrice: string;
  weeklyPrice: string;
  purchases: number;
  revenue: string;
  active: number;
  pending: number;
  passed: number;
  failed: number;
  expired: number;
  funded: number;
  passRate: string | null;
}
export interface WeeklyTierInsights {
  generatedAt: string;
  definitions: Record<string, string>;
  items: WeeklyTierInsight[];
}

export async function adminWeeklyTiers(signal?: AbortSignal): Promise<WeeklyTierInsights> {
  const response = record(
    await adminClient.request("/api/v1/admin/insights/weekly-tiers", {
      authenticated: true,
      signal,
    }),
  );
  const items = response["items"];
  if (!Array.isArray(items))
    throw new AdminApiError(200, "INVALID_RESPONSE", "Invalid weekly tier insights response.");
  return {
    generatedAt: string(response["generatedAt"]),
    definitions: definitions(response["definitions"]),
    items: items.map((item: unknown) => {
      const row = record(item);
      if (
        !(
          (row["modelCode"] === "PROP_VENTURAS_ONE_STEP" && row["stepType"] === "ONE_STEP") ||
          (row["modelCode"] === "PROP_VENTURAS_TWO_STEP" && row["stepType"] === "TWO_STEP")
        ) ||
        row["status"] !== "ACTIVE" ||
        !/^(10000|25000|50000|100000|200000)(?:\.0+)?$/.test(string(row["accountSize"]))
      ) {
        throw new AdminApiError(200, "INVALID_RESPONSE", "Invalid current weekly tier response.");
      }
      return {
        id: string(row["id"]),
        modelCode: string(row["modelCode"]),
        modelName: string(row["modelName"]),
        stepType: string(row["stepType"]),
        status: string(row["status"]),
        accountSize: string(row["accountSize"]),
        basePrice: string(row["basePrice"]),
        weeklyPrice: string(row["weeklyPrice"] ?? row["basePrice"]),
        purchases: count(row["purchases"]),
        revenue: string(row["revenue"]),
        active: count(row["active"]),
        pending: count(row["pending"]),
        passed: count(row["passed"]),
        failed: count(row["failed"]),
        expired: count(row["expired"]),
        funded: count(row["funded"]),
        passRate: percent(row["passRate"]),
      };
    }),
  };
}

export interface TraderJourney {
  limitPerSection: number;
  challenges: {
    id: string;
    modelName: string | null;
    accountSize: string;
    phase: number;
    status: string;
    createdAt: string;
    completedAt: string | null;
  }[];
  accounts: {
    id: string;
    publicAccountId: string;
    purpose: string;
    status: string;
    balance: string;
    equity: string;
    realizedPnl: string;
    openPositions: number;
    overallFloor: string | null;
    dailyFloor: string | null;
    riskCapturedAt: string | null;
  }[];
  orders: {
    id: string;
    publicOrderId: string;
    status: string;
    finalAmount: string;
    currency: string;
    quantity: number;
    createdAt: string;
  }[];
  kyc: {
    id: string;
    status: string;
    triggerType: string;
    createdAt: string;
    submittedAt: string | null;
    reviewedAt: string | null;
  }[];
  funded: {
    id: string;
    publicAccountId: string;
    status: string;
    size: string;
    activatedAt: string | null;
    inactivityDeadlineAt: string | null;
  }[];
  payouts: {
    id: string;
    publicPayoutId: string;
    status: string;
    requestedGross: string;
    traderNet: string | null;
    requestedAt: string;
    paidAt: string | null;
  }[];
  payments: {
    id: string;
    publicPaymentId: string;
    status: string;
    purpose: string;
    asset: string;
    createdAt: string;
  }[];
  breaches: {
    id: string;
    publicAccountId: string;
    ruleType: string;
    status: string;
    observedEquity: string;
    detectedAt: string;
  }[];
}

function rows<T>(value: unknown, parse: (value: Record<string, unknown>) => T): T[] {
  if (!Array.isArray(value))
    throw new AdminApiError(200, "INVALID_RESPONSE", "Invalid trader journey response.");
  return value.map((item: unknown) => parse(record(item)));
}

export async function traderJourney(id: string, signal?: AbortSignal): Promise<TraderJourney> {
  const response = record(
    await adminClient.request(`/api/v1/admin/users/${encodeURIComponent(id)}/journey`, {
      authenticated: true,
      signal,
    }),
  );
  return {
    limitPerSection: count(response["limitPerSection"]),
    challenges: rows(response["challenges"], (row) => ({
      id: string(row["id"]),
      modelName: nullableString(row["modelName"]),
      accountSize: string(row["accountSize"]),
      phase: count(row["phase"]),
      status: string(row["status"]),
      createdAt: string(row["createdAt"]),
      completedAt: nullableString(row["completedAt"]),
    })),
    accounts: rows(response["accounts"], (row) => ({
      id: string(row["id"]),
      publicAccountId: string(row["publicAccountId"]),
      purpose: string(row["purpose"]),
      status: string(row["status"]),
      balance: string(row["balance"]),
      equity: string(row["equity"]),
      realizedPnl: string(row["realizedPnl"]),
      openPositions: count(row["openPositions"]),
      overallFloor: nullableString(row["overallFloor"]),
      dailyFloor: nullableString(row["dailyFloor"]),
      riskCapturedAt: nullableString(row["riskCapturedAt"]),
    })),
    orders: rows(response["orders"], (row) => ({
      id: string(row["id"]),
      publicOrderId: string(row["publicOrderId"]),
      status: string(row["status"]),
      finalAmount: string(row["finalAmount"]),
      currency: string(row["currency"]),
      quantity: count(row["quantity"]),
      createdAt: string(row["createdAt"]),
    })),
    kyc: rows(response["kyc"], (row) => ({
      id: string(row["id"]),
      status: string(row["status"]),
      triggerType: string(row["triggerType"]),
      createdAt: string(row["createdAt"]),
      submittedAt: nullableString(row["submittedAt"]),
      reviewedAt: nullableString(row["reviewedAt"]),
    })),
    funded: rows(response["funded"], (row) => ({
      id: string(row["id"]),
      publicAccountId: string(row["publicAccountId"]),
      status: string(row["status"]),
      size: string(row["size"]),
      activatedAt: nullableString(row["activatedAt"]),
      inactivityDeadlineAt: nullableString(row["inactivityDeadlineAt"]),
    })),
    payouts: rows(response["payouts"], (row) => ({
      id: string(row["id"]),
      publicPayoutId: string(row["publicPayoutId"]),
      status: string(row["status"]),
      requestedGross: string(row["requestedGross"]),
      traderNet: nullableString(row["traderNet"]),
      requestedAt: string(row["requestedAt"]),
      paidAt: nullableString(row["paidAt"]),
    })),
    payments: rows(response["payments"], (row) => ({
      id: string(row["id"]),
      publicPaymentId: string(row["publicPaymentId"]),
      status: string(row["status"]),
      purpose: string(row["purpose"]),
      asset: string(row["asset"]),
      createdAt: string(row["createdAt"]),
    })),
    breaches: rows(response["breaches"], (row) => ({
      id: string(row["id"]),
      publicAccountId: string(row["publicAccountId"]),
      ruleType: string(row["ruleType"]),
      status: string(row["status"]),
      observedEquity: string(row["observedEquity"]),
      detectedAt: string(row["detectedAt"]),
    })),
  };
}

export type AdminAnalyticsGroup =
  | "EXECUTIVE"
  | "CHALLENGE"
  | "TRADING"
  | "RISK"
  | "NEWS"
  | "INVENTORY_BUNDLE"
  | "PAYMENT"
  | "KYC"
  | "FUNDED"
  | "PAYOUT"
  | "COMPETITION"
  | "SUPPORT"
  | "ADMIN_SECURITY"
  | "OPERATIONS";

export type AdminMetricUnit = "COUNT" | "USD" | "PERCENT" | "RATIO" | "SECONDS" | "UNITS";
export type AdminMetricStatus = "AVAILABLE" | "NO_DATA" | "NOT_APPLICABLE";

export interface AdminAnalyticsMetric {
  id: string;
  group: AdminAnalyticsGroup;
  name: string;
  businessQuestion: string;
  unit: AdminMetricUnit;
  formula: string;
  source: string;
  dateBasis: string;
  timezone: "UTC";
  filters: string[];
  exclusions: string;
  freshness: "LIVE_QUERY";
  drilldown: string | null;
  permission: "ANALYTICS_READ";
  emptyBehavior: string;
  nullStatus: "NO_DATA" | "NOT_APPLICABLE";
  value: string | null;
  status: AdminMetricStatus;
}

export interface AdminAnalytics {
  generatedAt: string;
  dataAsOf: string;
  timezone: "UTC";
  window: {
    from: string;
    to: string;
    fromInclusive: string;
    toExclusive: string;
  };
  metricCount: number;
  groups: { id: AdminAnalyticsGroup; metrics: AdminAnalyticsMetric[] }[];
  series: {
    daily: {
      date: string;
      grossSettledSales: string;
      netClosedPnl: string;
      riskBreaches: string;
    }[];
  };
  breakdowns: {
    salesByAccountSize: { accountSize: string | null; sales: string; revenue: string }[];
    tradingBySymbol: {
      symbol: string;
      closedTrades: string;
      netClosedPnl: string;
      winRate: string | null;
    }[];
  };
}

const analyticsGroups = new Set<AdminAnalyticsGroup>([
  "EXECUTIVE",
  "CHALLENGE",
  "TRADING",
  "RISK",
  "NEWS",
  "INVENTORY_BUNDLE",
  "PAYMENT",
  "KYC",
  "FUNDED",
  "PAYOUT",
  "COMPETITION",
  "SUPPORT",
  "ADMIN_SECURITY",
  "OPERATIONS",
]);
const analyticsUnits = new Set<AdminMetricUnit>([
  "COUNT",
  "USD",
  "PERCENT",
  "RATIO",
  "SECONDS",
  "UNITS",
]);
const analyticsStatuses = new Set<AdminMetricStatus>(["AVAILABLE", "NO_DATA", "NOT_APPLICABLE"]);

function literal<T extends string>(value: unknown, values: ReadonlySet<T>): T {
  const parsed = string(value);
  if (!values.has(parsed as T))
    throw new AdminApiError(200, "INVALID_RESPONSE", "Invalid analytics response.");
  return parsed as T;
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value))
    throw new AdminApiError(200, "INVALID_RESPONSE", "Invalid analytics response.");
  return value.map(string);
}

function parseMetric(value: unknown, expectedGroup: AdminAnalyticsGroup): AdminAnalyticsMetric {
  const item = record(value);
  const group = literal(item["group"], analyticsGroups);
  if (group !== expectedGroup)
    throw new AdminApiError(200, "INVALID_RESPONSE", "Invalid analytics response.");
  const nullStatus = literal(item["nullStatus"], new Set(["NO_DATA", "NOT_APPLICABLE"] as const));
  return {
    id: string(item["id"]),
    group,
    name: string(item["name"]),
    businessQuestion: string(item["businessQuestion"]),
    unit: literal(item["unit"], analyticsUnits),
    formula: string(item["formula"]),
    source: string(item["source"]),
    dateBasis: string(item["dateBasis"]),
    timezone: literal(item["timezone"], new Set(["UTC"] as const)),
    filters: stringArray(item["filters"]),
    exclusions: string(item["exclusions"]),
    freshness: literal(item["freshness"], new Set(["LIVE_QUERY"] as const)),
    drilldown: nullableString(item["drilldown"]),
    permission: literal(item["permission"], new Set(["ANALYTICS_READ"] as const)),
    emptyBehavior: string(item["emptyBehavior"]),
    nullStatus,
    value: nullableDecimal(item["value"]),
    status: literal(item["status"], analyticsStatuses),
  };
}

export function parseAdminAnalytics(value: unknown): AdminAnalytics {
  const response = record(value);
  const window = record(response["window"]);
  const series = record(response["series"]);
  const breakdowns = record(response["breakdowns"]);
  const daily = series["daily"];
  const symbols = breakdowns["tradingBySymbol"];
  const rawGroups = response["groups"];
  if (!Array.isArray(rawGroups) || !Array.isArray(daily) || !Array.isArray(symbols))
    throw new AdminApiError(200, "INVALID_RESPONSE", "Invalid analytics response.");
  const groups = rawGroups.map((value: unknown) => {
    const group = record(value);
    const id = literal(group["id"], analyticsGroups);
    const metrics = group["metrics"];
    if (!Array.isArray(metrics))
      throw new AdminApiError(200, "INVALID_RESPONSE", "Invalid analytics response.");
    return { id, metrics: metrics.map((metric) => parseMetric(metric, id)) };
  });
  const metricCount = count(response["metricCount"]);
  if (metricCount !== groups.reduce((total, group) => total + group.metrics.length, 0))
    throw new AdminApiError(200, "INVALID_RESPONSE", "Invalid analytics response.");
  return {
    generatedAt: string(response["generatedAt"]),
    dataAsOf: string(response["dataAsOf"]),
    timezone: literal(response["timezone"], new Set(["UTC"] as const)),
    window: {
      from: string(window["from"]),
      to: string(window["to"]),
      fromInclusive: string(window["fromInclusive"]),
      toExclusive: string(window["toExclusive"]),
    },
    metricCount,
    groups,
    series: {
      daily: daily.map((value: unknown) => {
        const row = record(value);
        return {
          date: string(row["date"]),
          grossSettledSales: decimal(row["grossSettledSales"]),
          netClosedPnl: decimal(row["netClosedPnl"]),
          riskBreaches: decimal(row["riskBreaches"]),
        };
      }),
    },
    breakdowns: {
      salesByAccountSize: (Array.isArray(breakdowns["salesByAccountSize"])
        ? breakdowns["salesByAccountSize"]
        : []
      ).map((value: unknown) => {
        const row = record(value);
        return {
          accountSize: row["accountSize"] === null ? null : decimal(row["accountSize"]),
          sales: decimal(row["sales"]),
          revenue: decimal(row["revenue"]),
        };
      }),
      tradingBySymbol: symbols.map((value: unknown) => {
        const row = record(value);
        return {
          symbol: string(row["symbol"]),
          closedTrades: decimal(row["closedTrades"]),
          netClosedPnl: decimal(row["netClosedPnl"]),
          winRate: nullableDecimal(row["winRate"]),
        };
      }),
    },
  };
}

export async function adminAnalytics(
  filters: { readonly from?: string; readonly to?: string } = {},
  signal?: AbortSignal,
): Promise<AdminAnalytics> {
  const query = new URLSearchParams();
  if (filters.from !== undefined) query.set("from", filters.from);
  if (filters.to !== undefined) query.set("to", filters.to);
  const suffix = query.size === 0 ? "" : `?${query.toString()}`;
  return parseAdminAnalytics(
    await adminClient.request(`/api/v1/admin/insights/analytics${suffix}`, {
      authenticated: true,
      signal,
    }),
  );
}

function csvCell(value: string): string {
  const formulaLike = /^\s*[=+\-@]/.test(value) || /^[\t\r\n]/.test(value);
  const spreadsheetSafe = formulaLike && !SIGNED_DECIMAL.test(value) ? `'${value}` : value;
  return `"${spreadsheetSafe.replaceAll('"', '""')}"`;
}

export function adminAnalyticsCsv(analytics: AdminAnalytics): string {
  const headings = [
    "Domain",
    "Metric ID",
    "Name",
    "Exact value",
    "Status",
    "Unit",
    "Formula",
    "Source",
    "Date basis",
    "Timezone",
    "Filters",
    "Exclusions",
    "Empty behavior",
    "Generated at",
  ];
  const rows = analytics.groups.flatMap((group) =>
    group.metrics.map((metric) => [
      group.id,
      metric.id,
      metric.name,
      metric.value ?? "",
      metric.status,
      metric.unit,
      metric.formula,
      metric.source,
      metric.dateBasis,
      metric.timezone,
      metric.filters.join(";"),
      metric.exclusions,
      metric.emptyBehavior,
      analytics.generatedAt,
    ]),
  );
  return [headings, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
}
