export interface NormalizedTick {
  readonly marketState?: "OPEN" | "CLOSED" | "SUSPENDED";
  readonly symbol: string;
  readonly bid: string;
  readonly ask: string;
  readonly providerTimestamp: string | null;
  readonly receivedTimestamp: string;
  readonly providerId: string;
  readonly feedInstanceId: string;
  readonly rawSymbol: string;
}
