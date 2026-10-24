import { Inject, Injectable, Optional, ServiceUnavailableException } from "@nestjs/common";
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
        within(this.clients.redis.ping(), this.timeoutMilliseconds),
      ]);
      return Object.freeze({ status: "ready" as const });
    } catch {
      throw new ServiceUnavailableException({
        code: "SERVICE_NOT_READY",
        message: "Service is not ready",
      });
    }
  }
}
