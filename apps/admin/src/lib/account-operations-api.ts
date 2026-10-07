import { adminClient, AdminApiError } from "./api-client";

type Data = Record<string, unknown>;
const API = "/api/v1/admin/accounts";
const DECIMAL = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const COUNT = /^(?:0|[1-9]\d*)$/;

function invalid(name: string): AdminApiError {
  return new AdminApiError(200, "INVALID_RESPONSE", `The service returned invalid ${name} data.`);
}
function object(value: unknown, name: string): Data {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid(name);
  return value as Data;
}
function text(value: unknown, name: string): string {
  if (typeof value !== "string") throw invalid(name);
  return value;
}
function nullableText(value: unknown, name: string): string | null {
  return value === null ? null : text(value, name);
}
function decimal(value: unknown, name: string): string {
  const parsed = text(value, name);
  if (!DECIMAL.test(parsed)) throw invalid(name);
  return parsed;
}
function nullableDecimal(value: unknown, name: string): string | null {
  return value === null ? null : decimal(value, name);
}
function count(value: unknown, name: string): string {
  const parsed = text(value, name);
  if (!COUNT.test(parsed)) throw invalid(name);
  return parsed;
}
function integer(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw invalid(name);
  return value;
}
function bool(value: unknown, name: string): boolean {
  if (typeof value !== "boolean") throw invalid(name);
  return value;
}
function list<T>(value: unknown, name: string, parse: (item: unknown) => T): T[] {
  if (!Array.isArray(value)) throw invalid(name);
  return value.map(parse);
}

export interface AccountSummary {
  id: string;
  publicAccountId: string;
  purpose: string;
  status: string;
  currency: string;
  startingBalance: string;
  balance: string;
  equitySnapshot: string;
  floatingPnlSnapshot: string;
  realizedPnlSnapshot: string;
  usedMarginSnapshot: string;
  lockReason: string | null;
  ruleSnapshotVersion: number;
  owner: {
    id: string;
    email: string;
    firstName: string | null;
    lastName: string | null;
    countryCode: string | null;
  };
  createdAt: string;
  updatedAt: string;
  activatedAt: string | null;
  closedAt: string | null;
  version: string;
}

function accountSummary(value: unknown): AccountSummary {
  const row = object(value, "account");
  const owner = object(row["owner"], "account owner");
  return {
    id: text(row["id"], "account ID"),
    publicAccountId: text(row["publicAccountId"], "public account ID"),
    purpose: text(row["purpose"], "account purpose"),
    status: text(row["status"], "account status"),
    currency: text(row["currency"], "account currency"),
    startingBalance: decimal(row["startingBalance"], "starting balance"),
    balance: decimal(row["balance"], "balance"),
    equitySnapshot: decimal(row["equitySnapshot"], "equity snapshot"),
    floatingPnlSnapshot: decimal(row["floatingPnlSnapshot"], "floating P&L snapshot"),
    realizedPnlSnapshot: decimal(row["realizedPnlSnapshot"], "realized P&L snapshot"),
    usedMarginSnapshot: decimal(row["usedMarginSnapshot"], "used margin snapshot"),
    lockReason: nullableText(row["lockReason"], "lock reason"),
    ruleSnapshotVersion: integer(row["ruleSnapshotVersion"], "rule snapshot version"),
    owner: {
      id: text(owner["id"], "owner ID"),
      email: text(owner["email"], "owner email"),
      firstName: nullableText(owner["firstName"], "owner first name"),
      lastName: nullableText(owner["lastName"], "owner last name"),
      countryCode: nullableText(owner["countryCode"], "owner country"),
    },
    createdAt: text(row["createdAt"], "created date"),
    updatedAt: text(row["updatedAt"], "updated date"),
    activatedAt: nullableText(row["activatedAt"], "activation date"),
    closedAt: nullableText(row["closedAt"], "closed date"),
    version: text(row["version"], "account version"),
  };
}

export interface AccountFilters {
  query?: string;
  ownerId?: string;
  purpose?: string;
  status?: string;
  limit: number;
  offset: number;
}

export interface AccountPage {
  items: (AccountSummary & {
    activity: { openPositions: string; pendingOrders: string; executions: string };
  })[];
  pagination: { limit: number; offset: number; hasMore: boolean };
}

export async function adminAccounts(
  filters: AccountFilters,
  signal?: AbortSignal,
): Promise<AccountPage> {
  const params = new URLSearchParams({
    limit: String(filters.limit),
    offset: String(filters.offset),
  });
  for (const key of ["query", "ownerId", "purpose", "status"] as const) {
    if (filters[key]) params.set(key, filters[key]);
  }
  const result = object(
    await adminClient.request(`${API}?${params}`, { authenticated: true, signal }),
    "account page",
  );
  const pagination = object(result["pagination"], "account pagination");
  return {
    items: list(result["items"], "accounts", (item) => {
      const row = object(item, "account");
      const activity = object(row["activity"], "account activity");
      return {
        ...accountSummary(row),
        activity: {
          openPositions: count(activity["openPositions"], "open positions"),
          pendingOrders: count(activity["pendingOrders"], "pending orders"),
          executions: count(activity["executions"], "executions"),
        },
      };
    }),
    pagination: {
      limit: integer(pagination["limit"], "page limit"),
      offset: integer(pagination["offset"], "page offset"),
      hasMore: bool(pagination["hasMore"], "next-page state"),
    },
  };
}

export interface AccountDetail {
  account: AccountSummary;
  purchasedRules: {
    accountSize: string;
    product: string | null;
    productVersion: number | null;
    ruleVersion: number;
    profitTarget: string | null;
    dailyDrawdown: string | null;
    maxDrawdown: string | null;
    consistency: string | null;
  } | null;
  counts: AccountCounts;
  relations: {
    challenge: {
      challengeId: string;
      challengeStatus: string;
      phaseNumber: number;
      attemptNumber: number;
      attemptStatus: string;
    } | null;
    funded: {
      fundedAccountId: string;
      publicFundedAccountId: string;
      fundedStatus: string;
      mode: string | null;
      instanceNumber: number;
      instanceStatus: string;
    } | null;
    competitions: {
      entryId: string;
      publicEntryId: string;
      entryStatus: string;
      participantType: string;
      competitionId: string;
      publicCompetitionId: string;
      title: string;
      competitionStatus: string;
    }[];
  };
  risk: {
    daily: {
      brokerTradingDay: string;
      referenceBalance: string;
      referenceEquity: string;
      dailyReference: string;
      dailyFloor: string;
      referenceSource: string;
      capturedAt: string;
      ruleSnapshotVersion: number;
    } | null;
    drawdown: {
      type: string;
      highestBalance: string | null;
      referenceBalance: string | null;
      currentFloor: string;
      rulePercent: string;
      updatedAt: string;
      version: string;
    } | null;
    breaches: {
      id: string;
      profileType: string;
      ruleType: string;
      threshold: string | null;
      referenceValue: string | null;
      observedBalance: string;
      observedEquity: string;
      status: string;
      detectedAt: string;
      finalizedAt: string | null;
    }[];
    warnings: { id: string; warningType: string; occurredAt: string; clearedAt: string | null }[];
  };
  orders: {
    id: string;
    type: string;
    side: string;
    symbol: string;
    requestedVolume: string;
    requestedPrice: string | null;
    status: string;
    createdAt: string;
  }[];
  positions: {
    id: string;
    symbol: string;
    side: string;
    initialVolume: string;
    openVolume: string;
    entryPrice: string;
    status: string;
    openedAt: string;
    closedAt: string | null;
  }[];
  executions: {
    id: string;
    type: string;
    symbol: string;
    side: string;
    volume: string;
    price: string;
    commission: string;
    swap: string;
    grossRealizedPnl: string | null;
    netRealizedPnl: string | null;
    executedAt: string;
  }[];
  events: { id: string; sequence: string; type: string; occurredAt: string }[];
  audit: {
    id: string;
    eventType: string;
    success: boolean | null;
    reason: string | null;
    createdAt: string;
    actor: { id: string | null; name: string | null; email: string | null };
  }[];
}

export interface AccountCounts {
  orders: string;
  pending_orders: string;
  positions: string;
  open_positions: string;
  executions: string;
  account_events: string;
  challenge_attempts: string;
  funded_instances: string;
  competition_entries: string;
  balance_adjustments: string;
  ledger_entries: string;
  trading_ideas: string;
  daily_risk_states: string;
  drawdown_states: string;
  news_events: string;
  risk_breaches: string;
  risk_warnings: string;
  payouts: string;
  kyc_cases: string;
  governance_requests: string;
  audit_events: string;
  outbox_messages: string;
  idempotency_records: string;
}

function relation(value: unknown, name: string): Data | null {
  return value === null ? null : object(value, name);
}

export async function adminAccountDetail(id: string, signal?: AbortSignal): Promise<AccountDetail> {
  const data = object(
    await adminClient.request(`${API}/${encodeURIComponent(id)}`, { authenticated: true, signal }),
    "account detail",
  );
  const counts = object(data["counts"], "account counts");
  const relations = object(data["relations"], "account relations");
  const challenge = relation(relations["challenge"], "challenge relation");
  const funded = relation(relations["funded"], "funded relation");
  const risk = object(data["risk"], "account risk");
  const daily = relation(risk["daily"], "daily risk");
  const drawdown = relation(risk["drawdown"], "drawdown risk");
  const parsedCounts: AccountCounts = {
    orders: count(counts["orders"], "orders"),
    pending_orders: count(counts["pending_orders"], "pending orders"),
    positions: count(counts["positions"], "positions"),
    open_positions: count(counts["open_positions"], "open positions"),
    executions: count(counts["executions"], "executions"),
    account_events: count(counts["account_events"], "account events"),
    challenge_attempts: count(counts["challenge_attempts"], "challenge attempts"),
    funded_instances: count(counts["funded_instances"], "funded instances"),
    competition_entries: count(counts["competition_entries"], "competition entries"),
    balance_adjustments: count(counts["balance_adjustments"], "balance adjustments"),
    ledger_entries: count(counts["ledger_entries"], "ledger entries"),
    trading_ideas: count(counts["trading_ideas"], "trading ideas"),
    daily_risk_states: count(counts["daily_risk_states"], "daily risk states"),
    drawdown_states: count(counts["drawdown_states"], "drawdown states"),
    news_events: count(counts["news_events"], "news events"),
    risk_breaches: count(counts["risk_breaches"], "risk breaches"),
    risk_warnings: count(counts["risk_warnings"], "risk warnings"),
    payouts: count(counts["payouts"], "payouts"),
    kyc_cases: count(counts["kyc_cases"], "KYC cases"),
    governance_requests: count(counts["governance_requests"], "governance requests"),
    audit_events: count(counts["audit_events"], "audit events"),
    outbox_messages: count(counts["outbox_messages"], "outbox messages"),
    idempotency_records: count(counts["idempotency_records"], "idempotency records"),
  };
  return {
    account: accountSummary(data["account"]),
    purchasedRules: data["purchasedRules"] == null ? null : purchasedRules(data["purchasedRules"]),
    counts: parsedCounts,
    relations: {
      challenge:
        challenge === null
          ? null
          : {
              challengeId: text(challenge["challengeId"], "challenge ID"),
              challengeStatus: text(challenge["challengeStatus"], "challenge status"),
              phaseNumber: integer(challenge["phaseNumber"], "phase number"),
              attemptNumber: integer(challenge["attemptNumber"], "attempt number"),
              attemptStatus: text(challenge["attemptStatus"], "attempt status"),
            },
      funded:
        funded === null
          ? null
          : {
              fundedAccountId: text(funded["fundedAccountId"], "funded account ID"),
              publicFundedAccountId: text(
                funded["publicFundedAccountId"],
                "public funded account ID",
              ),
              fundedStatus: text(funded["fundedStatus"], "funded status"),
              mode: nullableText(funded["mode"], "funded mode"),
              instanceNumber: integer(funded["instanceNumber"], "funded instance number"),
              instanceStatus: text(funded["instanceStatus"], "funded instance status"),
            },
      competitions: list(relations["competitions"], "competition relations", (item) => {
        const row = object(item, "competition relation");
        return {
          entryId: text(row["entryId"], "competition entry ID"),
          publicEntryId: text(row["publicEntryId"], "public competition entry ID"),
          entryStatus: text(row["entryStatus"], "competition entry status"),
          participantType: text(row["participantType"], "participant type"),
          competitionId: text(row["competitionId"], "competition ID"),
          publicCompetitionId: text(row["publicCompetitionId"], "public competition ID"),
          title: text(row["title"], "competition title"),
          competitionStatus: text(row["competitionStatus"], "competition status"),
        };
      }),
    },
    risk: {
      daily:
        daily === null
          ? null
          : {
              brokerTradingDay: text(daily["brokerTradingDay"], "broker trading day"),
              referenceBalance: decimal(daily["referenceBalance"], "daily reference balance"),
              referenceEquity: decimal(daily["referenceEquity"], "daily reference equity"),
              dailyReference: decimal(daily["dailyReference"], "daily reference"),
              dailyFloor: decimal(daily["dailyFloor"], "daily floor"),
              referenceSource: text(daily["referenceSource"], "daily reference source"),
              capturedAt: text(daily["capturedAt"], "daily risk capture date"),
              ruleSnapshotVersion: integer(
                daily["ruleSnapshotVersion"],
                "daily rule snapshot version",
              ),
            },
      drawdown:
        drawdown === null
          ? null
          : {
              type: text(drawdown["type"], "drawdown type"),
              highestBalance: nullableDecimal(drawdown["highestBalance"], "highest balance"),
              referenceBalance: nullableDecimal(
                drawdown["referenceBalance"],
                "drawdown reference balance",
              ),
              currentFloor: decimal(drawdown["currentFloor"], "drawdown floor"),
              rulePercent: decimal(drawdown["rulePercent"], "drawdown rule percent"),
              updatedAt: text(drawdown["updatedAt"], "drawdown update date"),
              version: text(drawdown["version"], "drawdown version"),
            },
      breaches: list(risk["breaches"], "risk breaches", (item) => {
        const row = object(item, "risk breach");
        return {
          id: text(row["id"], "risk breach ID"),
          profileType: text(row["profileType"], "risk profile type"),
          ruleType: text(row["ruleType"], "risk rule type"),
          threshold: nullableDecimal(row["threshold"], "risk threshold"),
          referenceValue: nullableDecimal(row["referenceValue"], "risk reference value"),
          observedBalance: decimal(row["observedBalance"], "observed balance"),
          observedEquity: decimal(row["observedEquity"], "observed equity"),
          status: text(row["status"], "breach status"),
          detectedAt: text(row["detectedAt"], "breach detection date"),
          finalizedAt: nullableText(row["finalizedAt"], "breach finalization date"),
        };
      }),
      warnings: list(risk["warnings"], "risk warnings", (item) => {
        const row = object(item, "risk warning");
        return {
          id: text(row["id"], "risk warning ID"),
          warningType: text(row["warningType"], "risk warning type"),
          occurredAt: text(row["occurredAt"], "warning date"),
          clearedAt: nullableText(row["clearedAt"], "warning clear date"),
        };
      }),
    },
    orders: list(data["orders"], "orders", (item) => {
      const row = object(item, "order");
      return {
        id: text(row["id"], "order ID"),
        type: text(row["type"], "order type"),
        side: text(row["side"], "order side"),
        symbol: text(row["symbol"], "order symbol"),
        requestedVolume: decimal(row["requestedVolume"], "order volume"),
        requestedPrice: nullableDecimal(row["requestedPrice"], "requested price"),
        status: text(row["status"], "order status"),
        createdAt: text(row["createdAt"], "order date"),
      };
    }),
    positions: list(data["positions"], "positions", (item) => {
      const row = object(item, "position");
      return {
        id: text(row["id"], "position ID"),
        symbol: text(row["symbol"], "position symbol"),
        side: text(row["side"], "position side"),
        initialVolume: decimal(row["initialVolume"], "initial volume"),
        openVolume: decimal(row["openVolume"], "open volume"),
        entryPrice: decimal(row["entryPrice"], "entry price"),
        status: text(row["status"], "position status"),
        openedAt: text(row["openedAt"], "position open date"),
        closedAt: nullableText(row["closedAt"], "position close date"),
      };
    }),
    executions: list(data["executions"], "executions", (item) => {
      const row = object(item, "execution");
      return {
        id: text(row["id"], "execution ID"),
        type: text(row["type"], "execution type"),
        symbol: text(row["symbol"], "execution symbol"),
        side: text(row["side"], "execution side"),
        volume: decimal(row["volume"], "execution volume"),
        price: decimal(row["price"], "execution price"),
        commission: decimal(row["commission"], "execution commission"),
        swap: decimal(row["swap"], "execution swap"),
        grossRealizedPnl: nullableDecimal(row["grossRealizedPnl"], "gross realized P&L"),
        netRealizedPnl: nullableDecimal(row["netRealizedPnl"], "net realized P&L"),
        executedAt: text(row["executedAt"], "execution date"),
      };
    }),
    events: list(data["events"], "account events", (item) => {
      const row = object(item, "account event");
      return {
        id: text(row["id"], "account event ID"),
        sequence: count(row["sequence"], "account event sequence"),
        type: text(row["type"], "account event type"),
        occurredAt: text(row["occurredAt"], "account event date"),
      };
    }),
    audit: list(data["audit"], "account audit", (item) => {
      const row = object(item, "account audit item");
      const actor = object(row["actor"], "audit actor");
      const successValue = row["success"];
      return {
        id: text(row["id"], "audit ID"),
        eventType: text(row["eventType"], "audit event type"),
        success: successValue === null ? null : bool(successValue, "audit success"),
        reason: nullableText(row["reason"], "audit reason"),
        createdAt: text(row["createdAt"], "audit date"),
        actor: {
          id: nullableText(actor["id"], "audit actor ID"),
          name: nullableText(actor["name"], "audit actor name"),
          email: nullableText(actor["email"], "audit actor email"),
        },
      };
    }),
  };
}

export interface AccountDeletionPreview {
  entity: {
    type: "TRADING_ACCOUNT";
    id: string;
    publicAccountId: string;
    status: string;
    version: string;
  };
  hardDeleteAllowed: boolean;
  blockingDependencies: { key: string; label: string; category: string; count: string }[];
  financialHistory: boolean;
  tradingHistory: boolean;
  auditHistory: boolean;
  openTradingState: boolean;
  recommendedAction: "HARD_DELETE_ALLOWED" | "ARCHIVE_ONLY" | "DEACTIVATE_ONLY" | "DENIED";
  executionSupported: false;
  executionRequirements: {
    role: "SUPER_ADMIN";
    reauthentication: true;
    reason: true;
    typedConfirmation: string;
    audit: true;
  };
  previewOnly: true;
  asOf: string;
}

export async function previewAccountDeletion(
  id: string,
  reason: string,
): Promise<AccountDeletionPreview> {
  const data = object(
    await adminClient.request(`${API}/${encodeURIComponent(id)}/deletion-preview`, {
      authenticated: true,
      method: "POST",
      json: { reason },
    }),
    "account deletion preview",
  );
  const entity = object(data["entity"], "deletion preview entity");
  const requirements = object(data["executionRequirements"], "deletion requirements");
  const type = text(entity["type"], "deletion entity type");
  const recommendedAction = text(data["recommendedAction"], "recommended deletion action");
  if (type !== "TRADING_ACCOUNT") throw invalid("deletion entity type");
  if (
    !["HARD_DELETE_ALLOWED", "ARCHIVE_ONLY", "DEACTIVATE_ONLY", "DENIED"].includes(
      recommendedAction,
    )
  )
    throw invalid("recommended deletion action");
  if (data["executionSupported"] !== false || data["previewOnly"] !== true)
    throw invalid("deletion preview capability");
  if (
    requirements["role"] !== "SUPER_ADMIN" ||
    requirements["reauthentication"] !== true ||
    requirements["reason"] !== true ||
    requirements["audit"] !== true
  )
    throw invalid("deletion requirements");
  return {
    entity: {
      type,
      id: text(entity["id"], "deletion entity ID"),
      publicAccountId: text(entity["publicAccountId"], "deletion public account ID"),
      status: text(entity["status"], "deletion account status"),
      version: text(entity["version"], "deletion account version"),
    },
    hardDeleteAllowed: bool(data["hardDeleteAllowed"], "hard-delete allowance"),
    blockingDependencies: list(data["blockingDependencies"], "blocking dependencies", (item) => {
      const dependency = object(item, "blocking dependency");
      return {
        key: text(dependency["key"], "dependency key"),
        label: text(dependency["label"], "dependency label"),
        category: text(dependency["category"], "dependency category"),
        count: count(dependency["count"], "dependency count"),
      };
    }),
    financialHistory: bool(data["financialHistory"], "financial history state"),
    tradingHistory: bool(data["tradingHistory"], "trading history state"),
    auditHistory: bool(data["auditHistory"], "audit history state"),
    openTradingState: bool(data["openTradingState"], "open trading state"),
    recommendedAction: recommendedAction as AccountDeletionPreview["recommendedAction"],
    executionSupported: false,
    executionRequirements: {
      role: "SUPER_ADMIN",
      reauthentication: true,
      reason: true,
      typedConfirmation: text(requirements["typedConfirmation"], "typed confirmation"),
      audit: true,
    },
    previewOnly: true,
    asOf: text(data["asOf"], "deletion preview date"),
  };
}

function purchasedRules(value: unknown): NonNullable<AccountDetail["purchasedRules"]> {
  const row = object(value, "purchased rules");
  return {
    accountSize: decimal(row["accountSize"], "account size"),
    product: nullableText(row["product"], "product"),
    productVersion:
      row["productVersion"] === null ? null : integer(row["productVersion"], "product version"),
    ruleVersion: integer(row["ruleVersion"], "rule version"),
    profitTarget:
      row["profitTarget"] === null ? null : decimal(row["profitTarget"], "profit target"),
    dailyDrawdown:
      row["dailyDrawdown"] === null ? null : decimal(row["dailyDrawdown"], "daily drawdown"),
    maxDrawdown: row["maxDrawdown"] === null ? null : decimal(row["maxDrawdown"], "max drawdown"),
    consistency: row["consistency"] === null ? null : decimal(row["consistency"], "consistency"),
  };
}

export async function changeAccountStatus(
  id: string,
  action: "lock" | "unlock",
  reason: string,
  idempotencyKey: string,
) {
  const result = object(
    await adminClient.request(`${API}/${encodeURIComponent(id)}/${action}`, {
      authenticated: true,
      method: "POST",
      json: { reason, idempotencyKey },
    }),
    "account status result",
  );
  if (result["accountId"] !== id || result["status"] !== (action === "lock" ? "LOCKED" : "ACTIVE"))
    throw invalid("account status result");
  return {
    accountId: id,
    status: text(result["status"], "status"),
    version: count(result["version"], "version"),
  };
}
