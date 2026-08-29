/**
 * @apps/web - Trader Portal Routes Skeleton
 */

export interface TraderRouteDefinition {
  readonly path: string;
  readonly title: string;
  readonly isProtected: true;
  readonly requiredRole: "TRADER";
}

export const TRADER_ROUTES: Record<string, TraderRouteDefinition> = {
  DASHBOARD: {
    path: "/portal/dashboard",
    title: "Trader Dashboard",
    isProtected: true,
    requiredRole: "TRADER",
  },
  TERMINAL: {
    path: "/portal/terminal",
    title: "Web Trading Terminal",
    isProtected: true,
    requiredRole: "TRADER",
  },
  ACCOUNTS: {
    path: "/portal/accounts",
    title: "Trading Accounts",
    isProtected: true,
    requiredRole: "TRADER",
  },
  CHALLENGE_PROGRESS: {
    path: "/portal/challenge-progress",
    title: "Evaluation Progress",
    isProtected: true,
    requiredRole: "TRADER",
  },
  ANALYTICS: {
    path: "/portal/analytics",
    title: "Performance Analytics",
    isProtected: true,
    requiredRole: "TRADER",
  },
  TRADE_HISTORY: {
    path: "/portal/trade-history",
    title: "Trade Journal & History",
    isProtected: true,
    requiredRole: "TRADER",
  },
  COMPETITIONS: {
    path: "/portal/competitions",
    title: "Trading Competitions",
    isProtected: true,
    requiredRole: "TRADER",
  },
  KYC: {
    path: "/portal/kyc",
    title: "Identity Verification (KYC)",
    isProtected: true,
    requiredRole: "TRADER",
  },
  PAYOUTS: {
    path: "/portal/payouts",
    title: "Profit Split & Payouts",
    isProtected: true,
    requiredRole: "TRADER",
  },
  CERTIFICATES: {
    path: "/portal/certificates",
    title: "Achievement Certificates",
    isProtected: true,
    requiredRole: "TRADER",
  },
  SUPPORT: {
    path: "/portal/support",
    title: "Support & Live Chat",
    isProtected: true,
    requiredRole: "TRADER",
  },
  SETTINGS: {
    path: "/portal/settings",
    title: "Account Settings",
    isProtected: true,
    requiredRole: "TRADER",
  },
} as const;
