import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from "@nestjs/common";
import { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import { DrizzleChallengeInventory } from "./drizzle-challenge-inventory.js";

const REAPER_INTERVAL_MILLISECONDS = 30_000;

@Injectable()
export class ChallengeInventoryReservationReaper implements OnModuleInit, OnModuleDestroy {
  readonly #logger = new Logger(ChallengeInventoryReservationReaper.name);
  readonly #inventory: DrizzleChallengeInventory;
  #timer: ReturnType<typeof setInterval> | undefined;
  #inFlight: Promise<void> | undefined;

  constructor(@Inject(RuntimeClients) clients: RuntimeClients) {
    this.#inventory = new DrizzleChallengeInventory(clients.database);
  }

  onModuleInit(): void {
    const run = () => {
      if (this.#inFlight !== undefined) return;
      const operation = this.#inventory
        .reapExpired(new Date())
        .then(() => undefined)
        .catch((error: unknown) => {
          this.#logger.error("Challenge inventory reservation reaper failed", error);
        });
      this.#inFlight = operation;
      void operation.finally(() => {
        if (this.#inFlight === operation) this.#inFlight = undefined;
      });
    };
    run();
    this.#timer = setInterval(run, REAPER_INTERVAL_MILLISECONDS);
  }

  async onModuleDestroy(): Promise<void> {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#inFlight;
  }
}
