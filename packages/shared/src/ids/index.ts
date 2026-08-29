/**
 * @propfirm/shared - Strongly Typed & Branded Identifier Types
 */

declare const __brand: unique symbol;
export type Brand<K, T> = K & { readonly [__brand]: T };

export type UserId = Brand<string, "UserId">;
export type StaffUserId = Brand<string, "StaffUserId">;
export type AccountId = Brand<string, "AccountId">;
export type ChallengeId = Brand<string, "ChallengeId">;
export type OrderId = Brand<string, "OrderId">;
export type TradeId = Brand<string, "TradeId">;
export type PositionId = Brand<string, "PositionId">;
export type SupportConversationId = Brand<string, "SupportConversationId">;
export type SupportMessageId = Brand<string, "SupportMessageId">;
export type SupportTicketId = Brand<string, "SupportTicketId">;
export type PaymentId = Brand<string, "PaymentId">;
export type PayoutId = Brand<string, "PayoutId">;
export type AuditLogId = Brand<string, "AuditLogId">;
export type CompetitionId = Brand<string, "CompetitionId">;

export function createTypedId<T extends Brand<string, any>>(id: string): T {
  return id as T;
}
