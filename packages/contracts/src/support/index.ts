import type {
  SupportConversationId,
  SupportMessageId,
  SupportTicketId,
  StaffUserId,
  UserId,
  ISODateString,
} from "@propfirm/shared";

export type ConversationStatus =
  | "UNASSIGNED"
  | "ASSIGNED"
  | "WAITING_USER"
  | "WAITING_AGENT"
  | "ESCALATED"
  | "RESOLVED";
export type TicketPriority = "LOW" | "MEDIUM" | "HIGH" | "URGENT";
export type MessageSenderType = "USER" | "AGENT" | "SYSTEM" | "BOT";

export interface SupportConversationDto {
  readonly id: SupportConversationId;
  readonly userId: UserId;
  readonly assignedAgentId?: StaffUserId;
  readonly status: ConversationStatus;
  readonly subject?: string;
  readonly tags: readonly string[];
  readonly lastMessageAt: ISODateString;
  readonly createdAt: ISODateString;
}

export interface SupportMessageDto {
  readonly id: SupportMessageId;
  readonly conversationId: SupportConversationId;
  readonly senderType: MessageSenderType;
  readonly senderId: string;
  readonly content: string;
  readonly attachments?: readonly string[];
  readonly isInternalNote: boolean;
  readonly createdAt: ISODateString;
}

export interface ClaimConversationRequestDto {
  readonly conversationId: SupportConversationId;
}

export interface TransferConversationRequestDto {
  readonly conversationId: SupportConversationId;
  readonly targetAgentId: StaffUserId;
  readonly note?: string;
}

export interface EscalateConversationRequestDto {
  readonly conversationId: SupportConversationId;
  readonly reason: string;
}

export interface CannedReplyDto {
  readonly id: string;
  readonly shortcut: string;
  readonly title: string;
  readonly content: string;
  readonly category: string;
}

export interface SupportTicketDto {
  readonly id: SupportTicketId;
  readonly conversationId: SupportConversationId;
  readonly priority: TicketPriority;
  readonly slaDueDate: ISODateString;
  readonly isSlaBreached: boolean;
}
