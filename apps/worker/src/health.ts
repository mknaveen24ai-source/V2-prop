import type { ServerResponse } from "node:http";
import type { DatabaseClient } from "@propfirm/database";
import type { LoopHealthEntry } from "./loop-health.js";

/** R-05: the heartbeat the Worker's operational reporter writes every 15 s. */
export const WORKER_HEARTBEAT_NAME = "WORKER_PROCESS";

export type WorkerHealthReason =
  | "HEARTBEAT_STALE"
  | "HEARTBEAT_MISSING"
  | "DATABASE_UNAVAILABLE"
  | "AUTHORITY_GENERATION_MISMATCH"
  | "JOB_LOOP_STALE";

/** The last owner-generation observation of the Worker's watchdog (reported only when wired). */
export type WorkerAuthorityState = "LIVE" | "MISMATCH" | "UNKNOWN";

export interface WorkerHealthBody {
  readonly status: "ok" | "unhealthy";
  readonly reason?: WorkerHealthReason;
  readonly heartbeat: Readonly<{
    name: typeof WORKER_HEARTBEAT_NAME;
    ageSeconds: number | null;
    maxAgeSeconds: number;
  }>;
  readonly database: "up" | "down";
  /** Present only when the Worker wires the generation watchdog. */
  readonly authority?: WorkerAuthorityState;
  /** R-09: this replica's id (present when wired). */
  readonly instanceId?: string;
  /** R-09: each registered job loop's age since its last tick (present when wired). */
  readonly loops?: readonly LoopHealthEntry[];
  /** R-09: names of the loops past their limit (present only when unhealthy for that reason). */
  readonly staleLoops?: readonly string[];
}

export interface WorkerHealthDependencies {
  /** Age in seconds of the WORKER_PROCESS heartbeat row, `null` when there is none; rejects when
   * the database cannot be read. */
  readonly readHeartbeatAgeSeconds: () => Promise<number | null>;
  readonly maxHeartbeatAgeSeconds: number;
  /** Phase 9: the watchdog's last observation; anything but LIVE makes the Worker unhealthy. */
  readonly readAuthorityState?: () => WorkerAuthorityState;
  /** R-09: the replica's id, reported in the payload. */
  readonly instanceId?: string;
  /** R-09: the job-loop snapshot; any stale loop makes this replica unhealthy. */
  readonly readLoops?: () => readonly LoopHealthEntry[];
}

/** Healthy only while the database answers and the heartbeat row is fresh: a worker that is up
 * but wedged (or cannot reach its database) must be reported, not just a live process. */
export async function checkWorkerHealth(
  dependencies: WorkerHealthDependencies,
): Promise<{ readonly httpStatus: 200 | 503; readonly body: WorkerHealthBody }> {
  const heartbeat = await checkHeartbeat(dependencies);
  const authority = dependencies.readAuthorityState?.();
  // Precedence: an authority mismatch is reported over a stale loop (it is the more urgent fact).
  const authorityChecked =
    authority !== undefined && authority !== "LIVE" && heartbeat.httpStatus === 200
      ? {
          httpStatus: 503 as const,
          body: {
            ...heartbeat.body,
            status: "unhealthy" as const,
            reason: "AUTHORITY_GENERATION_MISMATCH" as const,
          },
        }
      : heartbeat;
  const result = withLoops(authorityChecked, dependencies);
  if (authority === undefined) return result;
  return { httpStatus: result.httpStatus, body: { ...result.body, authority } };
}

function withLoops(
  result: { readonly httpStatus: 200 | 503; readonly body: WorkerHealthBody },
  dependencies: WorkerHealthDependencies,
): { readonly httpStatus: 200 | 503; readonly body: WorkerHealthBody } {
  const loops = dependencies.readLoops?.();
  const body: WorkerHealthBody = {
    ...result.body,
    ...(dependencies.instanceId === undefined ? {} : { instanceId: dependencies.instanceId }),
    ...(loops === undefined ? {} : { loops }),
  };
  const staleLoops = loops?.filter((loop) => loop.stale).map((loop) => loop.name) ?? [];
  if (staleLoops.length > 0 && result.httpStatus === 200) {
    return {
      httpStatus: 503,
      body: { ...body, status: "unhealthy", reason: "JOB_LOOP_STALE", staleLoops },
    };
  }
  return {
    httpStatus: result.httpStatus,
    body: staleLoops.length > 0 ? { ...body, staleLoops } : body,
  };
}

async function checkHeartbeat(
  dependencies: WorkerHealthDependencies,
): Promise<{ readonly httpStatus: 200 | 503; readonly body: WorkerHealthBody }> {
  const { maxHeartbeatAgeSeconds } = dependencies;
  const heartbeat = (ageSeconds: number | null) =>
    ({ name: WORKER_HEARTBEAT_NAME, ageSeconds, maxAgeSeconds: maxHeartbeatAgeSeconds }) as const;
  let age: number | null;
  try {
    age = await dependencies.readHeartbeatAgeSeconds();
  } catch {
    return {
      httpStatus: 503,
      body: {
        status: "unhealthy",
        reason: "DATABASE_UNAVAILABLE",
        heartbeat: heartbeat(null),
        database: "down",
      },
    };
  }
  if (age === null) {
    return {
      httpStatus: 503,
      body: {
        status: "unhealthy",
        reason: "HEARTBEAT_MISSING",
        heartbeat: heartbeat(null),
        database: "up",
      },
    };
  }
  const rounded = Math.round(age * 10) / 10;
  if (age > maxHeartbeatAgeSeconds) {
    return {
      httpStatus: 503,
      body: {
        status: "unhealthy",
        reason: "HEARTBEAT_STALE",
        heartbeat: heartbeat(rounded),
        database: "up",
      },
    };
  }
  return {
    httpStatus: 200,
    body: { status: "ok", heartbeat: heartbeat(rounded), database: "up" },
  };
}

/** The `/health` route of the Worker's internal listener. */
export function createWorkerHealthRoute(dependencies: WorkerHealthDependencies) {
  return async (_request: unknown, response: ServerResponse): Promise<void> => {
    const { httpStatus, body } = await checkWorkerHealth(dependencies);
    response.writeHead(httpStatus, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    response.end(JSON.stringify(body));
  };
}

/** Reads the heartbeat age with the database's own clock (the reporter writes it with the same
 * `prop_venturas_risk_now()`), so a skewed container clock cannot fake freshness. */
export function postgresHeartbeatAgeReader(
  database: Pick<DatabaseClient, "query">,
): () => Promise<number | null> {
  return async () => {
    const result = await database.query<{ age_seconds: number }>(
      `SELECT EXTRACT(EPOCH FROM public.prop_venturas_risk_now() - last_seen_at)::float8 AS age_seconds
         FROM worker_heartbeats WHERE name = $1`,
      [WORKER_HEARTBEAT_NAME],
    );
    return result.rows[0]?.age_seconds ?? null;
  };
}
