/**
 * @propfirm/shared - System Constants & Enum-like Values
 */

export const STAFF_ROLES = {
  SUPER_ADMIN: "SUPER_ADMIN",
  SUPPORT_SUPERVISOR: "SUPPORT_SUPERVISOR",
  SUPPORT_AGENT: "SUPPORT_AGENT",
} as const;

export type StaffRole = (typeof STAFF_ROLES)[keyof typeof STAFF_ROLES];

export const USER_ROLES = {
  TRADER: "TRADER",
} as const;

export type UserRole = (typeof USER_ROLES)[keyof typeof USER_ROLES];

export const ACCOUNT_STATUS = {
  PENDING: "PENDING",
  ACTIVE: "ACTIVE",
  BREACHED: "BREACHED",
  PASSED: "PASSED",
  PAUSED: "PAUSED",
  TERMINATED: "TERMINATED",
} as const;

export type AccountStatus =
  (typeof ACCOUNT_STATUS)[keyof typeof ACCOUNT_STATUS];

export const CHALLENGE_PHASE = {
  PHASE_1: "PHASE_1",
  PHASE_2: "PHASE_2",
  FUNDED: "FUNDED",
} as const;

export type ChallengePhase =
  (typeof CHALLENGE_PHASE)[keyof typeof CHALLENGE_PHASE];

export const ORDER_SIDE = {
  BUY: "BUY",
  SELL: "SELL",
} as const;

export type OrderSide = (typeof ORDER_SIDE)[keyof typeof ORDER_SIDE];

export const ORDER_TYPE = {
  MARKET: "MARKET",
  LIMIT: "LIMIT",
  STOP: "STOP",
} as const;

export type OrderType = (typeof ORDER_TYPE)[keyof typeof ORDER_TYPE];

export const POSITION_STATUS = {
  OPEN: "OPEN",
  CLOSED: "CLOSED",
  LIQUIDATED: "LIQUIDATED",
} as const;

export type PositionStatus =
  (typeof POSITION_STATUS)[keyof typeof POSITION_STATUS];
