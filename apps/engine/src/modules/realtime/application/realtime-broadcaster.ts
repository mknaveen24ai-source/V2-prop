import type { AcceptedQuote } from "../../market-data/domain/index.js";
import type { LiveRiskAccountUpdate } from "../../risk/application/index.js";
import type { HydratedTradingAccount } from "../../runtime/domain/index.js";
import {
  TRADER_REALTIME_PROTOCOL_VERSION,
  realtimeAccountSnapshot,
  realtimeFrame,
  realtimeQuote,
  type TraderRealtimeServerFrame,
} from "../domain/index.js";
import type { TraderRealtimeSocket, TraderRealtimeStateSourcePort } from "./ports.js";

const OPEN_READY_STATE = 1;

export interface TraderRealtimeBackpressureOptions {
  readonly maximumBufferedBytes: number;
  readonly maximumCriticalQueueBytes: number;
  readonly maximumCriticalFrames: number;
  readonly maximumLossyFrames: number;
}

interface ClientState {
  readonly id: string;
  readonly socket: TraderRealtimeSocket;
  readonly authorized: () => boolean;
  readonly accountIds: ReadonlySet<string>;
  readonly subscriptions: Set<string>;
  readonly reliableFrames: string[];
  readonly lossyFrames: Map<string, string>;
  reliableBytes: number;
  sending: boolean;
  closed: boolean;
}

export class TraderRealtimeBroadcaster {
  readonly #clients = new Map<string, ClientState>();
  readonly #clientsByAccount = new Map<string, Set<string>>();
  readonly #clientsBySymbol = new Map<string, Set<string>>();
  readonly #serialize: (frame: TraderRealtimeServerFrame) => string;

  constructor(
    private readonly source: TraderRealtimeStateSourcePort,
    private readonly backpressure: TraderRealtimeBackpressureOptions,
    serialize: (frame: TraderRealtimeServerFrame) => string = realtimeFrame,
  ) {
    for (const value of Object.values(backpressure)) {
      if (!Number.isSafeInteger(value) || value < 1) {
        throw new Error("Realtime backpressure bounds must be positive safe integers");
      }
    }
    this.#serialize = serialize;
  }

  get clientCount(): number {
    return this.#clients.size;
  }

  registerClient(
    clientId: string,
    socket: TraderRealtimeSocket,
    accountIds: readonly string[],
    authorized: () => boolean = () => true,
  ): void {
    if (this.#clients.has(clientId)) throw new Error(`Realtime client ${clientId} already exists`);
    const state: ClientState = {
      id: clientId,
      socket,
      authorized,
      accountIds: new Set(accountIds),
      subscriptions: new Set(),
      reliableFrames: [],
      lossyFrames: new Map(),
      reliableBytes: 0,
      sending: false,
      closed: false,
    };
    this.#clients.set(clientId, state);
    for (const accountId of state.accountIds) {
      const clients = this.#clientsByAccount.get(accountId) ?? new Set<string>();
      clients.add(clientId);
      this.#clientsByAccount.set(accountId, clients);
    }
  }

  removeClient(clientId: string): void {
    const state = this.#clients.get(clientId);
    if (state === undefined) return;
    state.closed = true;
    this.#clients.delete(clientId);
    for (const accountId of state.accountIds) {
      const clients = this.#clientsByAccount.get(accountId);
      clients?.delete(clientId);
      if (clients?.size === 0) this.#clientsByAccount.delete(accountId);
    }
    for (const symbol of state.subscriptions) this.#removeSymbolClient(symbol, clientId);
    state.reliableFrames.length = 0;
    state.reliableBytes = 0;
    state.lossyFrames.clear();
  }

  subscribe(clientId: string, symbols: readonly string[]): void {
    const state = this.#requireClient(clientId);
    for (const symbol of symbols) {
      if (state.subscriptions.has(symbol)) continue;
      state.subscriptions.add(symbol);
      const clients = this.#clientsBySymbol.get(symbol) ?? new Set<string>();
      clients.add(clientId);
      this.#clientsBySymbol.set(symbol, clients);
    }
  }

  unsubscribe(clientId: string, symbols: readonly string[]): void {
    const state = this.#requireClient(clientId);
    for (const symbol of symbols) {
      if (!state.subscriptions.delete(symbol)) continue;
      this.#removeSymbolClient(symbol, clientId);
      state.lossyFrames.delete(`quote:${symbol}`);
    }
  }

  sendAuthOk(clientId: string): void {
    const state = this.#requireClient(clientId);
    const accounts = this.#accounts(state);
    this.#enqueueReliable(
      state,
      this.#serialize({
        v: TRADER_REALTIME_PROTOCOL_VERSION,
        type: "AUTH_OK",
        accounts: Object.freeze(accounts.map((account) => account.publicAccountId).sort()),
      }),
    );
  }

  sendSnapshot(clientId: string): void {
    const state = this.#requireClient(clientId);
    const quotes = [...state.subscriptions]
      .sort()
      .map((symbol) => this.source.latestQuote(symbol))
      .filter((quote): quote is AcceptedQuote => quote !== undefined)
      .map(realtimeQuote);
    this.#enqueueReliable(
      state,
      this.#serialize({
        v: TRADER_REALTIME_PROTOCOL_VERSION,
        type: "SNAPSHOT",
        accounts: Object.freeze(
          this.#accounts(state).map((account) => this.#accountSnapshot(account)),
        ),
        quotes: Object.freeze(quotes),
      }),
    );
  }

  sendError(clientId: string, code: string, message: string): void {
    const state = this.#requireClient(clientId);
    this.#enqueueReliable(
      state,
      this.#serialize({
        v: TRADER_REALTIME_PROTOCOL_VERSION,
        type: "ERROR",
        code,
        message,
      }),
    );
  }

  publishQuote(quote: AcceptedQuote): void {
    const clients = this.#clientsBySymbol.get(quote.symbol);
    if (clients === undefined || clients.size === 0) return;
    // The immutable frame is serialized once and reused by every subscriber.
    const serialized = this.#serialize({
      v: TRADER_REALTIME_PROTOCOL_VERSION,
      type: "QUOTE",
      quote: realtimeQuote(quote),
    });
    for (const clientId of clients) {
      const state = this.#clients.get(clientId);
      if (state !== undefined) this.#enqueueLossy(state, `quote:${quote.symbol}`, serialized);
    }
  }

  publishAccountRisk(update: LiveRiskAccountUpdate): void {
    const clients = this.#clientsByAccount.get(update.accountId);
    if (clients === undefined || clients.size === 0) return;
    const serialized = this.#serialize({
      v: TRADER_REALTIME_PROTOCOL_VERSION,
      type: "ACCOUNT_RISK",
      account: Object.freeze({
        publicAccountId: update.publicAccountId,
        status: update.status,
        balance: update.balance,
        riskAvailability: "AVAILABLE",
        riskAsOf: update.riskAsOf,
        equity: update.snapshot.equity,
        floatingPnl: update.snapshot.floatingPnl,
        usedMargin: update.snapshot.usedMargin,
        freeMargin: update.snapshot.freeMargin,
      }),
    });
    for (const clientId of clients) {
      const state = this.#clients.get(clientId);
      if (state !== undefined) this.#enqueueReliable(state, serialized);
    }
  }

  publishAccountStatus(accountId: string): void {
    const clients = this.#clientsByAccount.get(accountId);
    const account = this.source.account(accountId);
    if (clients === undefined || account === undefined) return;
    const serialized = this.#serialize({
      v: TRADER_REALTIME_PROTOCOL_VERSION,
      type: "ACCOUNT_STATUS",
      publicAccountId: account.publicAccountId,
      status: account.status,
    });
    for (const clientId of clients) {
      const state = this.#clients.get(clientId);
      if (state !== undefined) this.#enqueueReliable(state, serialized);
    }
  }

  publishRiskBreach(update: LiveRiskAccountUpdate): void {
    if (update.breach === undefined) return;
    const clients = this.#clientsByAccount.get(update.accountId);
    if (clients === undefined) return;
    const serialized = this.#serialize({
      v: TRADER_REALTIME_PROTOCOL_VERSION,
      type: "RISK_BREACH",
      publicAccountId: update.publicAccountId,
      status: "BREACH_PROCESSING",
      riskBreachId: update.breach.riskBreachId,
      triggeredRuleIds: Object.freeze(
        "triggeredRuleIds" in update.breach.evidence
          ? [...update.breach.evidence.triggeredRuleIds]
          : [update.breach.ruleType],
      ),
      detectedAt: update.breach.detectedAt.toISOString(),
    });
    for (const clientId of clients) {
      const state = this.#clients.get(clientId);
      if (state !== undefined) this.#enqueueReliable(state, serialized);
    }
  }

  clientBackpressure(
    clientId: string,
  ): Readonly<{ criticalFrames: number; criticalBytes: number; lossyFrames: number }> | undefined {
    const state = this.#clients.get(clientId);
    if (state === undefined) return undefined;
    return Object.freeze({
      criticalFrames: state.reliableFrames.length,
      criticalBytes: state.reliableBytes,
      lossyFrames: state.lossyFrames.size,
    });
  }

  flushClient(clientId: string): void {
    const state = this.#clients.get(clientId);
    if (state !== undefined) this.#flush(state);
  }

  #accounts(state: ClientState): HydratedTradingAccount[] {
    return [...state.accountIds]
      .map((accountId) => {
        const account = this.source.account(accountId);
        if (account === undefined) throw new Error(`Realtime account ${accountId} is unavailable`);
        return account;
      })
      .sort((left, right) => left.publicAccountId.localeCompare(right.publicAccountId));
  }

  #accountSnapshot(account: HydratedTradingAccount) {
    return realtimeAccountSnapshot(account, this.source.riskFreshness(account.id));
  }

  #enqueueReliable(state: ClientState, frame: string): void {
    if (state.closed) return;
    const bytes = Buffer.byteLength(frame);
    if (
      state.reliableFrames.length >= this.backpressure.maximumCriticalFrames ||
      state.reliableBytes + bytes > this.backpressure.maximumCriticalQueueBytes
    ) {
      this.#disconnectStalled(state);
      return;
    }
    state.reliableFrames.push(frame);
    state.reliableBytes += bytes;
    this.#flush(state);
  }

  #enqueueLossy(state: ClientState, key: string, frame: string): void {
    if (state.closed) return;
    if (state.lossyFrames.has(key)) state.lossyFrames.delete(key);
    while (
      state.lossyFrames.size >= this.backpressure.maximumLossyFrames &&
      !state.lossyFrames.has(key)
    ) {
      const oldest = state.lossyFrames.keys().next().value;
      if (oldest === undefined) break;
      state.lossyFrames.delete(oldest);
    }
    state.lossyFrames.set(key, frame);
    this.#flush(state);
  }

  #flush(state: ClientState): void {
    if (state.closed || state.sending || !state.authorized()) return;
    if (state.socket.readyState !== OPEN_READY_STATE) {
      this.removeClient(state.id);
      return;
    }
    const reliable = state.reliableFrames[0];
    if (reliable !== undefined) {
      const bytes = Buffer.byteLength(reliable);
      if (state.socket.bufferedAmount + bytes > this.backpressure.maximumBufferedBytes) {
        this.#disconnectStalled(state);
        return;
      }
      state.reliableFrames.shift();
      state.reliableBytes -= bytes;
      this.#send(state, reliable);
      return;
    }
    const lossy = state.lossyFrames.entries().next().value;
    if (lossy === undefined) return;
    if (
      state.socket.bufferedAmount + Buffer.byteLength(lossy[1]) >
      this.backpressure.maximumBufferedBytes
    ) {
      return;
    }
    state.lossyFrames.delete(lossy[0]);
    this.#send(state, lossy[1]);
  }

  #send(state: ClientState, frame: string): void {
    state.sending = true;
    try {
      state.socket.send(frame, (error) => {
        state.sending = false;
        if (error) {
          this.#disconnectStalled(state);
          return;
        }
        this.#flush(state);
      });
    } catch {
      state.sending = false;
      this.#disconnectStalled(state);
    }
  }

  #disconnectStalled(state: ClientState): void {
    if (state.closed) return;
    this.removeClient(state.id);
    try {
      state.socket.close(1013, "Realtime client is too slow");
    } catch {
      // Termination below is the fail-safe cleanup path.
    }
    try {
      state.socket.terminate();
    } catch {
      // Socket failures never escape into the authoritative tick path.
    }
  }

  #removeSymbolClient(symbol: string, clientId: string): void {
    const clients = this.#clientsBySymbol.get(symbol);
    clients?.delete(clientId);
    if (clients?.size === 0) this.#clientsBySymbol.delete(symbol);
  }

  #requireClient(clientId: string): ClientState {
    const state = this.#clients.get(clientId);
    if (state === undefined) throw new Error(`Realtime client ${clientId} is not registered`);
    return state;
  }
}
