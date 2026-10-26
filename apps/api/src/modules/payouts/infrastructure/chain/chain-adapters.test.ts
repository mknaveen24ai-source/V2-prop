import { describe, expect, it, vi } from "vitest";
import { tronAddressToHex } from "./addresses.js";
import { BitcoinChainAdapter } from "./bitcoin-chain-adapter.js";
import {
  BSC_USDT,
  BTC_ADDRESS,
  ETHEREUM_USDT,
  OTHER_BTC_ADDRESS,
  TRON_USDT_HEX,
  evmAddress,
  tronAddress,
} from "./chain-test-fixtures.js";
import { ChainSourceError, type ChainHttpOptions } from "./chain-types.js";
import { EvmChainAdapter } from "./evm-chain-adapter.js";
import { createChainAdapters } from "./index.js";
import { TRANSFER_EVENT_TOPIC, TronChainAdapter } from "./tron-chain-adapter.js";

/** P-02 (D-45): the adapters against mocked public chain APIs; no test contacts a network. */

const BLOCK_SECONDS = 1_789_000_000;
const EVM_BLOCK_HEX = `0x${BLOCK_SECONDS.toString(16)}`;
const TRON_BLOCK_MILLISECONDS = 1_789_000_123_000;
const BTC_TX = "a".repeat(64);
const TRON_TX = "b".repeat(64);
const EVM_TX = `0x${"c".repeat(64)}`;

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;

function mockFetch(handler: Handler) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImplementation = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init: init ?? {} });
    return handler(url, init ?? {});
  }) as unknown as typeof fetch;
  return { fetchImplementation, calls };
}

const bodyText = (init: RequestInit | undefined): string =>
  typeof init?.body === "string" ? init.body : "";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function http(fetchImplementation: typeof fetch, timeoutMilliseconds = 1_000): ChainHttpOptions {
  return { fetchImplementation, timeoutMilliseconds };
}

const NO_KEY = { baseUrl: "https://chain.test/api", apiKey: null } as const;

async function expectSourceError(promise: Promise<unknown>, kind: ChainSourceError["kind"]) {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ChainSourceError);
  expect((error as ChainSourceError).kind).toBe(kind);
  expect((error as ChainSourceError).code).toBe("CHAIN_SOURCE_UNAVAILABLE");
}

function btcTransaction(overrides: Record<string, unknown> = {}) {
  return {
    txid: BTC_TX,
    status: { confirmed: true, block_height: 800_000, block_time: BLOCK_SECONDS },
    vout: [
      { scriptpubkey_address: BTC_ADDRESS, value: 150_000 },
      { scriptpubkey_address: OTHER_BTC_ADDRESS, value: 42 },
      { scriptpubkey_type: "op_return", value: 0 },
    ],
    vin: [{ prevout: { scriptpubkey_address: OTHER_BTC_ADDRESS, value: 200_000 } }],
    ...overrides,
  };
}

describe("P-02 BitcoinChainAdapter (mempool.space shape)", () => {
  function adapter(handler: Handler, apiKey: string | null = null) {
    const mock = mockFetch(handler);
    return {
      adapter: new BitcoinChainAdapter(
        { baseUrl: NO_KEY.baseUrl, apiKey },
        http(mock.fetchImplementation),
      ),
      calls: mock.calls,
    };
  }

  it("reports a confirmed transaction with confirmations from the chain tip and exact satoshi outputs", async () => {
    const { adapter: btc, calls } = adapter((url) =>
      url.endsWith("/blocks/tip/height") ? new Response("800004") : json(btcTransaction()),
    );
    const lookup = await btc.lookup(BTC_TX);
    expect(lookup).toEqual({
      found: true,
      succeeded: true,
      confirmations: 5,
      blockHeight: 800_000,
      blockTime: new Date(BLOCK_SECONDS * 1000),
      transfers: [
        { tokenContract: null, sender: null, recipient: BTC_ADDRESS, amountUnits: 150_000n },
        { tokenContract: null, sender: null, recipient: OTHER_BTC_ADDRESS, amountUnits: 42n },
      ],
      inputAddresses: [OTHER_BTC_ADDRESS],
    });
    expect(calls.map((call) => call.url)).toEqual([
      `https://chain.test/api/tx/${BTC_TX}`,
      "https://chain.test/api/blocks/tip/height",
    ]);
    expect(btc.source).toBe("chain.test");
  });

  it("treats a 404 as not found and an unconfirmed transaction as zero confirmations", async () => {
    const missing = adapter(() => new Response("Transaction not found", { status: 404 }));
    expect(await missing.adapter.lookup(BTC_TX)).toEqual({ found: false });

    const mempool = adapter((url) => {
      if (url.endsWith("/blocks/tip/height")) throw new Error("tip must not be read");
      return json(btcTransaction({ status: { confirmed: false } }));
    });
    const lookup = await mempool.adapter.lookup(BTC_TX);
    expect(lookup).toMatchObject({
      found: true,
      confirmations: 0,
      blockHeight: null,
      blockTime: null,
    });
    expect(mempool.calls).toHaveLength(1);
  });

  it("sends the optional key as a bearer header and never puts it in the URL", async () => {
    const { adapter: btc, calls } = adapter(
      () => new Response("", { status: 404 }),
      "secret-key-value",
    );
    await btc.lookup(BTC_TX);
    expect(new Headers(calls[0]?.init.headers).get("authorization")).toBe(
      "Bearer secret-key-value",
    );
    expect(calls[0]?.url).not.toContain("secret-key-value");
    expect(btc.source).not.toContain("secret-key-value");
  });

  it("refuses malformed answers instead of guessing", async () => {
    const wrongTxid = adapter(() => json(btcTransaction({ txid: "d".repeat(64) })));
    await expectSourceError(wrongTxid.adapter.lookup(BTC_TX), "MALFORMED");

    const noOutputs = adapter(() => json({ txid: BTC_TX }));
    await expectSourceError(noOutputs.adapter.lookup(BTC_TX), "MALFORMED");

    const floatValue = adapter(() =>
      json(btcTransaction({ vout: [{ scriptpubkey_address: BTC_ADDRESS, value: 0.5 }] })),
    );
    await expectSourceError(floatValue.adapter.lookup(BTC_TX), "MALFORMED");

    const noHeight = adapter(() => json(btcTransaction({ status: { confirmed: true } })));
    await expectSourceError(noHeight.adapter.lookup(BTC_TX), "MALFORMED");

    // A confirmed transaction must carry its block time (review M-2).
    const noBlockTime = adapter(() =>
      json(btcTransaction({ status: { confirmed: true, block_height: 800_000 } })),
    );
    await expectSourceError(noBlockTime.adapter.lookup(BTC_TX), "MALFORMED");

    const tipBelowBlock = adapter((url) =>
      url.endsWith("/blocks/tip/height") ? new Response("799999") : json(btcTransaction()),
    );
    await expectSourceError(tipBelowBlock.adapter.lookup(BTC_TX), "MALFORMED");

    const notJson = adapter(() => new Response("<html>gateway</html>", { status: 200 }));
    await expectSourceError(notJson.adapter.lookup(BTC_TX), "MALFORMED");
  });

  it("maps HTTP errors, timeouts, network failures and oversized bodies to source errors", async () => {
    const serverError = adapter(() => new Response("boom", { status: 500 }));
    await expectSourceError(serverError.adapter.lookup(BTC_TX), "HTTP_STATUS");

    const rateLimited = adapter(() => new Response("slow down", { status: 429 }));
    await expectSourceError(rateLimited.adapter.lookup(BTC_TX), "HTTP_STATUS");

    const offline = adapter(() => {
      throw new TypeError("fetch failed");
    });
    await expectSourceError(offline.adapter.lookup(BTC_TX), "NETWORK");

    const oversized = adapter(
      () =>
        new Response("{}", { status: 200, headers: { "content-length": String(5 * 1024 * 1024) } }),
    );
    await expectSourceError(oversized.adapter.lookup(BTC_TX), "MALFORMED");

    const hanging = mockFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => {
            const aborted = new Error("aborted");
            aborted.name = "AbortError";
            reject(aborted);
          });
        }),
    );
    const slow = new BitcoinChainAdapter(NO_KEY, http(hanging.fetchImplementation, 10));
    await expectSourceError(slow.lookup(BTC_TX), "TIMEOUT");
  });

  it("does not follow redirects", async () => {
    const { adapter: btc, calls } = adapter(() => new Response("", { status: 404 }));
    await btc.lookup(BTC_TX);
    expect(calls[0]?.init.redirect).toBe("error");
  });
});

const tronRecipient = tronAddress("trader");
const topicFor = (hexAddress: string) => hexAddress.padStart(64, "0");

function tronTransferLog(overrides: Record<string, unknown> = {}) {
  return {
    address: TRON_USDT_HEX,
    topics: [
      TRANSFER_EVENT_TOPIC,
      topicFor(tronAddressToHex(tronAddress("firm")) ?? ""),
      topicFor(tronAddressToHex(tronRecipient) ?? ""),
    ],
    data: 60_000_000n.toString(16).padStart(64, "0"),
    ...overrides,
  };
}

function tronInfo(overrides: Record<string, unknown> = {}) {
  return {
    id: TRON_TX,
    blockNumber: 70_000_000,
    blockTimeStamp: TRON_BLOCK_MILLISECONDS,
    receipt: { result: "SUCCESS" },
    log: [tronTransferLog()],
    ...overrides,
  };
}

describe("P-02 TronChainAdapter (TronGrid shape)", () => {
  function adapter(
    info: unknown,
    tip: unknown = { block_header: { raw_data: { number: 70_000_019 } } },
  ) {
    const mock = mockFetch((url) => (url.endsWith("/wallet/getnowblock") ? json(tip) : json(info)));
    return {
      adapter: new TronChainAdapter(
        { baseUrl: "https://tron.test", apiKey: "tron-key-value" },
        http(mock.fetchImplementation),
      ),
      calls: mock.calls,
    };
  }

  it("parses TRC20 Transfer logs into exact base units and confirmations", async () => {
    const { adapter: tron, calls } = adapter(tronInfo());
    const lookup = await tron.lookup(TRON_TX);
    expect(lookup).toEqual({
      found: true,
      succeeded: true,
      confirmations: 20,
      blockHeight: 70_000_000,
      blockTime: new Date(TRON_BLOCK_MILLISECONDS),
      transfers: [
        {
          tokenContract: TRON_USDT_HEX,
          sender: tronAddressToHex(tronAddress("firm")),
          recipient: tronAddressToHex(tronRecipient),
          amountUnits: 60_000_000n,
        },
      ],
      inputAddresses: [],
    });
    expect(calls[0]?.url).toBe("https://tron.test/wallet/gettransactioninfobyid");
    expect(JSON.parse(bodyText(calls[0]?.init))).toEqual({ value: TRON_TX });
    expect(new Headers(calls[0]?.init.headers).get("TRON-PRO-API-KEY")).toBe("tron-key-value");
    expect(tron.source).toBe("tron.test");
  });

  it("treats an empty object as not found", async () => {
    expect(await adapter({}).adapter.lookup(TRON_TX)).toEqual({ found: false });
  });

  it("marks a failed receipt as not succeeded and ignores logs that are not 3-topic Transfers", async () => {
    const failed = await adapter(
      tronInfo({ result: "FAILED", receipt: { result: "OUT_OF_ENERGY" } }),
    ).adapter.lookup(TRON_TX);
    expect(failed).toMatchObject({ found: true, succeeded: false });

    const noise = await adapter(
      tronInfo({
        log: [
          tronTransferLog({
            topics: [TRANSFER_EVENT_TOPIC, topicFor("1"), topicFor("2"), topicFor("3")],
          }),
          tronTransferLog({ data: "zz" }),
          tronTransferLog({ topics: ["0".repeat(64), topicFor("1"), topicFor("2")] }),
          "not a log",
        ],
      }),
    ).adapter.lookup(TRON_TX);
    expect(noise).toMatchObject({ found: true, transfers: [] });
  });

  it("refuses a different transaction id, a missing block and an implausible tip", async () => {
    await expectSourceError(
      adapter(tronInfo({ id: "e".repeat(64) })).adapter.lookup(TRON_TX),
      "MALFORMED",
    );
    await expectSourceError(
      adapter(tronInfo({ blockNumber: undefined })).adapter.lookup(TRON_TX),
      "MALFORMED",
    );
    await expectSourceError(
      adapter(tronInfo({ blockTimeStamp: undefined })).adapter.lookup(TRON_TX),
      "MALFORMED",
    );
    await expectSourceError(
      adapter(tronInfo(), { block_header: { raw_data: { number: 1 } } }).adapter.lookup(TRON_TX),
      "MALFORMED",
    );
    await expectSourceError(adapter(tronInfo(), {}).adapter.lookup(TRON_TX), "MALFORMED");
    await expectSourceError(adapter("not an object").adapter.lookup(TRON_TX), "MALFORMED");
  });

  it("maps HTTP status and non-JSON bodies to source errors", async () => {
    const down = mockFetch(() => new Response("bad gateway", { status: 502 }));
    await expectSourceError(
      new TronChainAdapter(NO_KEY, http(down.fetchImplementation)).lookup(TRON_TX),
      "HTTP_STATUS",
    );
    const html = mockFetch(() => new Response("<html></html>", { status: 200 }));
    await expectSourceError(
      new TronChainAdapter(NO_KEY, http(html.fetchImplementation)).lookup(TRON_TX),
      "MALFORMED",
    );
  });
});

const evmRecipient = evmAddress("trader");
const evmTopic = (address: string) =>
  `0x${address.replace(/^0x/i, "").toLowerCase().padStart(64, "0")}`;

function evmTransferLog(contract: string, overrides: Record<string, unknown> = {}) {
  return {
    address: contract,
    topics: [`0x${TRANSFER_EVENT_TOPIC}`, evmTopic(evmAddress("firm")), evmTopic(evmRecipient)],
    data: `0x${60_500_000n.toString(16)}`,
    ...overrides,
  };
}

function evmReceipt(contract: string, overrides: Record<string, unknown> = {}) {
  return {
    transactionHash: EVM_TX,
    blockNumber: "0x100",
    status: "0x1",
    logs: [evmTransferLog(contract)],
    ...overrides,
  };
}

describe("P-02 EvmChainAdapter (JSON-RPC shape)", () => {
  function adapter(
    chain: "ETHEREUM" | "BSC",
    receipt: unknown,
    options: { tip?: unknown; rpcError?: string; block?: unknown } = {},
  ) {
    const mock = mockFetch((_url, init) => {
      const request = JSON.parse(bodyText(init)) as { id: number; method: string };
      if (options.rpcError === request.method)
        return json({
          jsonrpc: "2.0",
          id: request.id,
          error: { code: -32000, message: "limit exceeded" },
        });
      const result =
        request.method === "eth_blockNumber"
          ? (options.tip ?? "0x113")
          : request.method === "eth_getBlockByNumber"
            ? "block" in options
              ? options.block
              : { number: "0x100", timestamp: EVM_BLOCK_HEX }
            : receipt;
      return json({ jsonrpc: "2.0", id: request.id, result });
    });
    return {
      adapter: new EvmChainAdapter(
        chain,
        { baseUrl: "https://evm.test", apiKey: null },
        http(mock.fetchImplementation),
      ),
      calls: mock.calls,
    };
  }

  it("reads the receipt, tip and block time and parses ERC20 Transfer logs", async () => {
    const { adapter: evm, calls } = adapter("ETHEREUM", evmReceipt(ETHEREUM_USDT));
    const lookup = await evm.lookup(EVM_TX);
    expect(lookup).toEqual({
      found: true,
      succeeded: true,
      confirmations: 20,
      blockHeight: 256,
      blockTime: new Date(BLOCK_SECONDS * 1000),
      transfers: [
        {
          tokenContract: ETHEREUM_USDT.toLowerCase(),
          sender: evmAddress("firm"),
          recipient: evmRecipient,
          amountUnits: 60_500_000n,
        },
      ],
      inputAddresses: [],
    });
    expect(
      calls.map((call) => (JSON.parse(bodyText(call.init)) as { method: string }).method).sort(),
    ).toEqual(["eth_blockNumber", "eth_getBlockByNumber", "eth_getTransactionReceipt"]);
  });

  it("treats a null receipt as not found and a status 0x0 receipt as reverted", async () => {
    expect(await adapter("BSC", null).adapter.lookup(EVM_TX)).toEqual({ found: false });
    const reverted = await adapter("BSC", evmReceipt(BSC_USDT, { status: "0x0" })).adapter.lookup(
      EVM_TX,
    );
    expect(reverted).toMatchObject({ found: true, succeeded: false });
  });

  it("accepts only three-topic Transfer logs (an ERC721 Transfer has four)", async () => {
    const lookup = await adapter(
      "ETHEREUM",
      evmReceipt(ETHEREUM_USDT, {
        logs: [
          evmTransferLog(ETHEREUM_USDT, {
            topics: [`0x${TRANSFER_EVENT_TOPIC}`, evmTopic("1"), evmTopic("2"), evmTopic("3")],
          }),
          evmTransferLog(ETHEREUM_USDT, {
            topics: [`0x${"0".repeat(64)}`, evmTopic("1"), evmTopic("2")],
          }),
          evmTransferLog(ETHEREUM_USDT, { data: "not hex" }),
          evmTransferLog("0x1234"),
        ],
      }),
    ).adapter.lookup(EVM_TX);
    expect(lookup).toMatchObject({ found: true, transfers: [] });
  });

  it("maps RPC errors, a wrong receipt and an implausible tip to source errors", async () => {
    await expectSourceError(
      adapter("ETHEREUM", evmReceipt(ETHEREUM_USDT), {
        rpcError: "eth_getTransactionReceipt",
      }).adapter.lookup(EVM_TX),
      "RPC_ERROR",
    );
    await expectSourceError(
      adapter(
        "ETHEREUM",
        evmReceipt(ETHEREUM_USDT, { transactionHash: `0x${"d".repeat(64)}` }),
      ).adapter.lookup(EVM_TX),
      "MALFORMED",
    );
    await expectSourceError(
      adapter("ETHEREUM", evmReceipt(ETHEREUM_USDT), { tip: "0x1" }).adapter.lookup(EVM_TX),
      "MALFORMED",
    );
    await expectSourceError(
      adapter("ETHEREUM", evmReceipt(ETHEREUM_USDT), { tip: "latest" }).adapter.lookup(EVM_TX),
      "MALFORMED",
    );
    // The block must carry a timestamp (review M-2).
    for (const block of [null, {}, { timestamp: "soon" }, { timestamp: "0x0" }]) {
      await expectSourceError(
        adapter("ETHEREUM", evmReceipt(ETHEREUM_USDT), { block }).adapter.lookup(EVM_TX),
        "MALFORMED",
      );
    }
    const noResult = mockFetch(() => json({ jsonrpc: "2.0", id: 1 }));
    await expectSourceError(
      new EvmChainAdapter("BSC", NO_KEY, http(noResult.fetchImplementation)).lookup(EVM_TX),
      "MALFORMED",
    );
  });

  it("maps HTTP failures to source errors", async () => {
    const down = mockFetch(() => new Response("unavailable", { status: 503 }));
    await expectSourceError(
      new EvmChainAdapter("ETHEREUM", NO_KEY, http(down.fetchImplementation)).lookup(EVM_TX),
      "HTTP_STATUS",
    );
  });
});

describe("P-02 createChainAdapters", () => {
  it("builds one adapter per chain from configuration and the supplied fetch", async () => {
    const mock = mockFetch(() => new Response("", { status: 404 }));
    const endpoint = (host: string) => ({ baseUrl: `https://${host}`, apiKey: null });
    const adapters = createChainAdapters(
      {
        chains: {
          BTC: endpoint("btc.test"),
          TRON: endpoint("tron.test"),
          ETHEREUM: endpoint("eth.test"),
          BSC: endpoint("bsc.test"),
        },
        requestTimeoutMilliseconds: 500,
      } as Parameters<typeof createChainAdapters>[0],
      mock.fetchImplementation,
    );
    expect(Object.keys(adapters).sort()).toEqual(["BSC", "BTC", "ETHEREUM", "TRON"]);
    expect(adapters.BTC.source).toBe("btc.test");
    expect(adapters.BSC.chain).toBe("BSC");
    expect(await adapters.BTC.lookup(BTC_TX)).toEqual({ found: false });
  });
});
