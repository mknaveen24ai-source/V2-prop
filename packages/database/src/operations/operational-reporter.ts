import type { DatabaseClient } from "../client/index.js";
import { databaseOperationalMetrics, readOperationalBacklogs } from "./operational-metrics.js";
import { recordWorkerHeartbeat } from "./worker-heartbeat.js";

export class OperationalReporter {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private active: Promise<void> | undefined;
  private stopped = true;
  constructor(
    private readonly database: DatabaseClient,
    private readonly service: "engine" | "worker",
    private readonly details: () => Record<string, unknown> = () => ({}),
  ) {}
  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.schedule();
  }
  async stop(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.active;
  }
  private schedule(): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.active = this.sample()
        .catch(() =>
          console.error(
            JSON.stringify({ event: "OPERATIONAL_METRICS_FAILED", service: this.service }),
          ),
        )
        .finally(() => this.schedule());
    }, 15000);
  }
  async sample(): Promise<void> {
    const backlog = await readOperationalBacklogs(this.database);
    if (backlog.funded_news_calendar_unavailable)
      console.error(
        JSON.stringify({ event: "FUNDED_NEWS_CALENDAR_UNAVAILABLE", service: this.service }),
      );
    if (backlog.funded_news_intents > 0)
      console.error(
        JSON.stringify({
          event: "FUNDED_NEWS_RECONCILIATION_PENDING",
          service: this.service,
          count: backlog.funded_news_intents,
        }),
      );
    if (this.service === "worker")
      await recordWorkerHeartbeat(this.database, "WORKER_PROCESS", "COMPLETED");
    console.info(
      JSON.stringify({
        event: "OPERATIONAL_METRICS",
        service: this.service,
        ...this.details(),
        database: databaseOperationalMetrics(this.database.pool),
        backlog,
      }),
    );
  }
}
