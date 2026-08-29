/**
 * @apps/support - Support Queue Component Contracts
 */

export interface SupportQueueItem {
  readonly conversationId: string;
  readonly customerName: string;
  readonly waitTimeMinutes: number;
  readonly priority: "LOW" | "MEDIUM" | "HIGH" | "URGENT";
}
