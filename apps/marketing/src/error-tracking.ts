import type * as Sentry from "@sentry/browser";
import { buildSentryOptions } from "@propfirm/shared/observability";

type BrowserSdk = typeof Sentry;

let sdk: BrowserSdk | undefined;

function setting(name: string): string | undefined {
  const value: unknown = import.meta.env[name];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/**
 * O-01: browser error tracking. Compiled in only through the build-time public variables
 * `NEXT_PUBLIC_SENTRY_DSN` (+ `_ENVIRONMENT`, `_RELEASE`). Without a DSN nothing is loaded, nothing
 * is initialised and no request is made. Every event and breadcrumb goes through the shared PII
 * scrubber and `sendDefaultPii` is false.
 */
export function initErrorTracking(): void {
  const options = buildSentryOptions({
    dsn: setting("NEXT_PUBLIC_SENTRY_DSN"),
    release: setting("NEXT_PUBLIC_SENTRY_RELEASE"),
    environment: setting("NEXT_PUBLIC_SENTRY_ENVIRONMENT"),
    service: "marketing",
  });
  if (options === undefined) return;
  void import("@sentry/browser").then(
    (loaded) => {
      loaded.init(options);
      sdk = loaded;
    },
    () => undefined,
  );
}

/** Reports a caught render/runtime error (no-op until the SDK has loaded, or without a DSN). */
export function reportBrowserError(error: unknown): void {
  try {
    sdk?.captureException(error);
  } catch {
    // Reporting must never throw into the failing code path.
  }
}
