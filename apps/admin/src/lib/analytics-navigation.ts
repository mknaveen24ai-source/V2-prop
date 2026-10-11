import type { AdminAnalytics, AdminAnalyticsGroup, AdminAnalyticsMetric } from "./insights-api";

export const analyticsGroupLabels: Readonly<Record<AdminAnalyticsGroup, string>> = {
  EXECUTIVE: "Executive",
  CHALLENGE: "Challenges",
  TRADING: "Trading",
  RISK: "Risk",
  AXIS: "Axis model",
  NEWS: "News rules",
  INVENTORY_BUNDLE: "Inventory & bundles",
  PAYMENT: "Payments",
  KYC: "KYC",
  FUNDED: "Funded",
  PAYOUT: "Payouts",
  COMPETITION: "Competitions",
  SUPPORT: "Support",
  ADMIN_SECURITY: "Admin security",
  OPERATIONS: "Operations",
};

const analyticsGroups = new Set<AdminAnalyticsGroup>(
  Object.keys(analyticsGroupLabels) as AdminAnalyticsGroup[],
);

const operationalModules = new Set([
  "/traders",
  "/accounts",
  "/payment-reviews",
  "/products",
  "/inventory",
  "/kyc",
  "/funded",
  "/payouts",
  "/competitions",
  "/audit",
  "/admin-users",
  "/governance",
  "/bundles",
  "/system-health",
]);

type AnalyticsWindow = Pick<AdminAnalytics["window"], "from" | "to">;

export function isAnalyticsGroup(value: string | null): value is AdminAnalyticsGroup {
  return value !== null && analyticsGroups.has(value as AdminAnalyticsGroup);
}

export function analyticsMetricPath(
  metric: Pick<AdminAnalyticsMetric, "group" | "id">,
  window: AnalyticsWindow,
): string {
  const query = new URLSearchParams({
    domain: metric.group,
    from: window.from,
    to: window.to,
  });
  return `/analytics/metrics/${encodeURIComponent(metric.id)}?${query.toString()}`;
}

export function analyticsLedgerPath(group: AdminAnalyticsGroup, window: AnalyticsWindow): string {
  const query = new URLSearchParams({ domain: group, from: window.from, to: window.to });
  return `/analytics?${query.toString()}`;
}

export function operationalAnalyticsTarget(drilldown: string | null): string | null {
  if (drilldown === null) return null;
  const base = drilldown.split(/[?#]/, 1)[0];
  return base !== undefined && operationalModules.has(base) ? drilldown : null;
}
