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
import type { PayoutChain } from "../../domain/payout-rail.js";

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const HEX_QUANTITY = /^0x[0-9a-f]+$/i;
const HEX_TOPIC = /^0x[0-9a-f]{64}$/i;

/** Ethereum and BNB Smart Chain (ERC20/BEP20) through a public JSON-RPC endpoint. */
export class EvmChainAdapter implements ChainAdapter {
  readonly source: string;
  #nextId = 1;

  constructor(
    readonly chain: Extract<PayoutChain, "ETHEREUM" | "BSC">,
    private readonly endpoint: ChainEndpoint,
    private readonly http: ChainHttpOptions,
  ) {
    this.source = sourceHost(endpoint);
  }

  private async call(method: string, params: readonly unknown[]): Promise<unknown> {
    const id = this.#nextId++;
    const response = await chainRequest(this.http, this.endpoint.baseUrl, {
      method: "POST",
      headers: { "content-type": "application/json", ...bearerHeaders(this.endpoint) },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    const body = parseJsonBody(requireOk(response));
    if (!isRecord(body)) throw new ChainSourceError("MALFORMED", "unexpected RPC response");
    if (body["error"] !== undefined) throw new ChainSourceError("RPC_ERROR", method);
    if (!("result" in body)) throw new ChainSourceError("MALFORMED", "RPC response without result");
    return body["result"];
  }

  async lookup(txReference: string): Promise<ChainLookup> {
    const [receipt, tipHex] = await Promise.all([
      this.call("eth_getTransactionReceipt", [txReference]),
      this.call("eth_blockNumber", []),
    ]);
    // A pending or unknown transaction has no receipt yet.
    if (receipt === null) return { found: false };
    if (!isRecord(receipt) || String(receipt["transactionHash"]).toLowerCase() !== txReference)
      throw new ChainSourceError("MALFORMED", "unexpected receipt");
    const blockHex = receipt["blockNumber"];
    if (
      typeof blockHex !== "string" ||
      !HEX_QUANTITY.test(blockHex) ||
      typeof tipHex !== "string" ||
      !HEX_QUANTITY.test(tipHex)
    )
      throw new ChainSourceError("MALFORMED", "unexpected block number");
    const blockHeight = Number(BigInt(blockHex));
    const tip = Number(BigInt(tipHex));
    if (!Number.isSafeInteger(blockHeight) || !Number.isSafeInteger(tip) || tip < blockHeight)
      throw new ChainSourceError("MALFORMED", "implausible chain tip");
    // A receipt carries no time; the block does (seconds, hex).
    const block = await this.call("eth_getBlockByNumber", [blockHex, false]);
    const secondsHex = isRecord(block) ? block["timestamp"] : undefined;
    if (typeof secondsHex !== "string" || !HEX_QUANTITY.test(secondsHex))
      throw new ChainSourceError("MALFORMED", "block without a timestamp");
    const seconds = Number(BigInt(secondsHex));
    if (!Number.isSafeInteger(seconds) || seconds <= 0)
      throw new ChainSourceError("MALFORMED", "implausible block timestamp");
    const transfers: ObservedTransfer[] = [];
    for (const log of Array.isArray(receipt["logs"]) ? (receipt["logs"] as unknown[]) : []) {
      if (!isRecord(log)) continue;
      const { address, topics, data } = log;
      // ERC20 Transfer has three topics (signature, from, to); ERC721 has four and is not a payout.
      if (
        typeof address !== "string" ||
        !Array.isArray(topics) ||
        topics.length !== 3 ||
        String(topics[0]).toLowerCase() !== TRANSFER_TOPIC ||
        typeof topics[1] !== "string" ||
        typeof topics[2] !== "string" ||
        !HEX_TOPIC.test(topics[1]) ||
        !HEX_TOPIC.test(topics[2]) ||
        typeof data !== "string" ||
        !HEX_QUANTITY.test(data)
      )
        continue;
      const contract = normalizeChainAddress(this.chain, address);
      const sender = normalizeChainAddress(this.chain, `0x${topics[1].slice(26)}`);
      const recipient = normalizeChainAddress(this.chain, `0x${topics[2].slice(26)}`);
      if (contract === null || sender === null || recipient === null) continue;
      transfers.push({ tokenContract: contract, sender, recipient, amountUnits: BigInt(data) });
    }
    return {
      found: true,
      succeeded: receipt["status"] === "0x1",
      confirmations: tip - blockHeight + 1,
      blockHeight,
      blockTime: new Date(seconds * 1000),
      transfers,
      inputAddresses: [],
    };
  }
}
