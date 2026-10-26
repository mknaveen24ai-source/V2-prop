import { chainRequest, isRecord, parseJsonBody, requireOk, sourceHost } from "./chain-http.js";
import {
  ChainSourceError,
  type ChainAdapter,
  type ChainEndpoint,
  type ChainHttpOptions,
  type ChainLookup,
  type ObservedTransfer,
} from "./chain-types.js";

/** keccak256("Transfer(address,address,uint256)"), the ERC20/TRC20 Transfer event topic. */
export const TRANSFER_EVENT_TOPIC =
  "ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

const HEX_40 = /^[0-9a-f]{40}$/i;
const HEX_64 = /^[0-9a-f]{64}$/i;

/** Tron (TRC20) through the TronGrid full-node HTTP API. */
export class TronChainAdapter implements ChainAdapter {
  readonly chain = "TRON" as const;
  readonly source: string;

  constructor(
    private readonly endpoint: ChainEndpoint,
    private readonly http: ChainHttpOptions,
  ) {
    this.source = sourceHost(endpoint);
  }

  private post(path: string, payload: unknown) {
    return chainRequest(this.http, `${this.endpoint.baseUrl}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(this.endpoint.apiKey === null ? {} : { "TRON-PRO-API-KEY": this.endpoint.apiKey }),
      },
      body: JSON.stringify(payload),
    });
  }

  async lookup(txReference: string): Promise<ChainLookup> {
    const info = parseJsonBody(
      requireOk(await this.post("/wallet/gettransactioninfobyid", { value: txReference })),
    );
    if (!isRecord(info)) throw new ChainSourceError("MALFORMED", "unexpected transaction shape");
    // TronGrid answers `{}` for an unknown transaction.
    if (Object.keys(info).length === 0) return { found: false };
    if (typeof info["id"] !== "string" || info["id"].toLowerCase() !== txReference)
      throw new ChainSourceError("MALFORMED", "transaction id mismatch");
    const blockNumber = info["blockNumber"];
    if (typeof blockNumber !== "number" || !Number.isInteger(blockNumber) || blockNumber < 0)
      throw new ChainSourceError("MALFORMED", "transaction without a block number");
    const timestamp = info["blockTimeStamp"];
    if (typeof timestamp !== "number" || !Number.isSafeInteger(timestamp) || timestamp <= 0)
      throw new ChainSourceError("MALFORMED", "transaction without a block time");
    const nowBlock = parseJsonBody(requireOk(await this.post("/wallet/getnowblock", {})));
    const header = isRecord(nowBlock) ? nowBlock["block_header"] : undefined;
    const raw = isRecord(header) ? header["raw_data"] : undefined;
    const tip = isRecord(raw) ? raw["number"] : undefined;
    if (typeof tip !== "number" || !Number.isInteger(tip) || tip < blockNumber)
      throw new ChainSourceError("MALFORMED", "implausible chain tip");
    const receipt = info["receipt"];
    const succeeded =
      info["result"] !== "FAILED" && isRecord(receipt) && receipt["result"] === "SUCCESS";
    const transfers: ObservedTransfer[] = [];
    for (const log of Array.isArray(info["log"]) ? (info["log"] as unknown[]) : []) {
      if (!isRecord(log)) continue;
      const { address, topics, data } = log;
      if (
        typeof address !== "string" ||
        !HEX_40.test(address) ||
        !Array.isArray(topics) ||
        topics.length !== 3 ||
        topics[0] !== TRANSFER_EVENT_TOPIC ||
        typeof topics[1] !== "string" ||
        typeof topics[2] !== "string" ||
        !HEX_64.test(topics[1]) ||
        !HEX_64.test(topics[2]) ||
        typeof data !== "string" ||
        !HEX_64.test(data)
      )
        continue;
      transfers.push({
        tokenContract: address.toLowerCase(),
        sender: topics[1].slice(24).toLowerCase(),
        recipient: topics[2].slice(24).toLowerCase(),
        amountUnits: BigInt(`0x${data}`),
      });
    }
    return {
      found: true,
      succeeded,
      confirmations: tip - blockNumber + 1,
      blockHeight: blockNumber,
      blockTime: new Date(timestamp),
      transfers,
      inputAddresses: [],
    };
  }
}
