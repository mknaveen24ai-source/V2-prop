import { z } from "zod";
import {
  TICKET_CATEGORIES,
  TICKET_PRIORITIES,
  TICKET_STATUSES,
} from "../application/support-workspace.service.js";

const nonblank = z.string().trim().min(1);
const optionalDate = z.coerce.date().optional();

export const traderTicketFiltersSchema = z
  .object({
    status: z.enum(TICKET_STATUSES).optional(),
    category: z.enum(TICKET_CATEGORIES).optional(),
    from: optionalDate,
    to: optionalDate,
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

export const createTraderTicketSchema = z
  .object({
    category: z.enum(TICKET_CATEGORIES),
    subject: nonblank.max(240),
    description: nonblank.max(20_000),
    attachments: z.array(z.never()).max(0).optional(),
  })
  .strict();

export const messageSchema = z.object({ message: nonblank.max(20_000) }).strict();
export const optionalReasonSchema = z.object({ reason: nonblank.max(2_000).optional() }).strict();
export const transferSchema = z
  .object({
    toAgentId: z.string().uuid(),
    action: z.enum(["TRANSFER", "REASSIGN", "OVERRIDE"] as const).default("TRANSFER"),
    reason: nonblank.max(2_000).optional(),
  })
  .strict();
export const escalationSchema = z
  .object({ reason: nonblank.max(2_000), summary: nonblank.max(10_000) })
  .strict();

export const supportTicketFiltersSchema = z
  .object({
    status: z.enum(TICKET_STATUSES).optional(),
    category: z.enum(TICKET_CATEGORIES).optional(),
    priority: z.enum(TICKET_PRIORITIES).optional(),
    owner: z.string().uuid().optional(),
    userId: z.string().uuid().optional(),
    from: optionalDate,
    to: optionalDate,
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();

export const supportTicketSearchSchema = z
  .object({
    query: nonblank.max(200).optional(),
    status: z.array(z.enum(TICKET_STATUSES)).max(7).optional(),
    category: z.array(z.enum(TICKET_CATEGORIES)).max(9).optional(),
    priority: z.array(z.enum(TICKET_PRIORITIES)).max(4).optional(),
    ownerId: z.string().uuid().optional(),
    userId: z.string().uuid().optional(),
    from: optionalDate,
    to: optionalDate,
    limit: z.number().int().min(1).max(100).default(50),
  })
  .strict();

export type TraderTicketFilters = z.infer<typeof traderTicketFiltersSchema>;
export type CreateTraderTicketRequest = z.infer<typeof createTraderTicketSchema>;
export type MessageRequest = z.infer<typeof messageSchema>;
export type OptionalReasonRequest = z.infer<typeof optionalReasonSchema>;
export type TransferRequest = z.infer<typeof transferSchema>;
export type EscalationRequest = z.infer<typeof escalationSchema>;
export type SupportTicketFilters = z.infer<typeof supportTicketFiltersSchema>;
export type SupportTicketSearch = z.infer<typeof supportTicketSearchSchema>;
