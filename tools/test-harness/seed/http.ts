import { request } from "node:http";

export interface HttpResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly json: unknown;
}

/** Cookie-jar client for one trader: CSRF double-submit and the allowlisted Origin. */
export class TraderSession {
  readonly #cookies = new Map<string, string>();
  constructor(
    private readonly apiUrl: string,
    private readonly origin: string,
  ) {}

  send(
    method: string,
    path: string,
    body?: unknown,
    extraHeaders: Readonly<Record<string, string>> = {},
  ): Promise<HttpResponse> {
    const url = new URL(`${this.apiUrl}${path}`);
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const csrf = this.#cookies.get("pf_csrf");
    const headers: Record<string, string | number> = { origin: this.origin, ...extraHeaders };
    if (payload !== undefined) {
      headers["content-type"] = "application/json";
      headers["content-length"] = Buffer.byteLength(payload);
    }
    if (this.#cookies.size)
      headers["cookie"] = [...this.#cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    if (method !== "GET" && csrf) headers["x-csrf-token"] = csrf;
    return new Promise((resolve, reject) => {
      const req = request(
        { host: url.hostname, port: url.port, method, path: url.pathname + url.search, headers },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
          res.on("end", () => {
            for (const line of [res.headers["set-cookie"] ?? []].flat()) {
              const [pair = ""] = line.split(";");
              const at = pair.indexOf("=");
              if (at > 0) this.#cookies.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim());
            }
            const text = Buffer.concat(chunks).toString("utf8");
            let json: unknown;
            try {
              json = JSON.parse(text);
            } catch {
              json = text;
            }
            resolve({ status: res.statusCode ?? 0, headers: res.headers, json });
          });
        },
      );
      req.on("error", reject);
      if (payload !== undefined) req.write(payload);
      req.end();
    });
  }
}

export function postRaw(
  apiUrl: string,
  path: string,
  body: string,
  headers: Readonly<Record<string, string>>,
): Promise<number> {
  const url = new URL(`${apiUrl}${path}`);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: url.hostname,
        port: url.port,
        method: "POST",
        path: url.pathname + url.search,
        headers: {
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
          ...headers,
        },
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode ?? 0));
      },
    );
    req.on("error", reject);
    req.write(body);
    req.end();
  });
}

/** Runs `work` over `items` with at most `limit` in flight; rejects on the first failure. */
export async function pool<T>(
  items: readonly T[],
  limit: number,
  work: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      await work(items[index] as T, index);
    }
  });
  await Promise.all(workers);
}
