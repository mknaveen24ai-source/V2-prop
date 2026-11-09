import { supportClient, SupportApiError } from "./api-client";
export { SupportApiError };

const API = "/api/v1/support-agent";
type RecordValue = Record<string, unknown>;
function obj(value: unknown, name: string): RecordValue {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new SupportApiError(200, "INVALID_RESPONSE", `Invalid ${name} response.`);
  return value as RecordValue;
}
function list<T>(value: unknown, name: string, parse: (value: unknown) => T): T[] {
  if (!Array.isArray(value))
    throw new SupportApiError(200, "INVALID_RESPONSE", `Invalid ${name} response.`);
  return value.map(parse);
}
function string(value: unknown, name: string): string {
  if (typeof value !== "string")
    throw new SupportApiError(200, "INVALID_RESPONSE", `Invalid ${name} response.`);
  return value;
}
function nullable(value: unknown, name: string): string | null {
  return value === null ? null : string(value, name);
}
function boolean(value: unknown, name: string): boolean {
  if (typeof value !== "boolean")
    throw new SupportApiError(200, "INVALID_RESPONSE", `Invalid ${name} response.`);
  return value;
}

function nullableNumber(value: unknown, name: string): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value))
    throw new SupportApiError(200, "INVALID_RESPONSE", `Invalid ${name} response.`);
  return value;
}

export const STATUSES = [
  "NEW",
  "OPEN",
  "WAITING_ON_CUSTOMER",
  "WAITING_INTERNAL",
  "ESCALATED",
  "RESOLVED",
  "CLOSED",
] as const;
export const CATEGORIES = [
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
export const PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT"] as const;
export type TicketStatus = (typeof STATUSES)[number];
export type TicketCategory = (typeof CATEGORIES)[number];
export type TicketPriority = (typeof PRIORITIES)[number];
export type QueueName =
  "UNASSIGNED" | "MY" | "TEAM" | "WAITING" | "ESCALATED" | "URGENT" | "RESOLVED";
export interface QueueCount {
  queue: QueueName;
  count: number;
}
export interface Ticket {
  id: string;
  publicTicketId: string;
  userId: string | null;
  category: TicketCategory;
  priority: TicketPriority;
  status: TicketStatus;
  assignedAgentId: string | null;
  teamId: string | null;
  subject: string;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  closedAt: string | null;
  version: string;
}
export interface Customer {
  id: string;
  displayNumber: string;
  email: string;
  status: string;
  firstName: string | null;
  lastName: string | null;
  countryCode: string | null;
}
export interface TicketMessage {
  id: string;
  clientMessageId: string | null;
  authorType: string;
  authorId: string | null;
  visibility: string;
  body: string;
  createdAt: string;
}
export interface Assignment {
  id: string;
  action: string;
  fromAgentId: string | null;
  toAgentId: string | null;
  actorAgentId: string | null;
  actorAdminId: string | null;
  reason: string | null;
  createdAt: string;
}
export interface StatusEvent {
  id: string;
  fromStatus: string | null;
  toStatus: string;
  actorType: string;
  actorId: string | null;
  reason: string | null;
  createdAt: string;
}
export interface Escalation {
  id: string;
  targetType: string;
  targetKey: string;
  reason: string;
  summary: string;
  status: string;
  createdByAgentId: string;
  createdAt: string;
  resolvedAt: string | null;
  resolution: string | null;
}
export const SUPPORT_LIFECYCLE_ASSISTANCE = [
  "NONE",
  "EXPLAIN_RENEWAL",
  "EXPLAIN_LIQUIDATION",
  "EXPLAIN_TERMINATION",
  "EXPLAIN_HOLD",
  "ESCALATE_TO_ADMIN",
] as const;
export type SupportLifecycleAssistance = (typeof SUPPORT_LIFECYCLE_ASSISTANCE)[number];
export type SupportLifecycleModel = "ROLLING" | "LEGACY" | "NOT_APPLICABLE" | "UNAVAILABLE";
/** Safe lifecycle facts only: no permissions, hold source IDs, internal IDs or financial evidence. */
export interface SupportLifecycle {
  state: string;
  coverage: string;
  paidThrough: string | null;
  unpaidTerminationAt: string | null;
  inactivityDeadlineAt: string | null;
  lastQualifyingActivityAt: string | null;
  holdReasons: string[];
  liquidation: { required: boolean; state: string | null; reason: string | null };
  terminal: { effectiveAt: string; reasons: string[] } | null;
  nextAssistance: SupportLifecycleAssistance;
}
export interface SupportLifecycleItem {
  publicAccountId: string;
  accountLabel: string;
  model: SupportLifecycleModel;
  lifecycle: SupportLifecycle | null;
}
export interface SupportLifecyclePage {
  asOf: string;
  items: SupportLifecycleItem[];
  nextCursor: string | null;
}
export interface TicketDetail extends Ticket {
  customer: Customer | null;
  /** `null` without customer-context permission or when the lifecycle read is unavailable. */
  accountLifecycles: SupportLifecyclePage | null;
  messages: TicketMessage[];
  assignments: Assignment[];
  statusEvents: StatusEvent[];
  escalations: Escalation[];
}
export interface Session {
  id: string;
  current: boolean;
  deviceId: string | null;
  userAgent: string | null;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
  revokedAt: string | null;
}
export interface TicketFilters {
  status?: TicketStatus;
  category?: TicketCategory;
  priority?: TicketPriority;
  owner?: string;
  userId?: string;
  from?: string;
  to?: string;
  limit: number;
}
export interface SearchFilters {
  query?: string;
  status?: TicketStatus[];
  category?: TicketCategory[];
  priority?: TicketPriority[];
  ownerId?: string;
  userId?: string;
  from?: string;
  to?: string;
  limit: number;
}

export interface CompetitionContext {
  competitionId: string;
  publicCompetitionId: string;
  competitionTitle: string;
  competitionStatus: string;
  entryId: string | null;
  publicEntryId: string | null;
  publicAccountId: string | null;
  participantType: string | null;
  entryStatus: string | null;
  registeredAt: string | null;
  disqualifiedAt: string | null;
  rank: number | null;
  prizeRank: number | null;
  prizeEligible: boolean | null;
  score: string | null;
  profitPercent: string | null;
  netPnl: string | null;
  maximumDrawdownPercent: string | null;
  calculatedAt: string | null;
  rankingConfig: unknown;
  latestDisqualification: unknown;
  correctionHistory: unknown;
  recentTrades: unknown;
  recentRiskEvents: unknown;
  knownIncidents: unknown;
  readOnly: true;
}

function ticket(value: unknown): Ticket {
  const v = obj(value, "ticket");
  return {
    id: string(v["id"], "ticket ID"),
    publicTicketId: string(v["publicTicketId"], "public ID"),
    userId: nullable(v["userId"], "customer ID"),
    category: string(v["category"], "category") as TicketCategory,
    priority: string(v["priority"], "priority") as TicketPriority,
    status: string(v["status"], "status") as TicketStatus,
    assignedAgentId: nullable(v["assignedAgentId"], "owner ID"),
    teamId: nullable(v["teamId"], "team ID"),
    subject: string(v["subject"], "subject"),
    createdAt: string(v["createdAt"], "created date"),
    updatedAt: string(v["updatedAt"], "updated date"),
    resolvedAt: nullable(v["resolvedAt"], "resolved date"),
    closedAt: nullable(v["closedAt"], "closed date"),
    version: string(v["version"], "version"),
  };
}
const path = (id: string) => `${API}/tickets/${encodeURIComponent(id)}`;

const MODELS: readonly SupportLifecycleModel[] = [
  "ROLLING",
  "LEGACY",
  "NOT_APPLICABLE",
  "UNAVAILABLE",
];

function stringList(value: unknown, name: string): string[] {
  return list(value, name, (item) => string(item, name));
}

function supportLifecycle(value: unknown): SupportLifecycle {
  const v = obj(value, "lifecycle");
  const liquidation = obj(v["liquidation"], "liquidation");
  const terminal = v["terminal"] === null ? null : obj(v["terminal"], "terminal");
  const assistance = string(v["nextAssistance"], "assistance");
  if (!(SUPPORT_LIFECYCLE_ASSISTANCE as readonly string[]).includes(assistance))
    throw new SupportApiError(200, "INVALID_RESPONSE", "Invalid assistance response.");
  return {
    state: string(v["state"], "lifecycle state"),
    coverage: string(v["coverage"], "coverage"),
    paidThrough: nullable(v["paidThrough"], "paid through"),
    unpaidTerminationAt: nullable(v["unpaidTerminationAt"], "unpaid termination"),
    inactivityDeadlineAt: nullable(v["inactivityDeadlineAt"], "inactivity deadline"),
    lastQualifyingActivityAt: nullable(v["lastQualifyingActivityAt"], "last activity"),
    holdReasons: stringList(v["holdReasons"], "hold reasons"),
    liquidation: {
      required: boolean(liquidation["required"], "liquidation required"),
      state: nullable(liquidation["state"], "liquidation state"),
      reason: nullable(liquidation["reason"], "liquidation reason"),
    },
    terminal:
      terminal === null
        ? null
        : {
            effectiveAt: string(terminal["effectiveAt"], "terminal date"),
            reasons: stringList(terminal["reasons"], "terminal reasons"),
          },
    nextAssistance: assistance as SupportLifecycleAssistance,
  };
}

/** Parses one safe lifecycle page. Only known safe keys are read; anything else is dropped. */
export function supportLifecyclePage(value: unknown): SupportLifecyclePage {
  const v = obj(value, "account lifecycles");
  return {
    asOf: string(v["asOf"], "lifecycle date"),
    items: list(v["items"], "account lifecycles", (item) => {
      const row = obj(item, "account lifecycle");
      const result = obj(row["result"], "lifecycle result");
      const model = string(result["model"], "lifecycle model") as SupportLifecycleModel;
      if (!MODELS.includes(model))
        throw new SupportApiError(200, "INVALID_RESPONSE", "Invalid lifecycle model response.");
      return {
        publicAccountId: string(row["publicAccountId"], "account ID"),
        accountLabel: string(row["accountLabel"], "account label"),
        model,
        lifecycle: model === "ROLLING" ? supportLifecycle(result["lifecycle"]) : null,
      };
    }),
    nextCursor: nullable(v["nextCursor"], "lifecycle cursor"),
  };
}

/** GET /support-agent/tickets/:id/account-lifecycles. `null` data means no customer-context access. */
export async function accountLifecyclesPage(
  id: string,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<SupportLifecyclePage | null> {
  const params = new URLSearchParams({ limit: "25" });
  if (cursor !== null) params.set("cursor", cursor);
  const data = await supportClient.request(`${path(id)}/account-lifecycles?${params}`, {
    authenticated: true,
    signal,
  });
  return data === null ? null : supportLifecyclePage(data);
}

export async function login(email: string, password: string): Promise<void> {
  const v = obj(
    await supportClient.request(`${API}/auth/login`, {
      method: "POST",
      json: { email, password },
      csrf: false,
    }),
    "login",
  );
  if (boolean(v["authenticated"], "authentication") !== true)
    throw new SupportApiError(200, "INVALID_RESPONSE", "Login was not confirmed.");
}
export async function sessions(signal?: AbortSignal): Promise<Session[]> {
  return list(
    await supportClient.request(`${API}/auth/sessions`, { authenticated: true, signal }),
    "sessions",
    (value) => {
      const v = obj(value, "session");
      return {
        id: string(v["id"], "session ID"),
        current: boolean(v["current"], "current session"),
        deviceId: nullable(v["deviceId"], "device"),
        userAgent: nullable(v["userAgent"], "user agent"),
        createdAt: string(v["createdAt"], "created date"),
        lastActiveAt: string(v["lastActiveAt"], "activity date"),
        expiresAt: string(v["expiresAt"], "expiry"),
        revokedAt: nullable(v["revokedAt"], "revocation"),
      };
    },
  );
}
export async function logout(): Promise<void> {
  await supportClient.request(`${API}/auth/logout`, { method: "POST", authenticated: true });
}
export async function logoutAll(): Promise<void> {
  await supportClient.request(`${API}/auth/logout-all`, { method: "POST", authenticated: true });
}

export async function competitionContext(
  field: "competitionId" | "entryId" | "publicId",
  value: string,
  signal?: AbortSignal,
): Promise<CompetitionContext[]> {
  const data = await supportClient.request(
    `${API}/competitions?${encodeURIComponent(field)}=${encodeURIComponent(value)}`,
    { authenticated: true, ...(signal === undefined ? {} : { signal }) },
  );
  return list(data, "competition context", (item) => {
    const row = obj(item, "competition context");
    const prizeEligible = row["prizeEligible"];
    if (prizeEligible !== null && typeof prizeEligible !== "boolean")
      throw new SupportApiError(200, "INVALID_RESPONSE", "Invalid prize eligibility response.");
    if (row["readOnly"] !== true)
      throw new SupportApiError(200, "INVALID_RESPONSE", "Competition context was not read-only.");
    return {
      competitionId: string(row["competitionId"], "competition ID"),
      publicCompetitionId: string(row["publicCompetitionId"], "public competition ID"),
      competitionTitle: string(row["competitionTitle"], "competition title"),
      competitionStatus: string(row["competitionStatus"], "competition status"),
      entryId: nullable(row["entryId"], "entry ID"),
      publicEntryId: nullable(row["publicEntryId"], "public entry ID"),
      publicAccountId: nullable(row["publicAccountId"], "public account ID"),
      participantType: nullable(row["participantType"], "participant type"),
      entryStatus: nullable(row["entryStatus"], "entry status"),
      registeredAt: nullable(row["registeredAt"], "registration date"),
      disqualifiedAt: nullable(row["disqualifiedAt"], "disqualification date"),
      rank: nullableNumber(row["rank"], "rank"),
      prizeRank: nullableNumber(row["prizeRank"], "prize rank"),
      prizeEligible,
      score: nullable(row["score"], "score"),
      profitPercent: nullable(row["profitPercent"], "profit percent"),
      netPnl: nullable(row["netPnl"], "net PnL"),
      maximumDrawdownPercent: nullable(row["maximumDrawdownPercent"], "maximum drawdown"),
      calculatedAt: nullable(row["calculatedAt"], "calculation date"),
      rankingConfig: row["rankingConfig"],
      latestDisqualification: row["latestDisqualification"],
      correctionHistory: row["correctionHistory"],
      recentTrades: row["recentTrades"],
      recentRiskEvents: row["recentRiskEvents"],
      knownIncidents: row["knownIncidents"],
      readOnly: true,
    };
  });
}
export async function revokeSession(id: string): Promise<void> {
  await supportClient.request(`${API}/auth/sessions/${encodeURIComponent(id)}`, {
    method: "DELETE",
    authenticated: true,
  });
}
export async function queues(signal?: AbortSignal): Promise<QueueCount[]> {
  return list(
    await supportClient.request(`${API}/queues`, { authenticated: true, signal }),
    "queues",
    (value) => {
      const v = obj(value, "queue");
      const count = v["count"];
      if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0)
        throw new SupportApiError(200, "INVALID_RESPONSE", "Invalid queue count.");
      return { queue: string(v["queue"], "queue name") as QueueName, count };
    },
  );
}
export async function tickets(filters: TicketFilters, signal?: AbortSignal): Promise<Ticket[]> {
  const params = new URLSearchParams({ limit: String(filters.limit) });
  for (const key of ["status", "category", "priority", "owner", "userId", "from", "to"] as const)
    if (filters[key]) params.set(key, filters[key]);
  return list(
    await supportClient.request(`${API}/tickets?${params}`, { authenticated: true, signal }),
    "tickets",
    ticket,
  );
}
export async function searchTickets(
  filters: SearchFilters,
  signal?: AbortSignal,
): Promise<Ticket[]> {
  return list(
    await supportClient.request(`${API}/tickets/search`, {
      method: "POST",
      json: filters,
      authenticated: true,
      signal,
    }),
    "search",
    ticket,
  );
}
export async function ticketDetail(id: string, signal?: AbortSignal): Promise<TicketDetail> {
  const v = obj(
    await supportClient.request(path(id), { authenticated: true, signal }),
    "ticket detail",
  );
  const customer = v["customer"] === null ? null : obj(v["customer"], "customer");
  return {
    ...ticket(v),
    accountLifecycles:
      v["accountLifecycles"] === null || v["accountLifecycles"] === undefined
        ? null
        : supportLifecyclePage(v["accountLifecycles"]),
    customer:
      customer === null
        ? null
        : {
            id: string(customer["id"], "customer ID"),
            displayNumber: string(customer["displayNumber"], "customer number"),
            email: string(customer["email"], "email"),
            status: string(customer["status"], "customer status"),
            firstName: nullable(customer["firstName"], "first name"),
            lastName: nullable(customer["lastName"], "last name"),
            countryCode: nullable(customer["countryCode"], "country"),
          },
    messages: list(v["messages"], "messages", (value) => {
      const m = obj(value, "message");
      return {
        id: string(m["id"], "message ID"),
        clientMessageId: nullable(m["clientMessageId"], "client message ID"),
        authorType: string(m["authorType"], "author type"),
        authorId: nullable(m["authorId"], "author ID"),
        visibility: string(m["visibility"], "visibility"),
        body: string(m["body"], "message body"),
        createdAt: string(m["createdAt"], "message date"),
      };
    }),
    assignments: list(v["assignments"], "assignments", (value) => {
      const a = obj(value, "assignment");
      return {
        id: string(a["id"], "assignment ID"),
        action: string(a["action"], "action"),
        fromAgentId: nullable(a["fromAgentId"], "former owner"),
        toAgentId: nullable(a["toAgentId"], "new owner"),
        actorAgentId: nullable(a["actorAgentId"], "actor agent"),
        actorAdminId: nullable(a["actorAdminId"], "actor admin"),
        reason: nullable(a["reason"], "reason"),
        createdAt: string(a["createdAt"], "assignment date"),
      };
    }),
    statusEvents: list(v["statusEvents"], "status events", (value) => {
      const e = obj(value, "status event");
      return {
        id: string(e["id"], "event ID"),
        fromStatus: nullable(e["fromStatus"], "former status"),
        toStatus: string(e["toStatus"], "new status"),
        actorType: string(e["actorType"], "actor type"),
        actorId: nullable(e["actorId"], "actor ID"),
        reason: nullable(e["reason"], "reason"),
        createdAt: string(e["createdAt"], "event date"),
      };
    }),
    escalations: list(v["escalations"], "escalations", (value) => {
      const e = obj(value, "escalation");
      return {
        id: string(e["id"], "escalation ID"),
        targetType: string(e["targetType"], "target type"),
        targetKey: string(e["targetKey"], "target key"),
        reason: string(e["reason"], "reason"),
        summary: string(e["summary"], "summary"),
        status: string(e["status"], "escalation status"),
        createdByAgentId: string(e["createdByAgentId"], "agent ID"),
        createdAt: string(e["createdAt"], "date"),
        resolvedAt: nullable(e["resolvedAt"], "resolved date"),
        resolution: nullable(e["resolution"], "resolution"),
      };
    }),
  };
}
export type LifecycleAction = "claim" | "release" | "transfer" | "escalate" | "resolve" | "reopen";
export async function lifecycle(
  id: string,
  action: LifecycleAction,
  body: Record<string, unknown>,
): Promise<void> {
  await supportClient.request(`${path(id)}/${action}`, {
    method: "POST",
    json: body,
    authenticated: true,
  });
}
export async function sendMessage(
  id: string,
  message: string,
  internal: boolean,
  idempotencyKey: string,
): Promise<void> {
  await supportClient.request(`${path(id)}/${internal ? "internal-notes" : "messages"}`, {
    method: "POST",
    json: { message },
    idempotencyKey,
    authenticated: true,
  });
}
