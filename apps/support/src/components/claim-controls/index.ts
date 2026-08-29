/**
 * @apps/support - Claim Controls Component Contracts
 */

export interface ClaimControlsProps {
  readonly conversationId: string;
  readonly isClaimed: boolean;
  readonly claimedByAgentId?: string;
  readonly onClaim: (conversationId: string) => Promise<void>;
  readonly onRelease: (conversationId: string) => Promise<void>;
  readonly onTransfer: (
    conversationId: string,
    targetAgentId: string,
  ) => Promise<void>;
  readonly onEscalate: (
    conversationId: string,
    reason: string,
  ) => Promise<void>;
  readonly onResolve: (conversationId: string) => Promise<void>;
}
