import type {
  SupportConversationId,
  UserId,
  StaffUserId,
} from "@propfirm/shared";

export interface SupportConversationEntity {
  readonly id: SupportConversationId;
  readonly userId: UserId;
  readonly assignedAgentId?: StaffUserId | null;
  readonly status: string;
  readonly subject?: string | null;
  readonly lastMessageAt: Date;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}
