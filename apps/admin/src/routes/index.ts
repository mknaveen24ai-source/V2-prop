/**
 * @apps/admin - Admin Portal Routes Skeleton
 */

export interface AdminRouteDefinition {
  readonly path: string;
  readonly title: string;
  readonly isProtected: boolean;
  readonly requiredRole: "SUPER_ADMIN";
}

export const ADMIN_ROUTES: Record<string, AdminRouteDefinition> = {
  LOGIN: {
    path: "/admin/login",
    title: "Super Admin Login",
    isProtected: false,
    requiredRole: "SUPER_ADMIN",
  },
  DASHBOARD: {
    path: "/admin/dashboard",
    title: "Platform Executive Overview",
    isProtected: true,
    requiredRole: "SUPER_ADMIN",
  },
  COMMAND_CENTER: {
    path: "/admin/command-center",
    title: "Realtime Command Center",
    isProtected: true,
    requiredRole: "SUPER_ADMIN",
  },
  USERS: {
    path: "/admin/users",
    title: "Trader Management",
    isProtected: true,
    requiredRole: "SUPER_ADMIN",
  },
  ACCOUNTS: {
    path: "/admin/accounts",
    title: "Trading Accounts",
    isProtected: true,
    requiredRole: "SUPER_ADMIN",
  },
  TRADES: {
    path: "/admin/trades",
    title: "Global Trades Inspection",
    isProtected: true,
    requiredRole: "SUPER_ADMIN",
  },
  RISK: {
    path: "/admin/risk",
    title: "Risk Monitoring & Violations",
    isProtected: true,
    requiredRole: "SUPER_ADMIN",
  },
  CHALLENGES: {
    path: "/admin/challenges",
    title: "Challenge Configuration & Progress",
    isProtected: true,
    requiredRole: "SUPER_ADMIN",
  },
  KYC: {
    path: "/admin/kyc",
    title: "KYC Verification Approvals",
    isProtected: true,
    requiredRole: "SUPER_ADMIN",
  },
  PAYMENTS: {
    path: "/admin/payments",
    title: "Incoming Transactions",
    isProtected: true,
    requiredRole: "SUPER_ADMIN",
  },
  PAYOUTS: {
    path: "/admin/payouts",
    title: "Payout Requests & Approvals",
    isProtected: true,
    requiredRole: "SUPER_ADMIN",
  },
  FINANCE: {
    path: "/admin/finance",
    title: "Financial Ledger & Reconciliation",
    isProtected: true,
    requiredRole: "SUPER_ADMIN",
  },
  COMPETITIONS: {
    path: "/admin/competitions",
    title: "Competitions Management",
    isProtected: true,
    requiredRole: "SUPER_ADMIN",
  },
  ANALYTICS: {
    path: "/admin/analytics",
    title: "Platform-wide Analytics",
    isProtected: true,
    requiredRole: "SUPER_ADMIN",
  },
  SUPPORT_MANAGEMENT: {
    path: "/admin/support-management",
    title: "Support Operations Oversight",
    isProtected: true,
    requiredRole: "SUPER_ADMIN",
  },
  SUPPORT_AGENTS: {
    path: "/admin/support-agents",
    title: "Support Staff & Agent Roster",
    isProtected: true,
    requiredRole: "SUPER_ADMIN",
  },
  CERTIFICATES: {
    path: "/admin/certificates",
    title: "Certificates Management",
    isProtected: true,
    requiredRole: "SUPER_ADMIN",
  },
  TRANSPARENCY: {
    path: "/admin/transparency",
    title: "Public Transparency Reports",
    isProtected: true,
    requiredRole: "SUPER_ADMIN",
  },
  AUDIT_LOGS: {
    path: "/admin/audit-logs",
    title: "Security Audit Trail",
    isProtected: true,
    requiredRole: "SUPER_ADMIN",
  },
  SYSTEM: {
    path: "/admin/system",
    title: "System Health & Engine Services",
    isProtected: true,
    requiredRole: "SUPER_ADMIN",
  },
  SETTINGS: {
    path: "/admin/settings",
    title: "Global Platform Configuration",
    isProtected: true,
    requiredRole: "SUPER_ADMIN",
  },
} as const;
