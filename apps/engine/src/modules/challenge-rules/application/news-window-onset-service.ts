import {
  completeFundedNewsAccount,
  discoverFundedNewsAccounts,
  planFundedNewsAccount,
  pendingFundedNewsIntents,
  retryFundedNewsIntent,
  type DatabaseClient,
} from "@propfirm/database";
import type { EngineRuntime } from "../../runtime/application/index.js";
import type { PositionCloseService } from "../../orders/application/index.js";
import type { PostgresOrderPersistence } from "../../orders/infrastructure/postgres-order-persistence.js";

export interface NewsWindowOnsetResult {
  readonly restrictedAccounts: number;
  readonly closedPositions: number;
  readonly cancelledOrders: number;
  readonly failedOperations: number;
}
/** PostgreSQL owns restrictions, targets and replay identities. This poller only
 * dispatches risk reduction; never records challenge strikes or changes status. */
export class NewsWindowOnsetService {
  #timer: ReturnType<typeof setTimeout> | undefined;
  #polling: Promise<NewsWindowOnsetResult> | undefined;
  #stopped = true;
  constructor(
    private readonly database: DatabaseClient,
    private readonly runtime: EngineRuntime,
    private readonly positions: Pick<PositionCloseService, "close">,
    private readonly orders: Pick<PostgresOrderPersistence, "cancelPending">,
  ) {}
  start(): void {
    if (!this.#stopped) return;
    this.#stopped = false;
    this.#schedule(0);
  }
  #schedule(delay = 1000): void {
    if (this.#stopped) return;
    this.#timer = setTimeout(() => {
      void this.poll()
        .catch(() => console.error(JSON.stringify({ event: "FUNDED_NEWS_POLL_FAILED" })))
        .finally(() => this.#schedule());
    }, delay);
  }
  async stop(): Promise<void> {
    this.#stopped = true;
    clearTimeout(this.#timer);
    await this.#polling;
  }
  poll(): Promise<NewsWindowOnsetResult> {
    if (this.#polling) return this.#polling;
    const operation = this.#poll();
    this.#polling = operation;
    const clear = () => {
      if (this.#polling === operation) this.#polling = undefined;
    };
    void operation.then(clear, clear);
    return operation;
  }
  async #poll(): Promise<NewsWindowOnsetResult> {
    let closedPositions = 0,
      cancelledOrders = 0,
      failedOperations = 0;
    if (!this.runtime.ownsRecoveryAuthority)
      return { restrictedAccounts: 0, closedPositions, cancelledOrders, failedOperations };
    const accounts = await discoverFundedNewsAccounts(this.database);
    // Bounded concurrent accounts avoid head-of-line blocking on one provider or
    // account error, while each runtime command retains account serialization.
    let next = 0;
    const worker = async () => {
      while (next < accounts.length) {
        const accountId = accounts[next++]!;
        try {
          await planFundedNewsAccount(this.database, accountId);
          const intents = await pendingFundedNewsIntents(this.database, accountId);
          for (const intent of intents) {
            let code: string | null = null;
            try {
              if (intent.order_id) {
                await this.runtime.executeNewsRecoveryAccountCommand(accountId, async () => {
                  const now = (
                    await this.database.query<{ at: Date }>(
                      "SELECT public.prop_venturas_risk_now() AS at",
                      [],
                    )
                  ).rows[0]!.at;
                  const result = await this.orders.cancelPending(
                    accountId,
                    intent.order_id!,
                    now,
                    true,
                  );
                  if (result.outcome === "CANCELLED" || result.outcome === "ALREADY_CANCELLED") {
                    this.runtime.hotState?.removePendingOrder(intent.order_id!, accountId);
                    this.runtime.hotState?.removeAcceptedOrder(intent.order_id!, accountId);
                    this.runtime.hotState?.removeTriggeredOrder(intent.order_id!, accountId);
                    this.runtime.synchronizeMarketDataRequirements();
                    cancelledOrders++;
                  }
                });
              } else if (intent.position_id) {
                const position = (
                  await this.database.query<{
                    open_volume: string;
                    version: string;
                    status: string;
                  }>(
                    "SELECT open_volume,version::text,status FROM positions WHERE id=$1 AND trading_account_id=$2",
                    [intent.position_id, accountId],
                  )
                ).rows[0];
                if (position && position.status !== "CLOSED") {
                  const command = `news:${intent.id}:${position.version}`;
                  await this.database.query(
                    `INSERT INTO funded_news_attempts(id,intent_id,position_version,volume,command_id,created_at)
                  VALUES(gen_random_uuid(),$1,$2,$3,$4,public.prop_venturas_risk_now()) ON CONFLICT(intent_id,position_version) DO NOTHING`,
                    [intent.id, position.version, position.open_volume, command],
                  );
                  const attempt = (
                    await this.database.query<{ command_id: string; volume: string }>(
                      "SELECT command_id,volume FROM funded_news_attempts WHERE intent_id=$1 AND position_version=$2",
                      [intent.id, position.version],
                    )
                  ).rows[0]!;
                  const settled = await this.positions.close({
                    accountId,
                    positionId: intent.position_id,
                    clientCommandId: attempt.command_id,
                    volume: attempt.volume,
                    reason: "NEWS_WINDOW",
                  });
                  await this.database.query(
                    "UPDATE funded_news_attempts SET outcome='SETTLED',evidence=COALESCE(evidence,'{}'::jsonb)||jsonb_build_object('settlement',$2::jsonb) WHERE command_id=$1",
                    [
                      attempt.command_id,
                      JSON.stringify(settled, (_key, value: unknown) =>
                        typeof value === "bigint" ? value.toString() : value,
                      ),
                    ],
                  );
                  closedPositions++;
                }
              }
            } catch (error: unknown) {
              code =
                error instanceof Error && "code" in error && typeof error.code === "string"
                  ? error.code
                  : "EXECUTION_UNAVAILABLE";
              await this.database.query(
                `UPDATE funded_news_attempts SET outcome='RETRY_REQUIRED',evidence=COALESCE(evidence,'{}'::jsonb)||jsonb_build_object('lastError',$2::text,'lastAttemptAt',public.prop_venturas_risk_now()) WHERE intent_id=$1 AND outcome<>'SETTLED'`,
                [intent.id, code],
              );
              failedOperations++;
              console.error(JSON.stringify({ event: "FUNDED_NEWS_RETRY_REQUIRED", code }));
            }
            await retryFundedNewsIntent(this.database, intent.id, code);
          }
          await planFundedNewsAccount(this.database, accountId);
          await this.runtime.executeNewsRecoveryAccountCommand(accountId, () =>
            this.runtime.rehydrateSerializedAccount(accountId),
          );
          await completeFundedNewsAccount(this.database, accountId);
        } catch {
          failedOperations++;
          console.error(JSON.stringify({ event: "FUNDED_NEWS_ACCOUNT_RETRY_REQUIRED" }));
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, accounts.length) }, worker));
    return {
      restrictedAccounts: accounts.length,
      closedPositions,
      cancelledOrders,
      failedOperations,
    };
  }
}
