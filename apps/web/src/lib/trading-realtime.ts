import type {
  CanonicalTradingSymbol,
  TraderRealtimeAccountSnapshot,
  TraderRealtimeQuote,
  TraderRealtimeServerFrame,
} from "@propfirm/contracts/trading";
import { loadPublicRealtimeConfig } from "@propfirm/config/public";
import { ApiClientError } from "./api-client";
import { CANONICAL_TRADING_SYMBOLS, issueRealtimeTicket } from "./trading-api";

export type TradingConnectionState =
  "offline" | "connecting" | "authenticating" | "live" | "reconnecting" | "session-expired";

export interface TradingConnectionSnapshot {
  readonly state: TradingConnectionState;
  readonly error: Readonly<{ code: string; message: string }> | null;
}

export type TraderRiskBreachFrame = Extract<
  TraderRealtimeServerFrame,
  Readonly<{ type: "RISK_BREACH" }>
>;

type Listener = () => void;

const SYMBOLS = new Set<string>(CANONICAL_TRADING_SYMBOLS);
const ACCOUNT_STATUSES = new Set(["ACTIVE", "LOCKED", "BREACH_PROCESSING"] as const);
const RISK_AVAILABILITY = new Set(["AVAILABLE", "UNAVAILABLE"] as const);
const DECIMAL_PATTERN = /^-?(?:0|[1-9]\d{0,15})(?:\.\d{1,8})?$/;
const EMPTY_CONNECTION: TradingConnectionSnapshot = Object.freeze({
  state: "offline",
  error: null,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function nullableString(value: unknown): string | null | undefined {
  if (value === null) return null;
  return stringValue(value) ?? undefined;
}

function decimalValue(value: unknown): string | null {
  return typeof value === "string" && DECIMAL_PATTERN.test(value) ? value : null;
}

function nullableDecimal(value: unknown): string | null | undefined {
  if (value === null) return null;
  return decimalValue(value) ?? undefined;
}

function symbolValue(value: unknown): CanonicalTradingSymbol | null {
  return typeof value === "string" && SYMBOLS.has(value) ? (value as CanonicalTradingSymbol) : null;
}

function stringArray(value: unknown, maximum?: number): readonly string[] | null {
  if (!Array.isArray(value) || (maximum !== undefined && value.length > maximum)) return null;
  const parsed: string[] = [];
  for (const entry of value) {
    const item = stringValue(entry);
    if (item === null) return null;
    parsed.push(item);
  }
  return Object.freeze(parsed);
}

function parseQuote(value: unknown): TraderRealtimeQuote | null {
  if (!isRecord(value)) return null;
  const symbol = symbolValue(value["symbol"]);
  const bid = decimalValue(value["bid"]);
  const ask = decimalValue(value["ask"]);
  const providerTimestamp = nullableString(value["providerTimestamp"]);
  const engineTimestamp = stringValue(value["engineTimestamp"]);
  const sequence = stringValue(value["sequence"]);
  if (
    symbol === null ||
    bid === null ||
    ask === null ||
    providerTimestamp === undefined ||
    engineTimestamp === null ||
    sequence === null
  ) {
    return null;
  }
  return Object.freeze({ symbol, bid, ask, providerTimestamp, engineTimestamp, sequence });
}

function parseAccount(value: unknown): TraderRealtimeAccountSnapshot | null {
  if (!isRecord(value)) return null;
  const publicAccountId = stringValue(value["publicAccountId"]);
  const status = value["status"];
  const balance = decimalValue(value["balance"]);
  const riskAvailability = value["riskAvailability"];
  const riskAsOf = nullableString(value["riskAsOf"]);
  const equity = nullableDecimal(value["equity"]);
  const floatingPnl = nullableDecimal(value["floatingPnl"]);
  const usedMargin = nullableDecimal(value["usedMargin"]);
  const freeMargin = nullableDecimal(value["freeMargin"]);
  if (
    publicAccountId === null ||
    typeof status !== "string" ||
    !ACCOUNT_STATUSES.has(status as TraderRealtimeAccountSnapshot["status"]) ||
    balance === null ||
    typeof riskAvailability !== "string" ||
    !RISK_AVAILABILITY.has(riskAvailability as TraderRealtimeAccountSnapshot["riskAvailability"]) ||
    riskAsOf === undefined ||
    equity === undefined ||
    floatingPnl === undefined ||
    usedMargin === undefined ||
    freeMargin === undefined
  ) {
    return null;
  }
  return Object.freeze({
    publicAccountId,
    status: status as TraderRealtimeAccountSnapshot["status"],
    balance,
    riskAvailability: riskAvailability as TraderRealtimeAccountSnapshot["riskAvailability"],
    riskAsOf,
    equity,
    floatingPnl,
    usedMargin,
    freeMargin,
  });
}

function parseArray<Item>(
  value: unknown,
  parser: (entry: unknown) => Item | null,
): readonly Item[] | null {
  if (!Array.isArray(value)) return null;
  const items: Item[] = [];
  for (const entry of value) {
    const item = parser(entry);
    if (item === null) return null;
    items.push(item);
  }
  return Object.freeze(items);
}

export function parseTraderRealtimeFrame(raw: string): TraderRealtimeServerFrame | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed["v"] !== 1 || typeof parsed["type"] !== "string") return null;

  if (parsed["type"] === "AUTH_OK") {
    const accounts = stringArray(parsed["accounts"]);
    return accounts === null ? null : Object.freeze({ v: 1, type: "AUTH_OK", accounts });
  }
  if (parsed["type"] === "SNAPSHOT") {
    const accounts = parseArray(parsed["accounts"], parseAccount);
    const quotes = parseArray(parsed["quotes"], parseQuote);
    return accounts === null || quotes === null
      ? null
      : Object.freeze({ v: 1, type: "SNAPSHOT", accounts, quotes });
  }
  if (parsed["type"] === "QUOTE") {
    const quote = parseQuote(parsed["quote"]);
    return quote === null ? null : Object.freeze({ v: 1, type: "QUOTE", quote });
  }
  if (parsed["type"] === "ACCOUNT_RISK") {
    const account = parseAccount(parsed["account"]);
    return account === null ? null : Object.freeze({ v: 1, type: "ACCOUNT_RISK", account });
  }
  if (parsed["type"] === "ACCOUNT_STATUS") {
    const publicAccountId = stringValue(parsed["publicAccountId"]);
    const status = parsed["status"];
    if (
      publicAccountId === null ||
      typeof status !== "string" ||
      !ACCOUNT_STATUSES.has(status as TraderRealtimeAccountSnapshot["status"])
    ) {
      return null;
    }
    return Object.freeze({
      v: 1,
      type: "ACCOUNT_STATUS",
      publicAccountId,
      status: status as TraderRealtimeAccountSnapshot["status"],
    });
  }
  if (parsed["type"] === "RISK_BREACH") {
    const publicAccountId = stringValue(parsed["publicAccountId"]);
    const riskBreachId = stringValue(parsed["riskBreachId"]);
    const triggeredRuleIds = stringArray(parsed["triggeredRuleIds"]);
    const detectedAt = stringValue(parsed["detectedAt"]);
    if (
      publicAccountId === null ||
      parsed["status"] !== "BREACH_PROCESSING" ||
      riskBreachId === null ||
      triggeredRuleIds === null ||
      detectedAt === null
    ) {
      return null;
    }
    return Object.freeze({
      v: 1,
      type: "RISK_BREACH",
      publicAccountId,
      status: "BREACH_PROCESSING",
      riskBreachId,
      triggeredRuleIds,
      detectedAt,
    });
  }
  if (parsed["type"] === "ERROR") {
    const code = stringValue(parsed["code"]);
    const message = stringValue(parsed["message"]);
    return code === null || message === null
      ? null
      : Object.freeze({ v: 1, type: "ERROR", code, message });
  }
  return null;
}

function quoteEqual(left: TraderRealtimeQuote | undefined, right: TraderRealtimeQuote): boolean {
  return (
    left?.bid === right.bid &&
    left.ask === right.ask &&
    left.providerTimestamp === right.providerTimestamp &&
    left.engineTimestamp === right.engineTimestamp &&
    left.sequence === right.sequence
  );
}

function accountEqual(
  left: TraderRealtimeAccountSnapshot | undefined,
  right: TraderRealtimeAccountSnapshot,
): boolean {
  return (
    left?.status === right.status &&
    left.balance === right.balance &&
    left.riskAvailability === right.riskAvailability &&
    left.riskAsOf === right.riskAsOf &&
    left.equity === right.equity &&
    left.floatingPnl === right.floatingPnl &&
    left.usedMargin === right.usedMargin &&
    left.freeMargin === right.freeMargin
  );
}

export class TradingRealtimeStore {
  readonly #quotes = new Map<CanonicalTradingSymbol, TraderRealtimeQuote>();
  readonly #accounts = new Map<string, TraderRealtimeAccountSnapshot>();
  readonly #accountStatuses = new Map<string, TraderRealtimeAccountSnapshot["status"]>();
  readonly #breaches = new Map<string, TraderRiskBreachFrame>();
  readonly #connectionListeners = new Set<Listener>();
  readonly #quoteListeners = new Map<CanonicalTradingSymbol, Set<Listener>>();
  readonly #accountListeners = new Map<string, Set<Listener>>();
  readonly #breachListeners = new Map<string, Set<Listener>>();
  #connection: TradingConnectionSnapshot = EMPTY_CONNECTION;

  getConnectionSnapshot = (): TradingConnectionSnapshot => this.#connection;

  subscribeConnection = (listener: Listener): (() => void) => {
    this.#connectionListeners.add(listener);
    return () => this.#connectionListeners.delete(listener);
  };

  getQuote = (symbol: CanonicalTradingSymbol): TraderRealtimeQuote | undefined =>
    this.#quotes.get(symbol);

  subscribeQuote(symbol: CanonicalTradingSymbol, listener: Listener): () => void {
    return this.#subscribe(this.#quoteListeners, symbol, listener);
  }

  getAccount = (publicAccountId: string): TraderRealtimeAccountSnapshot | undefined =>
    this.#accounts.get(publicAccountId);

  getAccountStatus = (
    publicAccountId: string,
  ): TraderRealtimeAccountSnapshot["status"] | undefined =>
    this.#accountStatuses.get(publicAccountId);

  subscribeAccount(publicAccountId: string, listener: Listener): () => void {
    return this.#subscribe(this.#accountListeners, publicAccountId, listener);
  }

  getRiskBreach = (publicAccountId: string): TraderRiskBreachFrame | undefined =>
    this.#breaches.get(publicAccountId);

  subscribeRiskBreach(publicAccountId: string, listener: Listener): () => void {
    return this.#subscribe(this.#breachListeners, publicAccountId, listener);
  }

  setConnection(
    state: TradingConnectionState,
    error: TradingConnectionSnapshot["error"] = null,
  ): void {
    if (
      this.#connection.state === state &&
      this.#connection.error?.code === error?.code &&
      this.#connection.error?.message === error?.message
    ) {
      return;
    }
    this.#connection = Object.freeze({ state, error });
    this.#emit(this.#connectionListeners);
  }

  clearLiveData(): void {
    const quoteSymbols = [...this.#quotes.keys()];
    const accountIds = new Set([...this.#accounts.keys(), ...this.#accountStatuses.keys()]);
    this.#quotes.clear();
    this.#accounts.clear();
    this.#accountStatuses.clear();
    for (const symbol of quoteSymbols) this.#emit(this.#quoteListeners.get(symbol));
    for (const accountId of accountIds) this.#emit(this.#accountListeners.get(accountId));
  }

  removeQuotes(symbols: readonly CanonicalTradingSymbol[]): void {
    for (const symbol of symbols) {
      if (this.#quotes.delete(symbol)) this.#emit(this.#quoteListeners.get(symbol));
    }
  }

  apply(frame: TraderRealtimeServerFrame): void {
    if (frame.type === "SNAPSHOT") {
      for (const account of frame.accounts) this.#setAccount(account);
      for (const quote of frame.quotes) this.#setQuote(quote);
      return;
    }
    if (frame.type === "QUOTE") {
      this.#setQuote(frame.quote);
      return;
    }
    if (frame.type === "ACCOUNT_RISK") {
      this.#setAccount(frame.account);
      return;
    }
    if (frame.type === "ACCOUNT_STATUS") {
      this.#accountStatuses.set(frame.publicAccountId, frame.status);
      const current = this.#accounts.get(frame.publicAccountId);
      if (current !== undefined) {
        this.#accounts.set(
          frame.publicAccountId,
          Object.freeze({ ...current, status: frame.status }),
        );
      }
      if (frame.status === "ACTIVE") this.#breaches.delete(frame.publicAccountId);
      this.#emit(this.#accountListeners.get(frame.publicAccountId));
      this.#emit(this.#breachListeners.get(frame.publicAccountId));
      return;
    }
    if (frame.type === "RISK_BREACH") {
      this.#breaches.set(frame.publicAccountId, frame);
      this.#accountStatuses.set(frame.publicAccountId, "BREACH_PROCESSING");
      this.#emit(this.#breachListeners.get(frame.publicAccountId));
      this.#emit(this.#accountListeners.get(frame.publicAccountId));
      return;
    }
    if (frame.type === "ERROR") {
      this.setConnection(this.#connection.state, { code: frame.code, message: frame.message });
    }
  }

  #setQuote(quote: TraderRealtimeQuote): void {
    if (quoteEqual(this.#quotes.get(quote.symbol), quote)) return;
    this.#quotes.set(quote.symbol, quote);
    this.#emit(this.#quoteListeners.get(quote.symbol));
  }

  #setAccount(account: TraderRealtimeAccountSnapshot): void {
    if (accountEqual(this.#accounts.get(account.publicAccountId), account)) return;
    this.#accounts.set(account.publicAccountId, account);
    this.#accountStatuses.set(account.publicAccountId, account.status);
    if (account.status === "ACTIVE") this.#breaches.delete(account.publicAccountId);
    this.#emit(this.#accountListeners.get(account.publicAccountId));
    this.#emit(this.#breachListeners.get(account.publicAccountId));
  }

  #subscribe<Key>(map: Map<Key, Set<Listener>>, key: Key, listener: Listener): () => void {
    const listeners = map.get(key) ?? new Set<Listener>();
    listeners.add(listener);
    map.set(key, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) map.delete(key);
    };
  }

  #emit(listeners: Set<Listener> | undefined): void {
    if (listeners === undefined) return;
    for (const listener of listeners) listener();
  }
}

export function getPublicRealtimeUrl(
  value: string | undefined = import.meta.env.NEXT_PUBLIC_REALTIME_URL,
  page: Pick<Location, "protocol" | "host"> = window.location,
): string {
  const configured = loadPublicRealtimeConfig({ NEXT_PUBLIC_REALTIME_URL: value }).url;
  const url = new URL(
    configured === ""
      ? (page.protocol === "https:" ? "wss://" : "ws://") + page.host + "/realtime"
      : configured,
  );
  if (page.protocol === "https:" && url.protocol === "ws:") {
    throw new Error("NEXT_PUBLIC_REALTIME_URL must use WSS on an HTTPS page");
  }
  return url.href;
}

interface RealtimeSocket {
  readonly readyState: number;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

interface TradingRealtimeClientOptions {
  readonly url: string;
  readonly store: TradingRealtimeStore;
  readonly requestTicket?: typeof issueRealtimeTicket;
  readonly createSocket?: (url: string) => RealtimeSocket;
  readonly random?: () => number;
  readonly setTimer?: (callback: () => void, milliseconds: number) => ReturnType<typeof setTimeout>;
  readonly clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
  readonly onSessionExpired?: () => void;
  readonly onReady?: (reconnected: boolean) => void;
}

export const REALTIME_RECONNECT_DELAYS_MS = Object.freeze([1000, 2000, 4000, 8000, 16000, 30000]);

export class TradingRealtimeClient {
  readonly #url: string;
  readonly #store: TradingRealtimeStore;
  readonly #requestTicket: typeof issueRealtimeTicket;
  readonly #createSocket: (url: string) => RealtimeSocket;
  readonly #random: () => number;
  readonly #setTimer: NonNullable<TradingRealtimeClientOptions["setTimer"]>;
  readonly #clearTimer: NonNullable<TradingRealtimeClientOptions["clearTimer"]>;
  readonly #onSessionExpired: (() => void) | undefined;
  readonly #onReady: ((reconnected: boolean) => void) | undefined;
  #active = false;
  #authenticated = false;
  #awaitingInitialSnapshot = false;
  #hasConnected = false;
  #attempt = 0;
  #generation = 0;
  #socket: RealtimeSocket | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #symbols: readonly CanonicalTradingSymbol[] = Object.freeze([]);

  constructor(options: TradingRealtimeClientOptions) {
    this.#url = getPublicRealtimeUrl(options.url);
    this.#store = options.store;
    this.#requestTicket = options.requestTicket ?? issueRealtimeTicket;
    this.#createSocket = options.createSocket ?? ((url) => new WebSocket(url));
    this.#random = options.random ?? Math.random;
    this.#setTimer =
      options.setTimer ?? ((callback, milliseconds) => setTimeout(callback, milliseconds));
    this.#clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer));
    this.#onSessionExpired = options.onSessionExpired;
    this.#onReady = options.onReady;
  }

  start(symbols: readonly CanonicalTradingSymbol[]): void {
    if (this.#active) return;
    this.#active = true;
    this.#symbols = this.#normalizeSymbols(symbols);
    this.#store.clearLiveData();
    void this.#connect(false);
  }

  stop(): void {
    if (!this.#active) return;
    this.#active = false;
    this.#generation += 1;
    if (this.#timer !== undefined) this.#clearTimer(this.#timer);
    this.#timer = undefined;
    this.#detachAndClose();
    this.#store.clearLiveData();
    this.#store.setConnection("offline");
  }

  setSymbols(symbols: readonly CanonicalTradingSymbol[]): void {
    const next = this.#normalizeSymbols(symbols);
    const previous = this.#symbols;
    this.#symbols = next;
    if (!this.#authenticated || this.#awaitingInitialSnapshot || this.#socket?.readyState !== 1) {
      return;
    }
    const nextSet = new Set(next);
    const previousSet = new Set(previous);
    const removed = previous.filter((symbol) => !nextSet.has(symbol));
    const added = next.filter((symbol) => !previousSet.has(symbol));
    if (removed.length > 0) {
      this.#send({ v: 1, type: "UNSUBSCRIBE", symbols: removed });
      this.#store.removeQuotes(removed);
    }
    if (added.length > 0) this.#send({ v: 1, type: "SUBSCRIBE", symbols: added });
  }

  async #connect(reconnecting: boolean): Promise<void> {
    const generation = ++this.#generation;
    this.#authenticated = false;
    this.#awaitingInitialSnapshot = false;
    this.#store.clearLiveData();
    this.#store.setConnection(reconnecting ? "reconnecting" : "connecting");
    try {
      const { ticket } = await this.#requestTicket();
      if (!this.#active || generation !== this.#generation) return;
      const socket = this.#createSocket(this.#url);
      this.#socket = socket;
      socket.onopen = () => {
        if (!this.#isCurrent(generation, socket)) return;
        this.#store.setConnection("authenticating");
        socket.send(JSON.stringify({ v: 1, type: "AUTH", token: ticket }));
      };
      socket.onmessage = (event) => {
        if (!this.#isCurrent(generation, socket) || typeof event.data !== "string") return;
        const frame = parseTraderRealtimeFrame(event.data);
        if (frame === null) return;
        if (frame.type === "AUTH_OK") {
          this.#authenticated = true;
          this.#awaitingInitialSnapshot = true;
          this.#store.setConnection("live");
          return;
        }
        if (!this.#authenticated && frame.type !== "ERROR") return;
        this.#store.apply(frame);
        if (frame.type === "SNAPSHOT" && this.#awaitingInitialSnapshot) {
          this.#awaitingInitialSnapshot = false;
          if (this.#symbols.length > 0) {
            this.#send({ v: 1, type: "SUBSCRIBE", symbols: this.#symbols });
          }
          const reconnected = this.#hasConnected;
          this.#hasConnected = true;
          this.#attempt = 0;
          this.#onReady?.(reconnected);
        }
      };
      socket.onerror = () => {
        if (this.#isCurrent(generation, socket)) {
          this.#store.setConnection(this.#store.getConnectionSnapshot().state, {
            code: "REALTIME_CONNECTION_ERROR",
            message: "The realtime connection encountered an error.",
          });
        }
      };
      socket.onclose = () => {
        if (!this.#isCurrent(generation, socket)) return;
        socket.onopen = null;
        socket.onmessage = null;
        socket.onclose = null;
        socket.onerror = null;
        this.#socket = undefined;
        this.#authenticated = false;
        this.#awaitingInitialSnapshot = false;
        this.#scheduleReconnect();
      };
    } catch (error: unknown) {
      if (!this.#active || generation !== this.#generation) return;
      if (error instanceof ApiClientError && error.status === 401) {
        this.#active = false;
        this.#store.setConnection("session-expired", {
          code: error.code ?? "AUTHENTICATION_REQUIRED",
          message: "Your trader session has expired.",
        });
        this.#onSessionExpired?.();
        return;
      }
      this.#store.setConnection(reconnecting ? "reconnecting" : "offline", {
        code:
          error instanceof ApiClientError
            ? (error.code ?? "REALTIME_TICKET_FAILED")
            : "REALTIME_TICKET_FAILED",
        message: "A realtime ticket could not be issued.",
      });
      this.#scheduleReconnect();
    }
  }

  #scheduleReconnect(): void {
    if (!this.#active || this.#timer !== undefined) return;
    const index = Math.min(this.#attempt, REALTIME_RECONNECT_DELAYS_MS.length - 1);
    const baseDelay = REALTIME_RECONNECT_DELAYS_MS[index] ?? 30000;
    const delay = Math.round(baseDelay * (0.9 + this.#random() * 0.2));
    this.#attempt += 1;
    this.#store.clearLiveData();
    this.#store.setConnection("reconnecting");
    this.#timer = this.#setTimer(() => {
      this.#timer = undefined;
      if (this.#active) void this.#connect(true);
    }, delay);
  }

  #send(frame: Readonly<Record<string, unknown>>): void {
    if (this.#socket?.readyState === 1) this.#socket.send(JSON.stringify(frame));
  }

  #isCurrent(generation: number, socket: RealtimeSocket): boolean {
    return this.#active && generation === this.#generation && socket === this.#socket;
  }

  #detachAndClose(): void {
    const socket = this.#socket;
    this.#socket = undefined;
    if (socket === undefined) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    try {
      socket.close(1000, "Trading terminal closed");
    } catch {
      // The socket is already closed; all client references are released above.
    }
  }

  #normalizeSymbols(symbols: readonly CanonicalTradingSymbol[]): readonly CanonicalTradingSymbol[] {
    const unique = [...new Set(symbols)];
    if (unique.length > 30) throw new Error("Realtime subscriptions are limited to 30 symbols");
    return Object.freeze(unique);
  }
}
