import type { SupportConversationId, StaffUserId } from "@propfirm/shared";

export interface SupportNoteEntity {
  readonly id: string;
  readonly conversationId: SupportConversationId;
  readonly authorStaffId: StaffUserId;
  readonly content: string;
  readonly createdAt: Date;
}
