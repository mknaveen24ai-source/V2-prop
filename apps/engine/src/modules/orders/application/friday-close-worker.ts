import { randomUUID } from "node:crypto";
import {
  recordWorkerHeartbeat,
  planFridayClosures,
  claimFridayClose,
  finishFridayClose,
  type DatabaseClient,
  type QueryResultRow,
} from "@propfirm/database";
import type { EngineRuntime } from "../../runtime/application/index.js";
import type { PositionCloseService } from "./position-close-service.js";

export class FridayCloseWorker {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopping = false;
  private active: Promise<void> | undefined;
  constructor(
    private readonly database: DatabaseClient,
    private readonly runtime: EngineRuntime,
    private readonly close: PositionCloseService,
  ) {}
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
      this.active = this.tick()
        .catch(() => console.error(JSON.stringify({ event: "FRIDAY_CLOSE_WORKER_FAILED" })))
        .finally(() => this.schedule());
    }, 1000);
  }
  async tick(): Promise<void> {
    await recordWorkerHeartbeat(this.database, "FRIDAY_CLOSE_ENGINE", "PROCESSING");
    await planFridayClosures(this.database);
    if (!this.runtime.ownsRecoveryAuthority) {
      await recordWorkerHeartbeat(this.database, "FRIDAY_CLOSE_ENGINE", "FAILED", {
        code: "ENGINE_UNAVAILABLE",
      });
      return;
    }
    for (let n = 0; n < 100 && !this.stopping; n++) {
      const intent = await claimFridayClose(this.database);
      if (!intent) break;
      let error: string | null = null;
      try {
        const p = (
          await this.database.query<
            { open_volume: string; version: string; status: string } & QueryResultRow
          >(
            "SELECT open_volume,version::text,status FROM positions WHERE id=$1 AND trading_account_id=$2",
            [intent.position_id, intent.trading_account_id],
          )
        ).rows[0];
        if (p && p.status !== "CLOSED") {
          // Persist immutable request identity before dispatch; a lost response
          // retries the same version/volume and the close service's durable replay.
          const command = `friday:${intent.id}:${p.version}`;
          await this.database.query(
            `INSERT INTO friday_close_attempts(id,intent_id,position_version,volume,command_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT(intent_id,position_version) DO NOTHING`,
            [randomUUID(), intent.id, p.version, p.open_volume, command],
          );
          const attempt = (
            await this.database.query<{ command_id: string; volume: string } & QueryResultRow>(
              "SELECT command_id,volume FROM friday_close_attempts WHERE intent_id=$1 AND position_version=$2",
              [intent.id, p.version],
            )
          ).rows[0]!;
          const settled = await this.close.close({
            accountId: intent.trading_account_id,
            positionId: intent.position_id,
            clientCommandId: attempt.command_id,
            volume: attempt.volume,
            reason: "FRIDAY_SESSION_CLOSE",
          });
          await this.database.query(
            "UPDATE friday_close_attempts SET outcome='SETTLED',evidence=$2::jsonb WHERE command_id=$1",
            [
              attempt.command_id,
              JSON.stringify({
                executionId: settled.executionId,
                remainingVolume: settled.remainingVolume,
                replayed: settled.replayed,
              }),
            ],
          );
        }
      } catch (e: unknown) {
        error =
          e instanceof Error && "code" in e && typeof e.code === "string"
            ? e.code
            : "EXECUTION_UNAVAILABLE";
        await this.database.query(
          `UPDATE friday_close_attempts SET outcome='RETRY_REQUIRED',evidence=$2::jsonb WHERE intent_id=$1 AND outcome<>'SETTLED'`,
          [intent.id, JSON.stringify({ code: error })],
        );
      }
      await finishFridayClose(this.database, intent, error);
    }
    await recordWorkerHeartbeat(this.database, "FRIDAY_CLOSE_ENGINE", "COMPLETED");
  }
}
