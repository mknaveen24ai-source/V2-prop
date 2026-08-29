/**
 * @apps/support - Support Agent Portal Routes Skeleton
 */

export interface SupportRouteDefinition {
  readonly path: string;
  readonly title: string;
  readonly isProtected: boolean;
  readonly allowedRoles: readonly ("SUPPORT_AGENT" | "SUPPORT_SUPERVISOR")[];
}

export const SUPPORT_ROUTES: Record<string, SupportRouteDefinition> = {
  LOGIN: {
    path: "/support/login",
    title: "Support Staff Login",
    isProtected: false,
    allowedRoles: ["SUPPORT_AGENT", "SUPPORT_SUPERVISOR"],
  },
  WORKSPACE: {
    path: "/support/workspace",
    title: "Agent Workspace",
    isProtected: true,
    allowedRoles: ["SUPPORT_AGENT", "SUPPORT_SUPERVISOR"],
  },
  UNASSIGNED: {
    path: "/support/unassigned",
    title: "Unassigned Conversations Queue",
    isProtected: true,
    allowedRoles: ["SUPPORT_AGENT", "SUPPORT_SUPERVISOR"],
  },
  MY_CONVERSATIONS: {
    path: "/support/my-conversations",
    title: "My Active Conversations",
    isProtected: true,
    allowedRoles: ["SUPPORT_AGENT", "SUPPORT_SUPERVISOR"],
  },
  TEAM_CONVERSATIONS: {
    path: "/support/team-conversations",
    title: "Team Queue",
    isProtected: true,
    allowedRoles: ["SUPPORT_SUPERVISOR"],
  },
  LIVE_CHAT: {
    path: "/support/live-chat",
    title: "Realtime Support Chat",
    isProtected: true,
    allowedRoles: ["SUPPORT_AGENT", "SUPPORT_SUPERVISOR"],
  },
  TICKETS: {
    path: "/support/tickets",
    title: "Support Tickets & SLA",
    isProtected: true,
    allowedRoles: ["SUPPORT_AGENT", "SUPPORT_SUPERVISOR"],
  },
  ESCALATED: {
    path: "/support/escalated",
    title: "Escalated Issues",
    isProtected: true,
    allowedRoles: ["SUPPORT_AGENT", "SUPPORT_SUPERVISOR"],
  },
  RESOLVED: {
    path: "/support/resolved",
    title: "Resolved History",
    isProtected: true,
    allowedRoles: ["SUPPORT_AGENT", "SUPPORT_SUPERVISOR"],
  },
  ANALYTICS: {
    path: "/support/analytics",
    title: "Support Performance & CSAT",
    isProtected: true,
    allowedRoles: ["SUPPORT_SUPERVISOR"],
  },
  PROFILE: {
    path: "/support/profile",
    title: "Agent Profile & Availability",
    isProtected: true,
    allowedRoles: ["SUPPORT_AGENT", "SUPPORT_SUPERVISOR"],
  },
} as const;
