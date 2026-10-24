// Browser-safe observability exports: usable by the SPAs and the servers. Node-only pieces
// (crash handlers, error reporter, metrics) live in ./node.ts (`@propfirm/shared/observability/node`).
export {
  REDACTED,
  isSensitiveKey,
  scrubBreadcrumb,
  scrubEvent,
  scrubString,
  scrubUrl,
  scrubValue,
} from "./scrub.js";
export type { ScrubOptions } from "./scrub.js";
export { buildSentryOptions, isSentryDsn, sentryIngestOrigin } from "./sentry-options.js";
export type { ErrorTrackingEnvironment, SentryClientOptions } from "./sentry-options.js";
