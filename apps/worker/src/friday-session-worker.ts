import { recordWorkerHeartbeat, planFridayClosures, type DatabaseClient } from "@propfirm/database";
export class FridaySessionWorker {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopping = false;
  private active: Promise<void> | undefined;
  constructor(private readonly database: DatabaseClient) {}
  /** R-09: set by `startLoop`; called after each completed run. */
  onTick: () => void = () => undefined;
  start(): void {
    this.stopping = false;
    this.schedule();
  }
  async stop(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.timer);
    await this.active;
  }
  private schedule(): void {
    if (this.stopping) return;
    this.timer = setTimeout(() => {
      this.active = recordWorkerHeartbeat(this.database, "FRIDAY_CLOSE_PLANNER", "PROCESSING")
        .then(() => planFridayClosures(this.database))
        .then(async (count) => {
          await recordWorkerHeartbeat(this.database, "FRIDAY_CLOSE_PLANNER", "COMPLETED", {
            created: count,
          });
          console.info(JSON.stringify({ event: "FRIDAY_CLOSE_RECONCILED", created: count }));
          this.onTick();
        })
        .catch(() => {
          console.error(JSON.stringify({ event: "FRIDAY_CLOSE_RECONCILIATION_FAILED" }));
        })
        .finally(() => this.schedule());
    }, 5000);
  }
}
