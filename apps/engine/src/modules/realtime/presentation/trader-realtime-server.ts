import type { Server } from "node:http";
import type { Socket } from "node:net";
import { randomUUID } from "node:crypto";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import type { LaunchSymbolRegistry } from "@propfirm/providers";
import {
  TRADER_REALTIME_PROTOCOL_VERSION,
  parseTraderRealtimeClientFrame,
  realtimeFrame,
  type TraderRealtimeClientFrame,
} from "../domain/index.js";
import type {
  TraderRealtimeAuthenticatorPort,
  TraderRealtimeBroadcaster,
} from "../application/index.js";

interface ConnectionState {
  readonly clientId: string;
  readonly socket: WebSocket;
  authTimer: NodeJS.Timeout | undefined;
  authenticated: boolean;
  authenticating: boolean;
  alive: boolean;
}

export interface TraderRealtimeServerOptions {
  readonly server: Server;
  readonly authenticator: TraderRealtimeAuthenticatorPort;
  readonly broadcaster: TraderRealtimeBroadcaster;
  readonly symbolRegistry: LaunchSymbolRegistry;
  readonly path: string;
  readonly allowedOrigins: readonly string[];
  readonly authTimeoutMilliseconds: number;
  readonly heartbeatIntervalMilliseconds: number;
  readonly maximumInboundBytes: number;
  readonly createClientId?: () => string;
}

export class TraderRealtimeServer {
  readonly #webSocketServer: WebSocketServer;
  readonly #connections = new Map<WebSocket, ConnectionState>();
  readonly #createClientId: () => string;
  #heartbeatTimer: NodeJS.Timeout | undefined;
  #accepting = false;
  #stopped = false;

  constructor(private readonly options: TraderRealtimeServerOptions) {
    if (
      !Number.isSafeInteger(options.authTimeoutMilliseconds) ||
      options.authTimeoutMilliseconds < 1 ||
      !Number.isSafeInteger(options.heartbeatIntervalMilliseconds) ||
      options.heartbeatIntervalMilliseconds < 1 ||
      !Number.isSafeInteger(options.maximumInboundBytes) ||
      options.maximumInboundBytes < 1 ||
      options.allowedOrigins.length === 0
    ) {
      throw new Error("Realtime connection limits and allowed origins must be configured");
    }
    this.#createClientId = options.createClientId ?? randomUUID;
    this.#webSocketServer = new WebSocketServer({
      noServer: true,
      maxPayload: options.maximumInboundBytes,
      perMessageDeflate: false,
      clientTracking: true,
    });
    this.#webSocketServer.on("connection", (socket) => this.#onConnection(socket));
    this.#webSocketServer.on("error", () => this.#failServer());
  }

  get connectionCount(): number {
    return this.#connections.size;
  }

  start(): void {
    if (this.#accepting || this.#stopped) return;
    this.#accepting = true;
    this.options.server.on("upgrade", this.#handleUpgrade);
    this.#heartbeatTimer = setInterval(
      () => this.#heartbeat(),
      this.options.heartbeatIntervalMilliseconds,
    );
    this.#heartbeatTimer.unref();
  }

  async stop(): Promise<void> {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#accepting = false;
    this.options.server.off("upgrade", this.#handleUpgrade);
    if (this.#heartbeatTimer !== undefined) clearInterval(this.#heartbeatTimer);
    this.#heartbeatTimer = undefined;
    for (const state of [...this.#connections.values()]) {
      this.#cleanup(state);
      try {
        state.socket.close(1001, "Engine shutting down");
      } catch {
        // Termination below releases any socket that cannot close cleanly.
      }
      try {
        state.socket.terminate();
      } catch {
        // The socket is already detached from all Engine state.
      }
    }
    await new Promise<void>((resolve, reject) => {
      this.#webSocketServer.close((error) => {
        if (error === undefined) resolve();
        else reject(error);
      });
    });
  }

  readonly #handleUpgrade = (
    request: Parameters<WebSocketServer["handleUpgrade"]>[0],
    socket: Socket,
    head: Buffer,
  ) => {
    if (!this.#accepting) {
      socket.destroy();
      return;
    }
    let pathname: string;
    try {
      pathname = new URL(request.url ?? "", "http://engine.internal").pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname !== this.options.path) {
      socket.destroy();
      return;
    }
    const origin = request.headers.origin;
    if (typeof origin !== "string" || !this.options.allowedOrigins.includes(origin)) {
      try {
        socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      } finally {
        socket.destroy();
      }
      return;
    }
    this.#webSocketServer.handleUpgrade(request, socket, head, (webSocket) => {
      this.#webSocketServer.emit("connection", webSocket, request);
    });
  };

  #onConnection(socket: WebSocket): void {
    if (!this.#accepting) {
      try {
        socket.close(1013, "Engine realtime is unavailable");
      } catch {
        // Termination below is the shutdown-race cleanup path.
      }
      try {
        socket.terminate();
      } catch {
        // The upgrade-race socket was never attached to Engine state.
      }
      return;
    }
    const state: ConnectionState = {
      clientId: this.#createClientId(),
      socket,
      authTimer: undefined,
      authenticated: false,
      authenticating: false,
      alive: true,
    };
    this.#connections.set(socket, state);
    state.authTimer = setTimeout(() => {
      if (!state.authenticated) this.#closeUnauthenticated(state, "AUTH_TIMEOUT");
    }, this.options.authTimeoutMilliseconds);
    state.authTimer.unref();
    socket.on("message", (data, isBinary) => {
      void this.#onMessage(state, data, isBinary).catch(() => this.#internalFailure(state));
    });
    socket.on("pong", () => {
      state.alive = true;
      if (state.authenticated) this.options.broadcaster.flushClient(state.clientId);
    });
    socket.on("close", () => this.#cleanup(state));
    socket.on("error", () => {
      this.#cleanup(state);
      try {
        socket.terminate();
      } catch {
        // Cleanup above already detached the failed socket from Engine state.
      }
    });
  }

  async #onMessage(state: ConnectionState, data: RawData, isBinary: boolean): Promise<void> {
    if (!this.#connections.has(state.socket)) return;
    if (isBinary) {
      this.#protocolFailure(state, "BINARY_FRAME_REJECTED", "Binary frames are unsupported");
      return;
    }
    let frame: TraderRealtimeClientFrame;
    try {
      frame = parseTraderRealtimeClientFrame(this.#text(data));
    } catch {
      this.#protocolFailure(state, "MALFORMED_FRAME", "Malformed realtime frame");
      return;
    }

    if (!state.authenticated) {
      if (frame.type !== "AUTH" || state.authenticating) {
        this.#closeUnauthenticated(state, "AUTH_REQUIRED");
        return;
      }
      await this.#authenticate(state, frame.token);
      return;
    }
    if (frame.type === "AUTH") {
      this.#protocolFailure(state, "ALREADY_AUTHENTICATED", "Connection is already authenticated");
      return;
    }
    const invalid = frame.symbols.find((symbol) => {
      const entry = this.options.symbolRegistry.getByCanonical(symbol);
      return entry === undefined || !entry.enabled;
    });
    if (invalid !== undefined) {
      this.options.broadcaster.sendError(
        state.clientId,
        "UNKNOWN_SYMBOL",
        "Subscription contains an unknown canonical symbol",
      );
      return;
    }
    if (frame.type === "SUBSCRIBE") {
      this.options.broadcaster.subscribe(state.clientId, frame.symbols);
      this.options.broadcaster.sendSnapshot(state.clientId);
    } else {
      this.options.broadcaster.unsubscribe(state.clientId, frame.symbols);
    }
  }

  async #authenticate(state: ConnectionState, token: string): Promise<void> {
    state.authenticating = true;
    try {
      const authentication = await this.options.authenticator.authenticate(token);
      if (
        !this.#accepting ||
        !this.#connections.has(state.socket) ||
        state.socket.readyState !== WebSocket.OPEN
      ) {
        return;
      }
      this.options.broadcaster.registerClient(
        state.clientId,
        state.socket,
        authentication.accountIds,
      );
      state.authenticated = true;
      if (state.authTimer !== undefined) clearTimeout(state.authTimer);
      state.authTimer = undefined;
      this.options.broadcaster.sendAuthOk(state.clientId);
      this.options.broadcaster.sendSnapshot(state.clientId);
    } catch {
      this.#closeUnauthenticated(state, "AUTH_FAILED");
    } finally {
      state.authenticating = false;
    }
  }

  #heartbeat(): void {
    for (const state of this.#connections.values()) {
      if (!state.alive) {
        try {
          state.socket.terminate();
        } catch {
          this.#cleanup(state);
        }
        continue;
      }
      state.alive = false;
      try {
        state.socket.ping();
        if (state.authenticated) this.options.broadcaster.flushClient(state.clientId);
      } catch {
        try {
          state.socket.terminate();
        } catch {
          this.#cleanup(state);
        }
      }
    }
  }

  #protocolFailure(state: ConnectionState, code: string, message: string): void {
    if (state.authenticated) {
      try {
        this.options.broadcaster.sendError(state.clientId, code, message);
      } catch {
        // Closing remains the authoritative cleanup path.
      }
    } else {
      this.#sendDirectError(state.socket, code, message);
    }
    this.#cleanup(state);
    try {
      state.socket.close(1007, "Invalid realtime frame");
    } catch {
      // The connection was detached before attempting the close handshake.
    }
  }

  #closeUnauthenticated(state: ConnectionState, code: string): void {
    this.#sendDirectError(state.socket, code, "Trader authentication is required");
    this.#cleanup(state);
    try {
      state.socket.close(4401, "Trader authentication failed");
    } catch {
      // The connection was detached before attempting the close handshake.
    }
  }

  #sendDirectError(socket: WebSocket, code: string, message: string): void {
    if (socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(
        realtimeFrame({
          v: TRADER_REALTIME_PROTOCOL_VERSION,
          type: "ERROR",
          code,
          message,
        }),
      );
    } catch {
      // Connection close/timeout remains fail-safe.
    }
  }

  #internalFailure(state: ConnectionState): void {
    this.#cleanup(state);
    try {
      state.socket.close(1011, "Realtime connection failed safely");
    } catch {
      // Termination below is the final socket cleanup path.
    }
    try {
      state.socket.terminate();
    } catch {
      // The connection has already been detached from all Engine state.
    }
  }

  #failServer(): void {
    this.#accepting = false;
    this.options.server.off("upgrade", this.#handleUpgrade);
    if (this.#heartbeatTimer !== undefined) clearInterval(this.#heartbeatTimer);
    this.#heartbeatTimer = undefined;
    for (const state of [...this.#connections.values()]) this.#internalFailure(state);
  }

  #cleanup(state: ConnectionState): void {
    if (!this.#connections.delete(state.socket)) return;
    if (state.authTimer !== undefined) clearTimeout(state.authTimer);
    state.authTimer = undefined;
    if (state.authenticated) this.options.broadcaster.removeClient(state.clientId);
  }

  #text(data: RawData): string {
    if (Array.isArray(data)) return Buffer.concat(data).toString("utf8");
    if (data instanceof ArrayBuffer) return Buffer.from(new Uint8Array(data)).toString("utf8");
    return data.toString("utf8");
  }
}
