export interface SymbolSpecification {
  readonly symbol: string;
  readonly baseCurrency: string;
  readonly quoteCurrency: string;
  readonly contractSize: number;
  readonly minVolume: number;
  readonly maxVolume: number;
  readonly volumeStep: number;
  readonly digits: number;
}

export class SymbolRegistry {
  private readonly specs: Map<string, SymbolSpecification> = new Map();

  public register(spec: SymbolSpecification): void {
    this.specs.set(spec.symbol.toUpperCase(), spec);
  }

  public get(symbol: string): SymbolSpecification | undefined {
    return this.specs.get(symbol.toUpperCase());
  }
}
