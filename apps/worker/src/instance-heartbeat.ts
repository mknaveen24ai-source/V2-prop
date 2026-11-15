import { recordWorkerHeartbeat, type DatabaseClient } from "@propfirm/database";
import type { LoopHealthEntry } from "./loop-health.js";

/**
 * R-09B: one `worker_heartbeats` row per Worker replica (`WORKER_PROCESS:<instanceId>`), written
 * beside the shared `WORKER_PROCESS` row the operational reporter keeps. The shared row stays for
 * its readers; the per-replica rows show a dead replica while another still keeps the shared row
 * fresh. A row that is stale but not yet pruned is counted by the existing operational metrics
 * (`stale_worker_heartbeats`) and listed by the admin and snapshot readers, so "any replica stale"
 * is visible and "all stale" also trips the shared-row alert.
 */
export const INSTANCE_HEARTBEAT_PREFIX = "WORKER_PROCESS:";
/** A replica that stopped this long ago is removed (a clean stop removes its own row at once). */
export const INSTANCE_HEARTBEAT_RETENTION_SECONDS = 600;
export const INSTANCE_HEARTBEAT_PRUNE_BATCH = 100;
export const INSTANCE_HEARTBEAT_INTERVAL_MILLISECONDS = 15_000;

export const instanceHeartbeatName = (instanceId: string): string =>
  `${INSTANCE_HEARTBEAT_PREFIX}${instanceId}`;

export interface InstanceHeartbeatOptions {
  readonly database: DatabaseClient;
  readonly instanceId: string;
  readonly readLoops: () => readonly LoopHealthEntry[];
  readonly intervalMilliseconds?: number;
}

export class InstanceHeartbeat {
  #timer: ReturnType<typeof setTimeout> | undefined;
  #active: Promise<void> | undefined;
  #stopped = true;
  readonly #name: string;

  constructor(private readonly options: InstanceHeartbeatOptions) {
    this.#name = instanceHeartbeatName(options.instanceId);
  }

  /** One write of this replica's row (FAILED while a job loop is stale), then a bounded prune. */
  async beat(): Promise<void> {
    const staleLoops = this.options
      .readLoops()
      .filter((loop) => loop.stale)
      .map((loop) => loop.name);
    await recordWorkerHeartbeat(
      this.options.database,
      this.#name,
      staleLoops.length > 0 ? "FAILED" : "COMPLETED",
      { instanceId: this.options.instanceId, ...(staleLoops.length > 0 ? { staleLoops } : {}) },
    );
    await this.options.database
      .query(
        `DELETE FROM worker_heartbeats WHERE name IN (
           SELECT name FROM worker_heartbeats
            WHERE starts_with(name, $1)
              AND last_seen_at < public.prop_venturas_risk_now() - make_interval(secs => $2)
            ORDER BY last_seen_at LIMIT $3)`,
        [
          INSTANCE_HEARTBEAT_PREFIX,
          INSTANCE_HEARTBEAT_RETENTION_SECONDS,
          INSTANCE_HEARTBEAT_PRUNE_BATCH,
        ],
      )
      .catch(() => console.error(JSON.stringify({ event: "INSTANCE_HEARTBEAT_PRUNE_FAILED" })));
  }

  start(): void {
    if (!this.#stopped) return;
    this.#stopped = false;
    this.#active = this.#run();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    clearTimeout(this.#timer);
    await this.#active;
    await this.options.database
      .query("DELETE FROM worker_heartbeats WHERE name = $1", [this.#name])
      .catch(() => console.error(JSON.stringify({ event: "INSTANCE_HEARTBEAT_REMOVE_FAILED" })));
  }

  async #run(): Promise<void> {
    await this.beat().catch(() =>
      console.error(JSON.stringify({ event: "INSTANCE_HEARTBEAT_FAILED" })),
    );
    if (this.#stopped) return;
    this.#timer = setTimeout(() => {
      this.#active = this.#run();
    }, this.options.intervalMilliseconds ?? INSTANCE_HEARTBEAT_INTERVAL_MILLISECONDS);
  }
}
