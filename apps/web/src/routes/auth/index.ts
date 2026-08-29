/**
 * @apps/web - Authentication Routes Skeleton
 */

export interface AuthRouteDefinition {
  readonly path: string;
  readonly title: string;
  readonly isProtected: false;
}

export const AUTH_ROUTES: Record<string, AuthRouteDefinition> = {
  LOGIN: { path: "/login", title: "Trader Login", isProtected: false },
  REGISTER: {
    path: "/register",
    title: "Create Trader Account",
    isProtected: false,
  },
  VERIFY_EMAIL: {
    path: "/verify-email",
    title: "Verify Email Address",
    isProtected: false,
  },
  VERIFY_2FA: {
    path: "/verify-2fa",
    title: "Two-Factor Authentication",
    isProtected: false,
  },
  FORGOT_PASSWORD: {
    path: "/forgot-password",
    title: "Forgot Password",
    isProtected: false,
  },
  RESET_PASSWORD: {
    path: "/reset-password",
    title: "Reset Password",
    isProtected: false,
  },
} as const;
