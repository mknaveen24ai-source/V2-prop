import {
  HttpException,
  Inject,
  Injectable,
  Optional,
  type CanActivate,
  type ExecutionContext,
  type OnApplicationBootstrap,
} from "@nestjs/common";
import {
  ROLLING_AUTHORITY_GENERATION,
  assertAuthorityLive,
  readAuthorityState,
  type LifecycleAuthoritySnapshot,
} from "@propfirm/database";
import { RuntimeClients } from "../infrastructure/runtime-clients.js";
import { READ_ONLY_METHODS, classifyRoute, routeKeyOf } from "./authority-route-classification.js";

export const AUTHORITY_MONITOR_OPTIONS = Symbol("AUTHORITY_MONITOR_OPTIONS");

export interface AuthorityMonitorOptions {
  /** How long a read of the generation row is reused (design 3: 5 s). */
  readonly ttlMilliseconds?: number;
  /** How long a failed read may still trust the last LIVE verdict (design 3: 30 s, then fail closed). */
  readonly failClosedMilliseconds?: number;
  readonly now?: () => number;
}

const MISMATCH_MESSAGE = "The service is not running at the current owner generation";

function mismatch(): HttpException {
  return new HttpException(
    { code: "AUTHORITY_GENERATION_MISMATCH", message: MISMATCH_MESSAGE },
    503,
  );
}

const isLive = (state: LifecycleAuthoritySnapshot): boolean =>
  state.phase === "LIVE" && state.generation === ROLLING_AUTHORITY_GENERATION;

/**
 * The API's view of the owner generation (design 3): the database row is the only authority and is
 * read through a 5 s cache. `LIVE` is final in the database, so the last LIVE verdict may be trusted
 * for 30 s while the row cannot be read; after that, and for any other phase, the process fails
 * closed. The boot gate and the readiness check read the row directly and never use the cache.
 */
@Injectable()
export class AuthorityGenerationMonitor {
  private readonly ttl: number;
  private readonly failClosed: number;
  private readonly now: () => number;
  private verdict: { readonly at: number; readonly live: boolean } | null = null;
  private lastLiveAt: number | null = null;
  private refresh: Promise<void> | null = null;

  constructor(
    @Inject(RuntimeClients) private readonly clients: RuntimeClients,
    @Optional() @Inject(AUTHORITY_MONITOR_OPTIONS) options?: AuthorityMonitorOptions,
  ) {
    this.ttl = options?.ttlMilliseconds ?? 5_000;
    this.failClosed = options?.failClosedMilliseconds ?? 30_000;
    this.now = options?.now ?? Date.now;
  }

  /** Throws 503 `AUTHORITY_GENERATION_MISMATCH` unless the database generation is LIVE. */
  async assertLive(): Promise<void> {
    const at = this.now();
    if (this.verdict === null || at - this.verdict.at >= this.ttl) {
      this.refresh ??= this.read(at).finally(() => {
        this.refresh = null;
      });
      await this.refresh;
    }
    if (this.verdict?.live !== true) throw mismatch();
  }

  private async read(at: number): Promise<void> {
    try {
      const state = await readAuthorityState(this.clients.database);
      const live = isLive(state);
      this.verdict = { at, live };
      if (live) this.lastLiveAt = at;
    } catch {
      // Unreadable: LIVE is final, so a recent LIVE verdict still holds; anything else fails closed.
      if (this.lastLiveAt !== null && at - this.lastLiveAt < this.failClosed) return;
      this.verdict = { at, live: false };
    }
  }
}

/** Boot assertion (design 3): the process refuses to start unless the database generation is LIVE. */
@Injectable()
export class AuthorityBootGate implements OnApplicationBootstrap {
  constructor(@Inject(RuntimeClients) private readonly clients: RuntimeClients) {}

  async onApplicationBootstrap(): Promise<void> {
    await assertAuthorityLive(this.clients.database);
  }
}

/**
 * Global guard: every non-read route that is not explicitly EXEMPT (`authority-route-classification`)
 * requires a LIVE generation. Provider callbacks are GUARDED, so a refused callback stays unprocessed
 * and retryable at the provider; nothing is written before the refusal.
 */
@Injectable()
export class AuthorityGenerationGuard implements CanActivate {
  constructor(
    @Inject(AuthorityGenerationMonitor) private readonly monitor: AuthorityGenerationMonitor,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== "http") return true;
    const request = context.switchToHttp().getRequest<{ method?: string }>();
    if (READ_ONLY_METHODS.has((request.method ?? "").toUpperCase())) return true;
    const key = routeKeyOf(context.getClass(), context.getHandler());
    if (key !== null && classifyRoute(key) === "EXEMPT") return true;
    await this.monitor.assertLive();
    return true;
  }
}
