import {
  newsReviewSchema,
  newsAuditSchema,
  newsBlackoutSchema,
  type NewsDraft,
  type NewsPublish,
} from "@propfirm/contracts";
import { adminClient, AdminApiError } from "./api-client";
const api = "/api/v1/admin/news-calendar";
async function request(
  path: string,
  method: "GET" | "POST" = "GET",
  json?: unknown,
  proof?: string,
  signal?: AbortSignal,
) {
  return adminClient.request(api + path, {
    method,
    authenticated: true,
    ...(json === undefined ? {} : { json }),
    ...(proof ? { headers: { "x-admin-reauth-proof": proof } } : {}),
    ...(signal ? { signal } : {}),
  });
}
function parse<T>(
  schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false } },
  value: unknown,
): T {
  const result = schema.safeParse(value);
  if (!result.success)
    throw new AdminApiError(200, "INVALID_RESPONSE", "Invalid calendar response.");
  return result.data;
}
export const listNewsWeeks = async (offset: number, signal?: AbortSignal) =>
  parse(
    newsReviewSchema.array(),
    await request(`?offset=${offset}`, "GET", undefined, undefined, signal),
  );
export const saveNewsDraft = async (input: NewsDraft) =>
  parse(newsReviewSchema, await request("/draft", "POST", input));
export const reviewNewsWeek = async (week: string) =>
  parse(newsReviewSchema, await request(`/${encodeURIComponent(week)}/review`));
export const publishNewsWeek = async (week: string, input: NewsPublish, proof: string) =>
  parse(
    newsReviewSchema,
    await request(`/${encodeURIComponent(week)}/publish`, "POST", input, proof),
  );
export const newsHistory = async (week: string, offset: number) =>
  parse(
    newsAuditSchema.array(),
    await request(`/${encodeURIComponent(week)}/history?offset=${offset}`),
  );

export const upcomingNews = async (signal?: AbortSignal) =>
  parse(
    newsBlackoutSchema.array(),
    await request("/upcoming", "GET", undefined, undefined, signal),
  );
