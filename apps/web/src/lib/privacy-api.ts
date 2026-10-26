import { ApiClientError, createPublicApiClient, getPublicApiBaseUrl } from "./api-client";

/** L-02: the trader's own data-subject requests (export and erasure). */
export type ExportStatus = "REQUESTED" | "PROCESSING" | "READY" | "EXPIRED" | "FAILED";

export interface DataExport {
  readonly id: string;
  readonly status: ExportStatus;
  readonly requestedAt: string;
  readonly readyAt: string | null;
  readonly expiresAt: string | null;
  readonly downloadCount: number;
  readonly failureCode: string | null;
}

export interface ErasureStatus {
  readonly id: string;
  readonly status: "REQUESTED" | "APPROVED" | "REJECTED" | "COMPLETED";
  readonly requestedAt: string;
  readonly completedAt: string | null;
}

const EXPORT_STATUSES: readonly string[] = [
  "REQUESTED",
  "PROCESSING",
  "READY",
  "EXPIRED",
  "FAILED",
];
const ERASURE_STATUSES: readonly string[] = ["REQUESTED", "APPROVED", "REJECTED", "COMPLETED"];

function invalidResponse(): ApiClientError {
  return new ApiClientError({
    status: 200,
    code: "INVALID_RESPONSE",
    message: "The service returned an invalid response.",
    validation: undefined,
  });
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalidResponse();
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  if (typeof value !== "string") throw invalidResponse();
  return value;
}

function nullableText(value: unknown): string | null {
  return value === null ? null : text(value);
}

function parseExport(value: unknown): DataExport {
  const row = record(value);
  const status = text(row["status"]);
  const downloads = row["downloadCount"];
  if (!EXPORT_STATUSES.includes(status) || typeof downloads !== "number") throw invalidResponse();
  return {
    id: text(row["id"]),
    status: status as ExportStatus,
    requestedAt: text(row["requestedAt"]),
    readyAt: nullableText(row["readyAt"]),
    expiresAt: nullableText(row["expiresAt"]),
    downloadCount: downloads,
    failureCode: nullableText(row["failureCode"]),
  };
}

function parseErasure(value: unknown): ErasureStatus {
  const row = record(value);
  const status = text(row["status"]);
  if (!ERASURE_STATUSES.includes(status)) throw invalidResponse();
  return {
    id: text(row["id"]),
    status: status as ErasureStatus["status"],
    requestedAt: text(row["requestedAt"]),
    completedAt: row["completedAt"] === undefined ? null : nullableText(row["completedAt"]),
  };
}

async function read(
  path: string,
  init: Parameters<ReturnType<typeof createPublicApiClient>["request"]>[1] = {},
) {
  const body = await createPublicApiClient().request<unknown>(`/api/v1/${path}`, init);
  return record(body)["data"];
}

export async function listDataExports(): Promise<readonly DataExport[]> {
  const data = await read("privacy/exports");
  if (!Array.isArray(data)) throw invalidResponse();
  return data.map(parseExport);
}

/** Asking again while one is queued returns that one; the password is checked again on the server. */
export async function requestDataExport(password: string): Promise<DataExport> {
  return parseExport(await read("privacy/exports", { method: "POST", json: { password } }));
}

/** The download is a plain signed-in GET: the browser sends the session cookie. */
export function dataExportDownloadUrl(exportId: string): string {
  return `${getPublicApiBaseUrl()}/api/v1/privacy/exports/${encodeURIComponent(exportId)}/download`;
}

export async function getErasureStatus(): Promise<ErasureStatus | null> {
  const data = await read("privacy/erasure");
  return data === null ? null : parseErasure(data);
}

export async function requestErasure(input: {
  password: string;
  note?: string;
}): Promise<ErasureStatus> {
  return parseErasure(await read("privacy/erasure", { method: "POST", json: input }));
}
