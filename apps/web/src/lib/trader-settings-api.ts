import { ApiClientError, createPublicApiClient, type ApiClient } from "./api-client";

export const TRADER_TICKET_CATEGORIES = [
  "TRADING",
  "CHALLENGE",
  "ACCOUNT",
  "KYC",
  "PAYOUT",
  "PAYMENT",
  "COMPETITION",
  "TECHNICAL",
  "GENERAL",
] as const;

export const TRADER_TICKET_STATUSES = [
  "NEW",
  "OPEN",
  "WAITING_ON_CUSTOMER",
  "WAITING_INTERNAL",
  "ESCALATED",
  "RESOLVED",
  "CLOSED",
] as const;

export type TraderTicketCategory = (typeof TRADER_TICKET_CATEGORIES)[number];
export type TraderTicketStatus = (typeof TRADER_TICKET_STATUSES)[number];

export interface TraderProfileDetails {
  readonly displayNumber: string;
  readonly email: string;
  readonly emailVerifiedAt: string | null;
  readonly status: string;
  readonly profile: Readonly<{
    firstName: string;
    lastName: string | null;
    countryCode: string | null;
    marketingConsent: boolean | null;
  }> | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly version: string;
}

export interface TraderSecurityEvent {
  readonly eventType: string;
  readonly success: boolean;
  readonly createdAt: string;
}

export interface TraderSecurityOverview {
  readonly activeSessionCount: number;
  readonly recentSecurityEvents: readonly TraderSecurityEvent[];
}

export interface TraderSession {
  readonly id: string;
  readonly deviceId: string | null;
  readonly userAgent: string | null;
  readonly createdIp: string | null;
  readonly lastIp: string | null;
  readonly createdAt: string;
  readonly lastActiveAt: string;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
}

export interface TraderTicketSummary {
  readonly id: string;
  readonly publicTicketId: string;
  readonly category: TraderTicketCategory;
  readonly priority: string;
  readonly status: TraderTicketStatus;
  readonly subject: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly resolvedAt: string | null;
  readonly closedAt: string | null;
  readonly version: string;
}

export interface TraderTicketMessage {
  readonly id: string;
  readonly authorType: "TRADER" | "SUPPORT";
  readonly body: string;
  readonly createdAt: string;
}

export interface TraderTicketDetail extends TraderTicketSummary {
  readonly messages: readonly TraderTicketMessage[];
}

export interface UpdateTraderProfileInput {
  readonly firstName?: string;
  readonly lastName?: string;
  readonly countryCode?: string;
  readonly marketingConsent?: boolean;
}

export interface CreateTraderTicketInput {
  readonly category: TraderTicketCategory;
  readonly subject: string;
  readonly description: string;
}

function invalidResponse(): ApiClientError {
  return new ApiClientError({
    status: 200,
    code: "INVALID_RESPONSE",
    message: "The service returned an invalid response.",
    validation: undefined,
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw invalidResponse();
  return value;
}

function envelopeData(value: unknown): unknown {
  return record(value)["data"];
}

function stringField(value: Record<string, unknown>, key: string): string {
  const field = value[key];
  if (typeof field !== "string" || field.length === 0) throw invalidResponse();
  return field;
}

function optionalTextField(value: Record<string, unknown>, key: string): string | null {
  const field = value[key];
  if (field === null) return null;
  if (typeof field !== "string") throw invalidResponse();
  return field;
}

function booleanField(value: Record<string, unknown>, key: string): boolean {
  const field = value[key];
  if (typeof field !== "boolean") throw invalidResponse();
  return field;
}

function optionalBooleanField(value: Record<string, unknown>, key: string): boolean | null {
  const field = value[key];
  if (field === null) return null;
  if (typeof field !== "boolean") throw invalidResponse();
  return field;
}

function numberField(value: Record<string, unknown>, key: string): number {
  const field = value[key];
  if (typeof field !== "number" || !Number.isFinite(field)) throw invalidResponse();
  return field;
}

function parseCategory(value: unknown): TraderTicketCategory {
  if (
    typeof value !== "string" ||
    !TRADER_TICKET_CATEGORIES.includes(value as TraderTicketCategory)
  ) {
    throw invalidResponse();
  }
  return value as TraderTicketCategory;
}

function parseStatus(value: unknown): TraderTicketStatus {
  if (typeof value !== "string" || !TRADER_TICKET_STATUSES.includes(value as TraderTicketStatus)) {
    throw invalidResponse();
  }
  return value as TraderTicketStatus;
}

function parseProfile(value: unknown): TraderProfileDetails {
  const result = record(value);
  const rawProfile = result["profile"];
  const profile =
    rawProfile === null
      ? null
      : (() => {
          const item = record(rawProfile);
          return Object.freeze({
            firstName: stringField(item, "firstName"),
            lastName: optionalTextField(item, "lastName"),
            countryCode: optionalTextField(item, "countryCode"),
            marketingConsent: optionalBooleanField(item, "marketingConsent"),
          });
        })();

  return Object.freeze({
    displayNumber: stringField(result, "displayNumber"),
    email: stringField(result, "email"),
    emailVerifiedAt: optionalTextField(result, "emailVerifiedAt"),
    status: stringField(result, "status"),
    profile,
    createdAt: stringField(result, "createdAt"),
    updatedAt: stringField(result, "updatedAt"),
    version: stringField(result, "version"),
  });
}

function parseSecurityOverview(value: unknown): TraderSecurityOverview {
  const result = record(value);
  const events = result["recentSecurityEvents"];
  if (!Array.isArray(events)) throw invalidResponse();

  return Object.freeze({
    activeSessionCount: numberField(result, "activeSessionCount"),
    recentSecurityEvents: Object.freeze(
      events.map((event) => {
        const item = record(event);
        return Object.freeze({
          eventType: stringField(item, "eventType"),
          success: booleanField(item, "success"),
          createdAt: stringField(item, "createdAt"),
        });
      }),
    ),
  });
}

function parseSession(value: unknown): TraderSession {
  const item = record(value);
  return Object.freeze({
    id: stringField(item, "id"),
    deviceId: optionalTextField(item, "device_id"),
    userAgent: optionalTextField(item, "user_agent"),
    createdIp: optionalTextField(item, "created_ip"),
    lastIp: optionalTextField(item, "last_ip"),
    createdAt: stringField(item, "created_at"),
    lastActiveAt: stringField(item, "last_active_at"),
    expiresAt: stringField(item, "expires_at"),
    revokedAt: optionalTextField(item, "revoked_at"),
  });
}

function parseTicket(value: unknown): TraderTicketSummary {
  const item = record(value);
  return Object.freeze({
    id: stringField(item, "id"),
    publicTicketId: stringField(item, "publicTicketId"),
    category: parseCategory(item["category"]),
    priority: stringField(item, "priority"),
    status: parseStatus(item["status"]),
    subject: stringField(item, "subject"),
    createdAt: stringField(item, "createdAt"),
    updatedAt: stringField(item, "updatedAt"),
    resolvedAt: optionalTextField(item, "resolvedAt"),
    closedAt: optionalTextField(item, "closedAt"),
    version: stringField(item, "version"),
  });
}

function parseTicketMessage(value: unknown): TraderTicketMessage {
  const row = record(value);
  const authorType = stringField(row, "authorType");
  if (authorType !== "TRADER" && authorType !== "SUPPORT") throw invalidResponse();
  if (stringField(row, "visibility") !== "CUSTOMER_VISIBLE") throw invalidResponse();
  return Object.freeze({
    id: stringField(row, "id"),
    authorType,
    body: stringField(row, "body"),
    createdAt: stringField(row, "createdAt"),
  });
}

function parseTicketDetail(value: unknown): TraderTicketDetail {
  const item = record(value);
  const messages = item["messages"];
  if (!Array.isArray(messages)) throw invalidResponse();

  return Object.freeze({
    ...parseTicket(item),
    messages: Object.freeze(messages.map(parseTicketMessage)),
  });
}

function parseConfirmation(value: unknown, key: "revoked" | "loggedOut"): void {
  if (record(value)[key] !== true) throw invalidResponse();
}

export async function getTraderProfile(
  client: ApiClient = createPublicApiClient(),
): Promise<TraderProfileDetails> {
  return parseProfile(envelopeData(await client.request<unknown>("/api/v1/me/profile")));
}

export async function updateTraderProfile(
  input: UpdateTraderProfileInput,
  client: ApiClient = createPublicApiClient(),
): Promise<TraderProfileDetails> {
  const response = await client.request<unknown>("/api/v1/me/profile", {
    method: "PATCH",
    json: input,
  });
  return parseProfile(envelopeData(response));
}

export async function getTraderSecurityOverview(
  client: ApiClient = createPublicApiClient(),
): Promise<TraderSecurityOverview> {
  return parseSecurityOverview(envelopeData(await client.request<unknown>("/api/v1/me/security")));
}

export async function listTraderSessions(
  client: ApiClient = createPublicApiClient(),
): Promise<readonly TraderSession[]> {
  const data = envelopeData(await client.request<unknown>("/api/v1/auth/sessions"));
  if (!Array.isArray(data)) throw invalidResponse();
  return Object.freeze(data.map(parseSession));
}

export async function revokeTraderSession(
  sessionId: string,
  client: ApiClient = createPublicApiClient(),
): Promise<void> {
  const response = await client.request<unknown>(
    `/api/v1/auth/sessions/${encodeURIComponent(sessionId)}`,
    { method: "DELETE" },
  );
  parseConfirmation(envelopeData(response), "revoked");
}

export async function logoutAllTraderSessions(
  client: ApiClient = createPublicApiClient(),
): Promise<void> {
  const response = await client.request<unknown>("/api/v1/auth/logout-all", { method: "POST" });
  parseConfirmation(envelopeData(response), "loggedOut");
}

export async function listTraderTickets(
  client: ApiClient = createPublicApiClient(),
): Promise<readonly TraderTicketSummary[]> {
  const data = envelopeData(await client.request<unknown>("/api/v1/support/tickets?limit=50"));
  if (!Array.isArray(data)) throw invalidResponse();
  return Object.freeze(data.map(parseTicket));
}

export async function createTraderTicket(
  input: CreateTraderTicketInput,
  idempotencyKey: string,
  client: ApiClient = createPublicApiClient(),
): Promise<TraderTicketSummary> {
  const response = await client.request<unknown>("/api/v1/support/tickets", {
    method: "POST",
    headers: { "idempotency-key": idempotencyKey },
    json: input,
  });
  return parseTicket(envelopeData(response));
}

export async function getTraderTicket(
  ticketId: string,
  client: ApiClient = createPublicApiClient(),
): Promise<TraderTicketDetail> {
  const response = await client.request<unknown>(
    `/api/v1/support/tickets/${encodeURIComponent(ticketId)}`,
  );
  return parseTicketDetail(envelopeData(response));
}

export async function replyToTraderTicket(
  ticketId: string,
  message: string,
  idempotencyKey: string,
  client: ApiClient = createPublicApiClient(),
): Promise<TraderTicketMessage> {
  const response = await client.request<unknown>(
    `/api/v1/support/tickets/${encodeURIComponent(ticketId)}/messages`,
    {
      method: "POST",
      headers: { "idempotency-key": idempotencyKey },
      json: { message },
    },
  );
  return parseTicketMessage(envelopeData(response));
}

export async function reopenTraderTicket(
  ticketId: string,
  reason: string | undefined,
  client: ApiClient = createPublicApiClient(),
): Promise<TraderTicketSummary> {
  const response = await client.request<unknown>(
    `/api/v1/support/tickets/${encodeURIComponent(ticketId)}/reopen`,
    {
      method: "POST",
      json: reason === undefined ? {} : { reason },
    },
  );
  return parseTicket(envelopeData(response));
}
