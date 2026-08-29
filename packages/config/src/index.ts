/**
 * @propfirm/config
 * Shared configuration constants and environment validation helpers.
 */

export const CONFIG_DEFAULTS = {
  DEFAULT_TIMEZONE: "UTC",
  DEFAULT_LOCALE: "en-US",
  DEFAULT_CURRENCY: "USD",
  DEFAULT_PAGE_SIZE: 20,
  MAX_PAGE_SIZE: 100,
} as const;

export type AppEnvironment = "development" | "staging" | "production" | "test";

export interface BaseEnvironmentConfig {
  readonly NODE_ENV: AppEnvironment;
  readonly PORT: number;
  readonly DATABASE_URL: string;
  readonly REDIS_URL: string;
}
