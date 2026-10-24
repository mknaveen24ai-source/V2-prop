import { scrubBreadcrumb, scrubEvent } from "./scrub.js";

/** What every deployed unit tells Sentry about itself. Each field comes from the environment. */
export interface ErrorTrackingEnvironment {
  /** Sentry DSN. Unset or blank turns error tracking off completely (no init, no network). */
  readonly dsn: string | undefined;
  /** Release identifier, normally the image tag (`APP_VERSION`). */
  readonly release: string | undefined;
  /** Deployment kind (`APP_ENV`): local, test, staging, production. */
  readonly environment: string | undefined;
  /** The deployable unit: api, engine, worker, web, admin, support, marketing. */
  readonly service: string;
}

export interface SentryClientOptions {
  readonly dsn: string;
  readonly release?: string;
  readonly environment?: string;
  readonly sendDefaultPii: false;
  readonly maxBreadcrumbs: number;
  readonly initialScope: { readonly tags: Readonly<Record<string, string>> };
  beforeSend<T extends object>(event: T): T | null;
  beforeBreadcrumb<T extends object>(breadcrumb: T): T | null;
}

const DSN_PATTERN = /^https?:\/\/[^\s/@]+@[^\s/]+\/[A-Za-z0-9_.-]+$/;

/** True only for a syntactically valid Sentry DSN (`https://<public key>@<host>/<project>`). */
export function isSentryDsn(value: string | undefined): value is string {
  return value !== undefined && DSN_PATTERN.test(value.trim());
}

/** The origin events are sent to (what a Content-Security-Policy `connect-src` must allow). */
export function sentryIngestOrigin(dsn: string): string {
  const url = new URL(dsn.trim());
  return `${url.protocol}//${url.host}`;
}

/** The options for `Sentry.init` in every unit, or `undefined` when error tracking is off.
 * PII is never sent: `sendDefaultPii` is false and every event and breadcrumb runs through the
 * shared scrubber. Performance tracing, replay and profiling stay off (no `tracesSampleRate`),
 * so the SDK adds no headers to application requests. */
export function buildSentryOptions(
  environment: ErrorTrackingEnvironment,
): SentryClientOptions | undefined {
  const dsn = environment.dsn?.trim();
  if (dsn === undefined || dsn === "") return undefined;
  if (!isSentryDsn(dsn)) return undefined;
  const release = environment.release?.trim();
  const deployment = environment.environment?.trim();
  return {
    dsn,
    ...(release === undefined || release === "" ? {} : { release }),
    ...(deployment === undefined || deployment === "" ? {} : { environment: deployment }),
    sendDefaultPii: false,
    maxBreadcrumbs: 30,
    initialScope: { tags: { service: environment.service } },
    beforeSend: <T extends object>(event: T): T | null => scrubEvent(event),
    beforeBreadcrumb: <T extends object>(breadcrumb: T): T | null => scrubBreadcrumb(breadcrumb),
  };
}
