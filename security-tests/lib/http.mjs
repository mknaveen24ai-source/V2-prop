// Raw HTTP client: sends the request path byte-for-byte (no URL normalisation), any Host header,
// and keeps a per-client cookie jar. fetch() cannot do either, which matters for proxy tests.
import { request } from "node:http";

export function rawRequest(base, { method = "GET", path, headers = {}, body, localAddress } = {}) {
  const url = new URL(base);
  const payload =
    body === undefined
      ? undefined
      : Buffer.isBuffer(body) || typeof body === "string"
        ? body
        : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: url.hostname,
        port: url.port,
        // A second loopback address (127.0.0.2) stands in for a client outside an IP allowlist.
        ...(localAddress ? { localAddress } : {}),
        method,
        path,
        headers: {
          ...(payload !== undefined && typeof body === "object" && !Buffer.isBuffer(body)
            ? { "content-type": "application/json" }
            : {}),
          ...(payload !== undefined ? { "content-length": Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json;
          try {
            json = JSON.parse(text);
          } catch {
            json = undefined;
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

/** Browser-like session against one origin: cookies, CSRF double-submit, Origin header. */
export class Client {
  constructor({ base, origin, host, csrfCookie = "pf_csrf", csrfHeader = "x-csrf-token" }) {
    this.base = base;
    this.origin = origin;
    this.host = host;
    this.csrfCookie = csrfCookie;
    this.csrfHeader = csrfHeader;
    this.cookies = new Map();
  }

  cookieHeader() {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }

  absorb(headers) {
    for (const line of [headers["set-cookie"] ?? []].flat()) {
      const [pair, ...attributes] = line.split(";");
      const index = pair.indexOf("=");
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      const expired = attributes.some(
        (a) => /max-age=0\b/i.test(a) || /expires=thu, 01 jan 1970/i.test(a),
      );
      if (expired || value === "") this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  async send(method, path, { body, headers = {}, csrf = true, origin = true, localAddress } = {}) {
    const mutation = !["GET", "HEAD", "OPTIONS"].includes(method);
    const csrfValue = this.cookies.get(this.csrfCookie);
    const response = await rawRequest(this.base, {
      method,
      path,
      body,
      localAddress,
      headers: {
        ...(this.host ? { host: this.host } : {}),
        ...(origin && this.origin ? { origin: this.origin } : {}),
        ...(this.cookies.size ? { cookie: this.cookieHeader() } : {}),
        ...(mutation && csrf && csrfValue ? { [this.csrfHeader]: csrfValue } : {}),
        ...headers,
      },
    });
    this.absorb(response.headers);
    return response;
  }

  get(path, options) {
    return this.send("GET", path, options);
  }
  post(path, body, options = {}) {
    return this.send("POST", path, { ...options, body });
  }
  put(path, body, options = {}) {
    return this.send("PUT", path, { ...options, body });
  }
  patch(path, body, options = {}) {
    return this.send("PATCH", path, { ...options, body });
  }
  delete(path, options) {
    return this.send("DELETE", path, options);
  }
}
