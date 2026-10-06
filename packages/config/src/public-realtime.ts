import { z } from "zod";
import { ConfigurationError } from "./environment.js";
import type { RawEnvironment } from "./raw-environment.js";

const realtimeUrlSchema = z
  .string()
  .trim()
  .superRefine((value, context) => {
    if (value === "") return;
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      context.addIssue({ code: "custom", message: "Realtime URL must be absolute" });
      return;
    }
    if (url.protocol !== "ws:" && url.protocol !== "wss:") {
      context.addIssue({ code: "custom", message: "Realtime URL must use WS or WSS" });
    }
    if (
      url.username !== "" ||
      url.password !== "" ||
      url.search !== "" ||
      url.hash !== "" ||
      url.pathname !== "/realtime"
    ) {
      context.addIssue({
        code: "custom",
        message: "Realtime URL must be a credential-free /realtime URL",
      });
    }
  });

export const publicRealtimeSchema = z.object({
  NEXT_PUBLIC_REALTIME_URL: realtimeUrlSchema.default(""),
  NEXT_PUBLIC_MARKET_DATA_STALE_FOREX_MS: z.coerce
    .number()
    .int()
    .positive()
    .max(2_147_483_647)
    .default(30_000),
  NEXT_PUBLIC_MARKET_DATA_STALE_METAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .max(2_147_483_647)
    .default(30_000),
  NEXT_PUBLIC_MARKET_DATA_STALE_INDEX_MS: z.coerce
    .number()
    .int()
    .positive()
    .max(2_147_483_647)
    .default(30_000),
});

export function loadPublicRealtimeConfig(environment: RawEnvironment) {
  const result = publicRealtimeSchema.safeParse(environment);
  if (!result.success) throw new ConfigurationError("web realtime", result.error.issues);
  const parsed = result.data;
  if (
    (environment["APP_ENV"] === "production" || environment["APP_ENV"] === "staging") &&
    parsed.NEXT_PUBLIC_REALTIME_URL.startsWith("ws:")
  ) {
    throw new Error("NEXT_PUBLIC_REALTIME_URL must use WSS outside local/test");
  }
  return Object.freeze({
    url: parsed.NEXT_PUBLIC_REALTIME_URL,
    staleMilliseconds: Object.freeze({
      FOREX: parsed.NEXT_PUBLIC_MARKET_DATA_STALE_FOREX_MS,
      METAL: parsed.NEXT_PUBLIC_MARKET_DATA_STALE_METAL_MS,
      INDEX: parsed.NEXT_PUBLIC_MARKET_DATA_STALE_INDEX_MS,
    }),
  });
}
