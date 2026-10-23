import "./environment.js";
import { MockMarketDataProvider } from "@propfirm/providers";
import type { HarnessTick } from "./scenarios.js";

export interface PlayOptions {
  /** Delay between ticks; 0 emits as fast as handlers accept them. */
  readonly paceMs?: number;
  /** Re-stamp each tick with the current time so a live Engine accepts it as fresh. */
  readonly live?: boolean;
  readonly now?: () => Date;
}

/** Mock provider that replays a deterministic harness stream into its tick handlers. */
export class HarnessMarketDataProvider extends MockMarketDataProvider {
  async play(ticks: Iterable<HarnessTick>, options: PlayOptions = {}): Promise<number> {
    const now = options.now ?? (() => new Date());
    let emitted = 0;
    for (const tick of ticks) {
      if (options.live) {
        const at = now();
        await this.emitTick({
          ...tick,
          providerTimestamp: at.toISOString(),
          receivedTimestamp: at.toISOString(),
        });
      } else await this.emitTick(tick);
      emitted++;
      if (options.paceMs) await new Promise((resolve) => setTimeout(resolve, options.paceMs));
    }
    return emitted;
  }
}
