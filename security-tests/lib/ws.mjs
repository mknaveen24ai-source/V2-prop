import { WebSocket } from "ws";
import { state } from "./stack.mjs";

/** Opens a WS to the Engine's /realtime through Caddy (trader host) and collects frames. */
export function connect({ origin = state.origins.trader, path = "/realtime", headers = {} } = {}) {
  const url = `${state.urls.caddyTrader.replace("http", "ws")}${path}`;
  const host = new URL(state.origins.trader).host;
  const socket = new WebSocket(url, { headers: { host, origin, ...headers } });
  const frames = [];
  const closed = new Promise((resolve) =>
    socket.on("close", (code, reason) => resolve({ code, reason: reason.toString() })),
  );
  socket.on("message", (data) => {
    try {
      frames.push(JSON.parse(data.toString()));
    } catch {
      frames.push({ raw: data.toString() });
    }
  });
  const open = new Promise((resolve, reject) => {
    socket.on("open", () => resolve(socket));
    socket.on("error", reject);
  });
  return { socket, frames, open, closed };
}

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export async function closeInfo(session, ms = 1500) {
  return Promise.race([session.closed, wait(ms).then(() => null)]);
}
