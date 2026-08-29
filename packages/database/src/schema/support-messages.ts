import type { SupportMessageId, SupportConversationId } from "@propfirm/shared";

export interface SupportMessageEntity {
  readonly id: SupportMessageId;
  readonly conversationId: SupportConversationId;
  readonly senderType: string;
  readonly senderId: string;
  readonly content: string;
  readonly isInternalNote: boolean;
  readonly createdAt: Date;
}
