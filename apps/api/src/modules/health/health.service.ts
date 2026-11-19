import { Inject, Injectable, Optional, ServiceUnavailableException } from "@nestjs/common";
import { assertAuthorityLive } from "@propfirm/database";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";

function within<T>(operation: Promise<T>, timeoutMilliseconds: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error("HEALTH_DEPENDENCY_TIMEOUT")),
      timeoutMilliseconds,
    );
    void operation.then(
      (value) => {
        clearTimeout(timeout);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timeout);
        reject(
          error instanceof Error
            ? error
            : new Error(typeof error === "string" ? error : "HEALTH_DEPENDENCY_FAILURE", {
                cause: error,
              }),
        );
      },
    );
  });
}

@Injectable()
export class HealthService {
  private readonly timeoutMilliseconds: number;
  /** R-06C: the readiness PING still waiting for Redis. A frozen Redis never answers, and the
   * client stops timing a command once it is written, so a new PING per probe would pile up
   * without bound. While one is unanswered, a probe fails (not ready) without sending another. */
  private pingInFlight: Promise<unknown> | undefined;

  constructor(
    @Inject(RuntimeClients) private readonly clients: RuntimeClients,
    @Optional() timeoutMilliseconds?: number,
  ) {
    this.timeoutMilliseconds = timeoutMilliseconds ?? 1_000;
  }

  live() {
    return Object.freeze({ status: "alive" as const });
  }

  async ready() {
    try {
      if (typeof this.clients.connect === "function") {
        await within(this.clients.connect(), this.timeoutMilliseconds);
      }
      await Promise.all([
        within(
          this.clients.readinessDatabase.query("SELECT 1 AS healthy", []),
          this.timeoutMilliseconds,
        ),
        within(this.pingRedis(), this.timeoutMilliseconds),
        // Phase 9 (design 3): a process that is not at the LIVE owner generation is not ready. The
        // read uses the dedicated readiness pool and never the cached verdict of the request guard.
        within(assertAuthorityLive(this.clients.readinessDatabase), this.timeoutMilliseconds),
      ]);
      return Object.freeze({ status: "ready" as const });
    } catch {
      throw new ServiceUnavailableException({
        code: "SERVICE_NOT_READY",
        message: "Service is not ready",
      });
    }
  }

  private pingRedis(): Promise<unknown> {
    if (this.pingInFlight !== undefined) {
      return Promise.reject(new Error("HEALTH_REDIS_PING_UNANSWERED"));
    }
    const ping: Promise<unknown> = this.clients.redis.ping();
    this.pingInFlight = ping;
    const settled = () => {
      if (this.pingInFlight === ping) this.pingInFlight = undefined;
    };
    void ping.then(settled, settled);
    return ping;
  }
}
