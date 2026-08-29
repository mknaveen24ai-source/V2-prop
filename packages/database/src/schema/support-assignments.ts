import type { SupportConversationId, StaffUserId } from "@propfirm/shared";

export interface SupportAssignmentEntity {
  readonly id: string;
  readonly conversationId: SupportConversationId;
  readonly agentId: StaffUserId;
  readonly assignedByStaffId?: StaffUserId | null;
  readonly assignedAt: Date;
  readonly releasedAt?: Date | null;
}
