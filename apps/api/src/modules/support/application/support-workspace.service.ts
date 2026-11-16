import { randomUUID } from "node:crypto";
import { Inject, Injectable, Optional } from "@nestjs/common";
import { withTransaction, type DatabaseTransaction, type QueryResultRow } from "@propfirm/database";
import { recordAdminAuditEvent } from "../../../platform/audit/index.js";
import { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import { AccountLifecycleReadService } from "../../account-lifecycle/account-lifecycle-read.service.js";
import {
  lazyProfileNameCodec,
  profileName,
  type NameDecryptor,
} from "../../users/application/profile-name.js";

export const TICKET_STATUSES = [
  "NEW",
  "OPEN",
  "WAITING_ON_CUSTOMER",
  "WAITING_INTERNAL",
  "ESCALATED",
  "RESOLVED",
  "CLOSED",
] as const;
export const TICKET_CATEGORIES = [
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
export const TICKET_PRIORITIES = ["LOW", "NORMAL", "HIGH", "URGENT"] as const;

export type TicketStatus = (typeof TICKET_STATUSES)[number];
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];
export type TicketPriority = (typeof TICKET_PRIORITIES)[number];
export type OwnershipAction = "TRANSFER" | "REASSIGN" | "OVERRIDE";

interface TicketRow extends QueryResultRow {
  readonly id: string;
  readonly public_ticket_id: string;
  readonly user_id: string;
  readonly category: TicketCategory;
  readonly priority: TicketPriority;
  readonly status: TicketStatus;
  readonly assigned_agent_id: string | null;
  readonly team_id: string | null;
  readonly subject: string;
  readonly first_response_due_at: Date | null;
  readonly next_response_due_at: Date | null;
  readonly resolution_due_at: Date | null;
  readonly sla_paused_at: Date | null;
  readonly created_at: Date;
  readonly updated_at: Date;
  readonly resolved_at: Date | null;
  readonly closed_at: Date | null;
  readonly version: string | bigint;
}

interface MessageRow extends QueryResultRow {
  readonly id: string;
  readonly ticket_id: string;
  readonly client_message_id: string | null;
  readonly author_type: string;
  readonly author_id: string | null;
  readonly visibility: string;
  readonly body: string;
  readonly created_at: Date;
}

interface AgentRow extends QueryResultRow {
  readonly id: string;
  readonly team_id: string | null;
  readonly status: string;
}

interface AssignmentRow extends QueryResultRow {
  readonly id: string;
  readonly ticket_id: string;
  readonly action: string;
  readonly from_agent_id: string | null;
  readonly to_agent_id: string | null;
  readonly actor_agent_id: string | null;
  readonly actor_admin_id: string | null;
  readonly reason: string | null;
  readonly created_at: Date;
}

interface StatusEventRow extends QueryResultRow {
  readonly id: string;
  readonly ticket_id: string;
  readonly from_status: TicketStatus | null;
  readonly to_status: TicketStatus;
  readonly actor_type: string;
  readonly actor_id: string | null;
  readonly reason: string | null;
  readonly created_at: Date;
}

interface EscalationRow extends QueryResultRow {
  readonly id: string;
  readonly ticket_id: string;
  readonly target_type: string;
  readonly target_key: string;
  readonly reason: string;
  readonly summary: string;
  readonly status: string;
  readonly created_by_agent_id: string;
  readonly created_at: Date;
  readonly resolved_at: Date | null;
  readonly resolution: string | null;
}

interface CustomerContextRow extends QueryResultRow {
  readonly id: string;
  readonly display_number: string;
  readonly email_original: string;
  readonly status: string;
  readonly first_name: string | null;
  readonly last_name: string | null;
  readonly first_name_encrypted: string | null;
  readonly last_name_encrypted: string | null;
  readonly country_code: string | null;
}

export class SupportWorkspaceError extends Error {
  override readonly name = "SupportWorkspaceError";

  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function iso(value: Date | null): string | null {
  return value?.toISOString() ?? null;
}

function ticketDto(row: TicketRow) {
  return Object.freeze({
    id: row.id,
    publicTicketId: row.public_ticket_id,
    userId: row.user_id,
    category: row.category,
    priority: row.priority,
    status: row.status,
    assignedAgentId: row.assigned_agent_id,
    teamId: row.team_id,
    subject: row.subject,
    firstResponseDueAt: iso(row.first_response_due_at),
    nextResponseDueAt: iso(row.next_response_due_at),
    resolutionDueAt: iso(row.resolution_due_at),
    slaPausedAt: iso(row.sla_paused_at),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    resolvedAt: iso(row.resolved_at),
    closedAt: iso(row.closed_at),
    version: row.version.toString(),
  });
}

function supportTicketDto(row: TicketRow, canReadUserContext: boolean) {
  return Object.freeze({
    ...ticketDto(row),
    userId: canReadUserContext ? row.user_id : null,
  });
}

function messageDto(row: MessageRow, canReadUserContext = true) {
  return Object.freeze({
    id: row.id,
    clientMessageId: row.client_message_id,
    authorType: row.author_type,
    authorId: row.author_type === "TRADER" && !canReadUserContext ? null : row.author_id,
    visibility: row.visibility,
    body: row.body,
    createdAt: row.created_at.toISOString(),
  });
}

function assignmentDto(row: AssignmentRow) {
  return Object.freeze({
    id: row.id,
    ticketId: row.ticket_id,
    action: row.action,
    fromAgentId: row.from_agent_id,
    toAgentId: row.to_agent_id,
    actorAgentId: row.actor_agent_id,
    actorAdminId: row.actor_admin_id,
    reason: row.reason,
    createdAt: row.created_at.toISOString(),
  });
}

function statusEventDto(row: StatusEventRow, canReadUserContext: boolean) {
  return Object.freeze({
    id: row.id,
    ticketId: row.ticket_id,
    fromStatus: row.from_status,
    toStatus: row.to_status,
    actorType: row.actor_type,
    actorId: row.actor_type === "TRADER" && !canReadUserContext ? null : row.actor_id,
    reason: row.reason,
    createdAt: row.created_at.toISOString(),
  });
}

function escalationDto(row: EscalationRow) {
  return Object.freeze({
    id: row.id,
    ticketId: row.ticket_id,
    targetType: row.target_type,
    targetKey: row.target_key,
    reason: row.reason,
    summary: row.summary,
    status: row.status,
    createdByAgentId: row.created_by_agent_id,
    createdAt: row.created_at.toISOString(),
    resolvedAt: iso(row.resolved_at),
    resolution: row.resolution,
  });
}

/** DB-02: a name that cannot be decrypted is `null` here (both fields are already nullable). */
function customerContextDto(row: CustomerContextRow, names: () => NameDecryptor) {
  const name = profileName(row, names);
  return Object.freeze({
    id: row.id,
    displayNumber: row.display_number,
    email: row.email_original,
    status: row.status,
    firstName: name.firstName,
    lastName: name.lastName,
    countryCode: row.country_code,
  });
}

function publicTicketId(id: string): string {
  return `TK-${id.replaceAll("-", "").slice(0, 12).toUpperCase()}`;
}

function isExplicitEmailSearch(value: string | undefined): boolean {
  return value !== undefined && /^[^\s@]+@[^\s@]+$/.test(value.trim());
}

@Injectable()
export class SupportWorkspaceService {
  readonly #lifecycle: AccountLifecycleReadService;
  readonly #names = lazyProfileNameCodec();

  constructor(
    @Inject(RuntimeClients) private readonly clients: RuntimeClients,
    @Optional()
    @Inject(AccountLifecycleReadService)
    lifecycle?: AccountLifecycleReadService,
  ) {
    this.#lifecycle = lifecycle ?? new AccountLifecycleReadService(clients);
  }

  /**
   * Safe, read-only lifecycle context of the ticket customer's accounts. Gated exactly like the
   * customer context: without `context.user.read` there is no lookup and the result is `null`.
   * Visibility of the ticket (queue/team/assignment) is checked first. A read failure is `null`,
   * never a synthetic lifecycle.
   */
  async supportAccountLifecycles(
    agentId: string,
    ticketId: string,
    canReadUserContext: boolean,
    page: { readonly limit?: number; readonly cursor?: string | null } = {},
  ) {
    const ticket = await this.visibleSupportTicket(agentId, ticketId);
    if (!canReadUserContext) return null;
    try {
      return await this.#lifecycle.readSupport(ticket.user_id, page);
    } catch (error) {
      if ((error as { code?: unknown }).code === "VALIDATION_ERROR") throw error;
      return null;
    }
  }

  async createTraderTicket(input: {
    readonly userId: string;
    readonly category: TicketCategory;
    readonly subject: string;
    readonly description: string;
    readonly clientMessageId: string;
  }) {
    return withTransaction(this.clients.database.pool, async (transaction) => {
      const now = new Date();
      const ticketId = randomUUID();
      const messageId = randomUUID();
      const created = await transaction.query<TicketRow>(
        `INSERT INTO support_tickets
           (id,public_ticket_id,user_id,category,priority,status,assigned_agent_id,team_id,
            subject,created_at,updated_at,version)
         VALUES ($1,$2,$3,$4,'NORMAL','NEW',NULL,NULL,$5,$6,$6,0)
         RETURNING *`,
        [ticketId, publicTicketId(ticketId), input.userId, input.category, input.subject, now],
      );
      await transaction.query(
        `INSERT INTO support_messages
           (id,ticket_id,client_message_id,author_type,author_id,visibility,body,created_at)
         VALUES ($1,$2,$3,'TRADER',$4,'CUSTOMER_VISIBLE',$5,$6)`,
        [messageId, ticketId, input.clientMessageId, input.userId, input.description, now],
      );
      await transaction.query(
        `INSERT INTO ticket_status_events
           (id,ticket_id,from_status,to_status,actor_type,actor_id,reason,created_at)
         VALUES ($1,$2,NULL,'NEW','TRADER',$3,'TICKET_CREATED',$4)`,
        [randomUUID(), ticketId, input.userId, now],
      );
      const ticket = created.rows[0];
      if (ticket === undefined) throw new Error("TICKET_CREATE_FAILED");
      return ticketDto(ticket);
    });
  }

  async listTraderTickets(input: {
    readonly userId: string;
    readonly status?: TicketStatus;
    readonly category?: TicketCategory;
    readonly from?: Date;
    readonly to?: Date;
    readonly limit: number;
  }) {
    const result = await this.clients.database.query<TicketRow>(
      `SELECT * FROM support_tickets
        WHERE user_id=$1
          AND ($2::text IS NULL OR status=$2)
          AND ($3::text IS NULL OR category=$3)
          AND ($4::timestamptz IS NULL OR created_at >= $4)
          AND ($5::timestamptz IS NULL OR created_at <= $5)
        ORDER BY created_at DESC,id DESC LIMIT $6`,
      [
        input.userId,
        input.status ?? null,
        input.category ?? null,
        input.from ?? null,
        input.to ?? null,
        input.limit,
      ],
    );
    return Object.freeze(result.rows.map(ticketDto));
  }

  async traderTicket(userId: string, ticketId: string) {
    const ticketResult = await this.clients.database.query<TicketRow>(
      "SELECT * FROM support_tickets WHERE id=$1 AND user_id=$2",
      [ticketId, userId],
    );
    const ticket = ticketResult.rows[0];
    if (ticket === undefined) {
      throw new SupportWorkspaceError("SUPPORT_TICKET_NOT_FOUND", "Support ticket was not found");
    }
    const messages = await this.clients.database.query<MessageRow>(
      `SELECT * FROM support_messages
        WHERE ticket_id=$1 AND visibility='CUSTOMER_VISIBLE'
        ORDER BY created_at,id`,
      [ticketId],
    );
    return Object.freeze({
      ...ticketDto(ticket),
      messages: Object.freeze(messages.rows.map((row) => messageDto(row))),
    });
  }

  async addTraderMessage(input: {
    readonly userId: string;
    readonly ticketId: string;
    readonly clientMessageId: string;
    readonly body: string;
  }) {
    return withTransaction(this.clients.database.pool, async (transaction) => {
      const ticket = await this.lockTraderTicket(transaction, input.ticketId, input.userId);
      const message = await this.insertMessage(transaction, {
        ticketId: ticket.id,
        clientMessageId: input.clientMessageId,
        authorType: "TRADER",
        authorId: input.userId,
        visibility: "CUSTOMER_VISIBLE",
        body: input.body,
      });
      if (ticket.status === "RESOLVED" || ticket.status === "CLOSED") {
        const now = new Date();
        await transaction.query(
          `UPDATE support_tickets
              SET status='OPEN',resolved_at=NULL,closed_at=NULL,updated_at=$2,version=version+1
            WHERE id=$1`,
          [ticket.id, now],
        );
        await this.statusEvent(
          transaction,
          ticket,
          "OPEN",
          "TRADER",
          input.userId,
          "CUSTOMER_REPLY",
        );
      }
      return message;
    });
  }

  async reopenTraderTicket(userId: string, ticketId: string, reason: string | null) {
    return withTransaction(this.clients.database.pool, async (transaction) => {
      const ticket = await this.lockTraderTicket(transaction, ticketId, userId);
      return this.reopen(transaction, ticket, "TRADER", userId, reason ?? "TRADER_REOPEN");
    });
  }

  async queues(agentId: string) {
    const agent = await this.agent(agentId);
    const result = await this.clients.database.query<
      { queue: string; count: string } & QueryResultRow
    >(
      `WITH visible AS (
         SELECT * FROM support_tickets ticket
          WHERE ticket.team_id IS NULL OR ticket.team_id=$2 OR ticket.assigned_agent_id=$1
       )
       SELECT queue,COUNT(*)::text AS count FROM (
         SELECT CASE
           WHEN assigned_agent_id IS NULL THEN 'UNASSIGNED'
           WHEN assigned_agent_id=$1 AND status NOT IN ('RESOLVED','CLOSED') THEN 'MY'
           WHEN status='WAITING_ON_CUSTOMER' OR status='WAITING_INTERNAL' THEN 'WAITING'
           WHEN status='ESCALATED' THEN 'ESCALATED'
           WHEN priority='URGENT' THEN 'URGENT'
           WHEN status='RESOLVED' OR status='CLOSED' THEN 'RESOLVED'
           ELSE 'TEAM'
         END AS queue FROM visible
       ) queues GROUP BY queue ORDER BY queue`,
      [agentId, agent.team_id],
    );
    const counts = new Map(result.rows.map((row) => [row.queue, Number(row.count)]));
    return Object.freeze(
      ["UNASSIGNED", "MY", "TEAM", "WAITING", "ESCALATED", "URGENT", "RESOLVED"].map((queue) =>
        Object.freeze({ queue, count: counts.get(queue) ?? 0 }),
      ),
    );
  }

  async listSupportTickets(input: {
    readonly agentId: string;
    readonly status?: readonly TicketStatus[];
    readonly category?: readonly TicketCategory[];
    readonly priority?: readonly TicketPriority[];
    readonly ownerId?: string;
    readonly userId?: string;
    readonly query?: string;
    readonly from?: Date;
    readonly to?: Date;
    readonly limit: number;
    readonly canReadUserContext?: boolean;
  }) {
    if (
      input.canReadUserContext !== true &&
      (input.userId !== undefined || isExplicitEmailSearch(input.query))
    ) {
      throw new SupportWorkspaceError("SUPPORT_PERMISSION_DENIED", "Support permission is denied");
    }
    const agent = await this.agent(input.agentId);
    const customerSearch =
      input.canReadUserContext === true
        ? " OR customer.email_normalized ILIKE '%' || $8 || '%'"
        : "";
    const result = await this.clients.database.query<TicketRow>(
      `SELECT ticket.* FROM support_tickets ticket
         JOIN users customer ON customer.id=ticket.user_id
        WHERE (ticket.team_id IS NULL OR ticket.team_id=$2 OR ticket.assigned_agent_id=$1)
          AND ($3::text[] IS NULL OR ticket.status=ANY($3))
          AND ($4::text[] IS NULL OR ticket.category=ANY($4))
          AND ($5::text[] IS NULL OR ticket.priority=ANY($5))
          AND ($6::uuid IS NULL OR ticket.assigned_agent_id=$6)
          AND ($7::uuid IS NULL OR ticket.user_id=$7)
          AND ($8::text IS NULL OR ticket.public_ticket_id ILIKE '%' || $8 || '%'
               OR ticket.subject ILIKE '%' || $8 || '%'
               ${customerSearch})
          AND ($9::timestamptz IS NULL OR ticket.created_at >= $9)
          AND ($10::timestamptz IS NULL OR ticket.created_at <= $10)
        ORDER BY ticket.updated_at DESC,ticket.id DESC LIMIT $11`,
      [
        input.agentId,
        agent.team_id,
        input.status ?? null,
        input.category ?? null,
        input.priority ?? null,
        input.ownerId ?? null,
        input.userId ?? null,
        input.query ?? null,
        input.from ?? null,
        input.to ?? null,
        input.limit,
      ],
    );
    return Object.freeze(
      result.rows.map((row) => supportTicketDto(row, input.canReadUserContext === true)),
    );
  }

  async supportTicket(agentId: string, ticketId: string, canReadUserContext = false) {
    const ticket = await this.visibleSupportTicket(agentId, ticketId);
    const [messages, assignments, statuses, escalations] = await Promise.all([
      this.clients.database.query<MessageRow>(
        "SELECT * FROM support_messages WHERE ticket_id=$1 ORDER BY created_at,id",
        [ticketId],
      ),
      this.clients.database.query<AssignmentRow>(
        "SELECT * FROM ticket_assignments WHERE ticket_id=$1 ORDER BY created_at,id",
        [ticketId],
      ),
      this.clients.database.query<StatusEventRow>(
        "SELECT * FROM ticket_status_events WHERE ticket_id=$1 ORDER BY created_at,id",
        [ticketId],
      ),
      this.clients.database.query<EscalationRow>(
        "SELECT * FROM support_escalations WHERE ticket_id=$1 ORDER BY created_at,id",
        [ticketId],
      ),
    ]);
    const user = canReadUserContext
      ? await this.clients.database.query<CustomerContextRow>(
          `SELECT users.id,users.display_number::text,users.email_original,users.status,
                profile.first_name,profile.last_name,profile.first_name_encrypted,
                profile.last_name_encrypted,profile.country_code
           FROM users LEFT JOIN trader_profiles profile ON profile.user_id=users.id
          WHERE users.id=$1`,
          [ticket.user_id],
        )
      : null;
    const customer = user?.rows[0];
    let accountLifecycles: Awaited<ReturnType<AccountLifecycleReadService["readSupport"]>> | null =
      null;
    if (canReadUserContext) {
      try {
        accountLifecycles = await this.#lifecycle.readSupport(ticket.user_id, { limit: 25 });
      } catch {
        accountLifecycles = null;
      }
    }
    return Object.freeze({
      ...supportTicketDto(ticket, canReadUserContext),
      customer: customer === undefined ? null : customerContextDto(customer, this.#names),
      accountLifecycles,
      messages: Object.freeze(messages.rows.map((row) => messageDto(row, canReadUserContext))),
      assignments: Object.freeze(assignments.rows.map(assignmentDto)),
      statusEvents: Object.freeze(
        statuses.rows.map((row) => statusEventDto(row, canReadUserContext)),
      ),
      escalations: Object.freeze(escalations.rows.map(escalationDto)),
    });
  }

  async claim(agentId: string, ticketId: string) {
    return withTransaction(this.clients.database.pool, async (transaction) => {
      const ticket = await this.lockVisibleSupportTicket(transaction, agentId, ticketId);
      if (ticket.assigned_agent_id !== null) {
        throw new SupportWorkspaceError(
          "TICKET_ALREADY_CLAIMED",
          `Ticket is already assigned to ${ticket.assigned_agent_id}`,
        );
      }
      const now = new Date();
      const nextStatus = ticket.status === "NEW" ? "OPEN" : ticket.status;
      const updated = await transaction.query<TicketRow>(
        `UPDATE support_tickets SET assigned_agent_id=$2,status=$3,updated_at=$4,version=version+1
          WHERE id=$1 AND assigned_agent_id IS NULL RETURNING *`,
        [ticket.id, agentId, nextStatus, now],
      );
      const row = updated.rows[0];
      if (row === undefined) {
        throw new SupportWorkspaceError("TICKET_ALREADY_CLAIMED", "Ticket is already assigned");
      }
      await this.assignment(transaction, ticket.id, "CLAIM", null, agentId, agentId, null);
      if (ticket.status === "NEW") {
        await this.statusEvent(transaction, ticket, "OPEN", "SUPPORT", agentId, "CLAIM");
      }
      await recordAdminAuditEvent(transaction, {
        before: { assignedAgentId: ticket.assigned_agent_id, status: ticket.status },
        after: { assignedAgentId: agentId, status: nextStatus },
      });
      return supportTicketDto(row, false);
    });
  }

  async release(agentId: string, ticketId: string, reason: string | null) {
    return withTransaction(this.clients.database.pool, async (transaction) => {
      const ticket = await this.lockVisibleSupportTicket(transaction, agentId, ticketId);
      if (ticket.assigned_agent_id !== agentId) {
        throw new SupportWorkspaceError(
          "TICKET_OWNERSHIP_REQUIRED",
          "Ticket ownership is required",
        );
      }
      const updated = await transaction.query<TicketRow>(
        `UPDATE support_tickets SET assigned_agent_id=NULL,updated_at=$2,version=version+1
          WHERE id=$1 AND assigned_agent_id=$3 RETURNING *`,
        [ticket.id, new Date(), agentId],
      );
      await this.assignment(transaction, ticket.id, "RELEASE", agentId, null, agentId, reason);
      await recordAdminAuditEvent(transaction, {
        before: { assignedAgentId: agentId },
        after: { assignedAgentId: null, reason },
      });
      return supportTicketDto(updated.rows[0] ?? ticket, false);
    });
  }

  async changeOwner(input: {
    readonly agentId: string;
    readonly ticketId: string;
    readonly toAgentId: string;
    readonly action: OwnershipAction;
    readonly reason: string | null;
  }) {
    return withTransaction(this.clients.database.pool, async (transaction) => {
      const ticket = await this.lockVisibleSupportTicket(
        transaction,
        input.agentId,
        input.ticketId,
      );
      if (input.action === "TRANSFER" && ticket.assigned_agent_id !== input.agentId) {
        throw new SupportWorkspaceError(
          "TICKET_OWNERSHIP_REQUIRED",
          "Ticket ownership is required",
        );
      }
      if (ticket.assigned_agent_id === input.toAgentId) {
        throw new SupportWorkspaceError("TICKET_OWNER_UNCHANGED", "Ticket already has this owner");
      }
      if (input.action === "OVERRIDE" && input.reason === null) {
        throw new SupportWorkspaceError("OVERRIDE_REASON_REQUIRED", "Override reason is required");
      }
      const target = await transaction.query<AgentRow>(
        "SELECT id,team_id,status FROM support_agents WHERE id=$1 FOR SHARE",
        [input.toAgentId],
      );
      const targetAgent = target.rows[0];
      if (targetAgent === undefined || targetAgent.status !== "ACTIVE") {
        throw new SupportWorkspaceError("SUPPORT_AGENT_NOT_FOUND", "Target agent was not found");
      }
      const updated = await transaction.query<TicketRow>(
        `UPDATE support_tickets
            SET assigned_agent_id=$2,team_id=$3,updated_at=$4,version=version+1
          WHERE id=$1 RETURNING *`,
        [ticket.id, targetAgent.id, targetAgent.team_id, new Date()],
      );
      await this.assignment(
        transaction,
        ticket.id,
        input.action,
        ticket.assigned_agent_id,
        targetAgent.id,
        input.agentId,
        input.reason,
      );
      const row = updated.rows[0];
      if (row === undefined) throw new Error("TICKET_OWNER_UPDATE_FAILED");
      await recordAdminAuditEvent(transaction, {
        before: { assignedAgentId: ticket.assigned_agent_id, teamId: ticket.team_id },
        after: {
          assignedAgentId: targetAgent.id,
          teamId: targetAgent.team_id,
          ownershipAction: input.action,
          reason: input.reason,
        },
      });
      return supportTicketDto(row, false);
    });
  }

  async addSupportMessage(input: {
    readonly agentId: string;
    readonly ticketId: string;
    readonly clientMessageId: string;
    readonly body: string;
    readonly internal: boolean;
  }) {
    return withTransaction(this.clients.database.pool, async (transaction) => {
      const ticket = await this.lockVisibleSupportTicket(
        transaction,
        input.agentId,
        input.ticketId,
      );
      if (!input.internal && ticket.assigned_agent_id !== input.agentId) {
        throw new SupportWorkspaceError(
          "TICKET_OWNERSHIP_REQUIRED",
          "Ticket ownership is required",
        );
      }
      const message = await this.insertMessage(transaction, {
        ticketId: ticket.id,
        clientMessageId: input.clientMessageId,
        authorType: "SUPPORT",
        authorId: input.agentId,
        visibility: input.internal ? "INTERNAL_NOTE" : "CUSTOMER_VISIBLE",
        body: input.body,
      });
      // The message body is customer/support content and is not copied into the audit trail.
      await recordAdminAuditEvent(transaction, {
        after: {
          visibility: input.internal ? "INTERNAL_NOTE" : "CUSTOMER_VISIBLE",
          clientMessageId: input.clientMessageId,
          bodyLength: input.body.length,
        },
      });
      return message;
    });
  }

  async escalate(agentId: string, ticketId: string, reason: string, summary: string) {
    return withTransaction(this.clients.database.pool, async (transaction) => {
      const ticket = await this.lockVisibleSupportTicket(transaction, agentId, ticketId);
      if (ticket.status === "ESCALATED") {
        throw new SupportWorkspaceError("TICKET_ALREADY_ESCALATED", "Ticket is already escalated");
      }
      const now = new Date();
      const escalationId = randomUUID();
      await transaction.query(
        `INSERT INTO support_escalations
           (id,ticket_id,target_type,target_key,reason,summary,status,created_by_agent_id,created_at)
         VALUES ($1,$2,'SUPER_ADMIN','SUPER_ADMIN',$3,$4,'OPEN',$5,$6)`,
        [escalationId, ticket.id, reason, summary, agentId, now],
      );
      const updated = await transaction.query<TicketRow>(
        `UPDATE support_tickets SET status='ESCALATED',updated_at=$2,version=version+1
          WHERE id=$1 RETURNING *`,
        [ticket.id, now],
      );
      await this.statusEvent(transaction, ticket, "ESCALATED", "SUPPORT", agentId, reason);
      const row = updated.rows[0];
      if (row === undefined) throw new Error("TICKET_ESCALATION_FAILED");
      await recordAdminAuditEvent(transaction, {
        before: { status: ticket.status },
        after: { status: "ESCALATED", escalationId, reason, summary },
      });
      return Object.freeze({ escalationId, ticket: supportTicketDto(row, false) });
    });
  }

  async resolve(agentId: string, ticketId: string, reason: string | null) {
    return withTransaction(this.clients.database.pool, async (transaction) => {
      const ticket = await this.lockVisibleSupportTicket(transaction, agentId, ticketId);
      if (ticket.assigned_agent_id !== agentId) {
        throw new SupportWorkspaceError(
          "TICKET_OWNERSHIP_REQUIRED",
          "Ticket ownership is required",
        );
      }
      if (ticket.status === "RESOLVED" || ticket.status === "CLOSED") {
        throw new SupportWorkspaceError("TICKET_STATE_INVALID", "Ticket cannot be resolved");
      }
      const now = new Date();
      const updated = await transaction.query<TicketRow>(
        `UPDATE support_tickets SET status='RESOLVED',resolved_at=$2,updated_at=$2,version=version+1
          WHERE id=$1 RETURNING *`,
        [ticket.id, now],
      );
      await this.statusEvent(transaction, ticket, "RESOLVED", "SUPPORT", agentId, reason);
      const row = updated.rows[0];
      if (row === undefined) throw new Error("TICKET_RESOLVE_FAILED");
      await recordAdminAuditEvent(transaction, {
        before: { status: ticket.status },
        after: { status: "RESOLVED", reason },
      });
      return supportTicketDto(row, false);
    });
  }

  async reopenSupportTicket(agentId: string, ticketId: string, reason: string | null) {
    return withTransaction(this.clients.database.pool, async (transaction) => {
      const ticket = await this.lockVisibleSupportTicket(transaction, agentId, ticketId);
      const reopened = await this.reopen(transaction, ticket, "SUPPORT", agentId, reason);
      await recordAdminAuditEvent(transaction, {
        before: { status: ticket.status },
        after: { status: "OPEN", reason },
      });
      return reopened;
    });
  }

  private async agent(agentId: string): Promise<AgentRow> {
    const result = await this.clients.database.query<AgentRow>(
      "SELECT id,team_id,status FROM support_agents WHERE id=$1",
      [agentId],
    );
    const agent = result.rows[0];
    if (agent === undefined || agent.status !== "ACTIVE") {
      throw new SupportWorkspaceError("SUPPORT_AGENT_NOT_FOUND", "Support agent was not found");
    }
    return agent;
  }

  private async visibleSupportTicket(agentId: string, ticketId: string): Promise<TicketRow> {
    const agent = await this.agent(agentId);
    const result = await this.clients.database.query<TicketRow>(
      `SELECT * FROM support_tickets ticket WHERE ticket.id=$1
        AND (ticket.team_id IS NULL OR ticket.team_id=$3 OR ticket.assigned_agent_id=$2)`,
      [ticketId, agentId, agent.team_id],
    );
    const ticket = result.rows[0];
    if (ticket === undefined) {
      throw new SupportWorkspaceError("SUPPORT_TICKET_NOT_FOUND", "Support ticket was not found");
    }
    return ticket;
  }

  private async lockVisibleSupportTicket(
    transaction: DatabaseTransaction,
    agentId: string,
    ticketId: string,
  ): Promise<TicketRow> {
    const agent = await transaction.query<AgentRow>(
      "SELECT id,team_id,status FROM support_agents WHERE id=$1",
      [agentId],
    );
    const currentAgent = agent.rows[0];
    if (currentAgent === undefined || currentAgent.status !== "ACTIVE") {
      throw new SupportWorkspaceError("SUPPORT_AGENT_NOT_FOUND", "Support agent was not found");
    }
    const result = await transaction.query<TicketRow>(
      `SELECT * FROM support_tickets ticket WHERE ticket.id=$1
        AND (ticket.team_id IS NULL OR ticket.team_id=$3 OR ticket.assigned_agent_id=$2)
        FOR UPDATE`,
      [ticketId, agentId, currentAgent.team_id],
    );
    const ticket = result.rows[0];
    if (ticket === undefined) {
      throw new SupportWorkspaceError("SUPPORT_TICKET_NOT_FOUND", "Support ticket was not found");
    }
    return ticket;
  }

  private async lockTraderTicket(
    transaction: DatabaseTransaction,
    ticketId: string,
    userId: string,
  ): Promise<TicketRow> {
    const result = await transaction.query<TicketRow>(
      "SELECT * FROM support_tickets WHERE id=$1 AND user_id=$2 FOR UPDATE",
      [ticketId, userId],
    );
    const ticket = result.rows[0];
    if (ticket === undefined) {
      throw new SupportWorkspaceError("SUPPORT_TICKET_NOT_FOUND", "Support ticket was not found");
    }
    return ticket;
  }

  private async insertMessage(
    transaction: DatabaseTransaction,
    input: {
      readonly ticketId: string;
      readonly clientMessageId: string;
      readonly authorType: "TRADER" | "SUPPORT";
      readonly authorId: string;
      readonly visibility: "CUSTOMER_VISIBLE" | "INTERNAL_NOTE";
      readonly body: string;
    },
  ) {
    const prior = await transaction.query<MessageRow>(
      `SELECT * FROM support_messages
        WHERE ticket_id=$1 AND author_type=$2 AND client_message_id=$3`,
      [input.ticketId, input.authorType, input.clientMessageId],
    );
    const existing = prior.rows[0];
    if (existing !== undefined) {
      if (
        existing.author_id !== input.authorId ||
        existing.visibility !== input.visibility ||
        existing.body !== input.body
      ) {
        throw new SupportWorkspaceError(
          "TICKET_MESSAGE_IDEMPOTENCY_CONFLICT",
          "Message key was already used with different content",
        );
      }
      return messageDto(existing);
    }
    const inserted = await transaction.query<MessageRow>(
      `INSERT INTO support_messages
         (id,ticket_id,client_message_id,author_type,author_id,visibility,body,created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [
        randomUUID(),
        input.ticketId,
        input.clientMessageId,
        input.authorType,
        input.authorId,
        input.visibility,
        input.body,
        new Date(),
      ],
    );
    const row = inserted.rows[0];
    if (row === undefined) throw new Error("TICKET_MESSAGE_CREATE_FAILED");
    return messageDto(row);
  }

  private async assignment(
    transaction: DatabaseTransaction,
    ticketId: string,
    action: "CLAIM" | "RELEASE" | OwnershipAction,
    fromAgentId: string | null,
    toAgentId: string | null,
    actorAgentId: string,
    reason: string | null,
  ): Promise<void> {
    await transaction.query(
      `INSERT INTO ticket_assignments
         (id,ticket_id,action,from_agent_id,to_agent_id,actor_agent_id,reason,created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [randomUUID(), ticketId, action, fromAgentId, toAgentId, actorAgentId, reason, new Date()],
    );
  }

  private async statusEvent(
    transaction: DatabaseTransaction,
    ticket: TicketRow,
    toStatus: TicketStatus,
    actorType: "TRADER" | "SUPPORT",
    actorId: string,
    reason: string | null,
  ): Promise<void> {
    await transaction.query(
      `INSERT INTO ticket_status_events
         (id,ticket_id,from_status,to_status,actor_type,actor_id,reason,created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [randomUUID(), ticket.id, ticket.status, toStatus, actorType, actorId, reason, new Date()],
    );
  }

  private async reopen(
    transaction: DatabaseTransaction,
    ticket: TicketRow,
    actorType: "TRADER" | "SUPPORT",
    actorId: string,
    reason: string | null,
  ) {
    if (ticket.status !== "RESOLVED" && ticket.status !== "CLOSED") {
      throw new SupportWorkspaceError(
        "TICKET_STATE_INVALID",
        "Only resolved or closed tickets reopen",
      );
    }
    const updated = await transaction.query<TicketRow>(
      `UPDATE support_tickets
          SET status='OPEN',resolved_at=NULL,closed_at=NULL,updated_at=$2,version=version+1
        WHERE id=$1 RETURNING *`,
      [ticket.id, new Date()],
    );
    await this.statusEvent(transaction, ticket, "OPEN", actorType, actorId, reason);
    const row = updated.rows[0];
    if (row === undefined) throw new Error("TICKET_REOPEN_FAILED");
    return actorType === "TRADER" ? ticketDto(row) : supportTicketDto(row, false);
  }
}
