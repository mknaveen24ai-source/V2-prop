import { normalizeChainAddress } from "./addresses.js";
import {
  bearerHeaders,
  chainRequest,
  isRecord,
  parseJsonBody,
  requireOk,
  sourceHost,
} from "./chain-http.js";
import {
  ChainSourceError,
  type ChainAdapter,
  type ChainEndpoint,
  type ChainHttpOptions,
  type ChainLookup,
  type ObservedTransfer,
} from "./chain-types.js";

/** Bitcoin mainnet through the mempool.space REST API (or a compatible self-hosted instance). */
export class BitcoinChainAdapter implements ChainAdapter {
  readonly chain = "BTC" as const;
  readonly source: string;

  constructor(
    private readonly endpoint: ChainEndpoint,
    private readonly http: ChainHttpOptions,
  ) {
    this.source = sourceHost(endpoint);
  }

  async lookup(txReference: string): Promise<ChainLookup> {
    const headers = bearerHeaders(this.endpoint);
    const transaction = await chainRequest(
      this.http,
      `${this.endpoint.baseUrl}/tx/${txReference}`,
      { method: "GET", headers },
    );
    if (transaction.status === 404) return { found: false };
    const body = parseJsonBody(requireOk(transaction));
    if (!isRecord(body) || body["txid"] !== txReference || !Array.isArray(body["vout"]))
      throw new ChainSourceError("MALFORMED", "unexpected transaction shape");
    const status = body["status"];
    const confirmed = isRecord(status) && status["confirmed"] === true;
    const height = isRecord(status) ? status["block_height"] : undefined;
    let confirmations = 0;
    let blockHeight: number | null = null;
    let blockTime: Date | null = null;
    if (confirmed) {
      if (typeof height !== "number" || !Number.isInteger(height))
        throw new ChainSourceError("MALFORMED", "confirmed transaction without a block height");
      const seconds = isRecord(status) ? status["block_time"] : undefined;
      if (typeof seconds !== "number" || !Number.isSafeInteger(seconds) || seconds <= 0)
        throw new ChainSourceError("MALFORMED", "confirmed transaction without a block time");
      blockTime = new Date(seconds * 1000);
      const tip = requireOk(
        await chainRequest(this.http, `${this.endpoint.baseUrl}/blocks/tip/height`, {
          method: "GET",
          headers,
        }),
      );
      const tipHeight = Number(tip.text.trim());
      if (!Number.isInteger(tipHeight) || tipHeight < height)
        throw new ChainSourceError("MALFORMED", "implausible chain tip");
      blockHeight = height;
      confirmations = tipHeight - height + 1;
    }
    const transfers: ObservedTransfer[] = [];
    for (const output of body["vout"] as unknown[]) {
      if (!isRecord(output)) throw new ChainSourceError("MALFORMED", "unexpected output shape");
      const value = output["value"];
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
        throw new ChainSourceError("MALFORMED", "unexpected output value");
      const address = output["scriptpubkey_address"];
      // Outputs without an address (OP_RETURN, bare scripts) cannot be a payout destination.
      if (typeof address !== "string") continue;
      const recipient = normalizeChainAddress("BTC", address);
      if (recipient === null) continue;
      transfers.push({ tokenContract: null, sender: null, recipient, amountUnits: BigInt(value) });
    }
    const inputAddresses: string[] = [];
    for (const input of Array.isArray(body["vin"]) ? (body["vin"] as unknown[]) : []) {
      const prevout = isRecord(input) ? input["prevout"] : undefined;
      const address = isRecord(prevout) ? prevout["scriptpubkey_address"] : undefined;
      const normalized = typeof address === "string" ? normalizeChainAddress("BTC", address) : null;
      if (normalized !== null) inputAddresses.push(normalized);
    }
    return {
      found: true,
      succeeded: true,
      confirmations,
      blockHeight,
      blockTime,
      transfers,
      inputAddresses,
    };
  }
}
