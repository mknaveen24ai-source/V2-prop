export { supportTeams, type NewSupportTeam, type SupportTeam } from "./support-teams.js";
export {
  SUPPORT_TICKET_CATEGORIES,
  SUPPORT_TICKET_PRIORITIES,
  SUPPORT_TICKET_STATUSES,
  supportTickets,
  type NewSupportTicket,
  type SupportTicket,
  type SupportTicketCategory,
  type SupportTicketPriority,
  type SupportTicketStatus,
} from "./support-tickets.js";
export {
  SUPPORT_MESSAGE_AUTHOR_TYPES,
  SUPPORT_MESSAGE_VISIBILITIES,
  supportMessages,
  type NewSupportMessage,
  type SupportMessage,
  type SupportMessageAuthorType,
  type SupportMessageVisibility,
} from "./support-messages.js";
export {
  TICKET_ASSIGNMENT_ACTIONS,
  ticketAssignments,
  type NewTicketAssignment,
  type TicketAssignment,
  type TicketAssignmentAction,
} from "./ticket-assignments.js";
export {
  ticketStatusEvents,
  type NewTicketStatusEvent,
  type TicketStatusEvent,
} from "./ticket-status-events.js";
export {
  SUPPORT_ESCALATION_STATUSES,
  supportEscalations,
  type NewSupportEscalation,
  type SupportEscalation,
  type SupportEscalationStatus,
} from "./support-escalations.js";
