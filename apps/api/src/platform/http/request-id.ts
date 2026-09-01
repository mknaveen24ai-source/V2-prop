import { randomUUID } from "node:crypto";

export const REQUEST_ID_HEADER = "x-request-id";
const REQUEST_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{15,127}$/;

export function authoritativeRequestId(candidate: unknown): string {
  if (typeof candidate === "string" && REQUEST_ID_PATTERN.test(candidate)) return candidate;
  return randomUUID();
}

export interface RequestWithId {
  requestId?: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
}

export interface ResponseWithHeader {
  setHeader(name: string, value: string): void;
}

export function attachRequestId(request: RequestWithId, response: ResponseWithHeader): string {
  const requestId = authoritativeRequestId(request.headers[REQUEST_ID_HEADER]);
  request.requestId = requestId;
  response.setHeader("X-Request-Id", requestId);
  return requestId;
}
