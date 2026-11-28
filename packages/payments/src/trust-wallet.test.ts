import test from "node:test";
import assert from "node:assert/strict";
import {
  cryptoPaymentReference,
  isValidTransactionHash,
  parseEvmStablecoinTransfer,
  parseStablecoinAmount,
  parseTronStablecoinTransfer,
  verifyTronStablecoinPayment,
  supportedTrustWalletMethods,
  trustWalletConfigFromEnv,
  type TrustWalletToken,
} from "./trust-wallet.ts";

test("registers only the five approved Trust Wallet network/token combinations", () => {
  const methods = supportedTrustWalletMethods();
  assert.equal(methods.length, 5);
  assert.deepEqual(methods.map((m) => `${m.network}:${m.asset}`), [
    "tron:USDT", "ethereum:USDT", "ethereum:USDC", "bsc:USDT", "bsc:USDC",
  ]);
  assert.equal(methods.find((m) => m.network === "bsc" && m.asset === "USDT")?.decimals, 18);
  assert.equal(methods.find((m) => m.network === "bsc" && m.asset === "USDC")?.decimals, 18);
  assert.equal(methods.find((m) => m.network === "tron")?.decimals, 6);
});

test("loads only networks with a valid public wallet address and HTTPS RPC", () => {
  const config = trustWalletConfigFromEnv({
    TRUST_WALLET_ETHEREUM_ADDRESS: "0x87420ca0E29126912023576Fd07e4092f17ACc5F",
    TRUST_WALLET_BSC_ADDRESS: "0x87420ca0E29126912023576Fd07e4092f17ACc5F",
    ETHEREUM_RPC_URL: "https://ethereum-rpc.example",
    BSC_RPC_URL: "http://insecure.example",
  });
  assert.equal(config.length, 2);
  assert.ok(config.every((item) => item.network === "ethereum"));
});

test("parses six and eighteen decimal stablecoin values without floating point", () => {
  assert.equal(parseStablecoinAmount("19.00", 6), 19000000n);
  assert.equal(parseStablecoinAmount("19.00", 18), 19000000000000000000n);
  assert.throws(() => parseStablecoinAmount("1.0000001", 6), /invalid_crypto_amount/);
});

test("accepts only a matching EVM token contract, recipient and exact amount", () => {
  const token: TrustWalletToken = {
    network: "ethereum", asset: "USDT", standard: "ERC20",
    contract: "0xdac17f958d2ee523a2206206994597c13d831ec7",
    decimals: 6, walletAddress: "0x87420ca0E29126912023576Fd07e4092f17ACc5F",
    rpcUrl: "https://rpc.example", confirmations: 12,
  };
  const receipt = { status: "0x1", logs: [{
    address: token.contract,
    topics: [
      "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
      "0x0000000000000000000000000000000000000000000000000000000000000001",
      "0x00000000000000000000000087420ca0e29126912023576fd07e4092f17acc5f",
    ],
    data: "0x000000000000000000000000000000000000000000000000000000000121eac0",
  }] };
  assert.equal(parseEvmStablecoinTransfer(receipt, token, "19.00").ok, true);
  assert.equal(parseEvmStablecoinTransfer(receipt, token, "20.00").ok, false);
  assert.equal(parseEvmStablecoinTransfer({ ...receipt, status: "0x0" }, token, "19.00").ok, false);
});

test("validates transaction hash format and deterministic invoice reference", () => {
  assert.equal(isValidTransactionHash("ethereum", "0x" + "a".repeat(64)), true);
  assert.equal(isValidTransactionHash("tron", "a".repeat(64)), true);
  assert.equal(isValidTransactionHash("bsc", "a".repeat(64)), false);
  assert.equal(cryptoPaymentReference("invoice-1", "bsc", "USDT"), cryptoPaymentReference("invoice-1", "bsc", "USDT"));
});

test("verifies EVM chain ID, token transfer and confirmation depth through JSON-RPC", async () => {
  const token: TrustWalletToken = {
    network: "ethereum", asset: "USDT", standard: "ERC20",
    contract: "0xdac17f958d2ee523a2206206994597c13d831ec7",
    decimals: 6, walletAddress: "0x87420ca0E29126912023576Fd07e4092f17ACc5F",
    rpcUrl: "https://rpc.example", confirmations: 3,
  };
  const receipt = { status: "0x1", transactionHash: "0x" + "a".repeat(64), blockNumber: "0xa", logs: [{
    address: token.contract,
    topics: [
      "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
      "0x0000000000000000000000000000000000000000000000000000000000000001",
      "0x00000000000000000000000087420ca0e29126912023576fd07e4092f17acc5f",
    ],
    data: "0x000000000000000000000000000000000000000000000000000000000121eac0",
  }] };
  const rpcFetch = (head: string) => (async (_url: any, init: any) => {
    const request = JSON.parse(init.body);
    const result = request.method === "eth_chainId" ? "0x1"
      : request.method === "eth_getTransactionReceipt" ? receipt
      : request.method === "eth_blockNumber" ? head : null;
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: request.id, result }), { status: 200 });
  }) as any;
  const txHash = "0x" + "a".repeat(64);
  const pending = await (await import("./trust-wallet.ts")).verifyEvmStablecoinPayment({
    rpcUrl: token.rpcUrl, network: "ethereum", txHash, token, expectedAmount: "19.00",
    fetchImpl: rpcFetch("0xb"),
  });
  assert.equal(pending.ok, false);
  assert.equal(pending.reason, "insufficient_confirmations");
  const confirmed = await (await import("./trust-wallet.ts")).verifyEvmStablecoinPayment({
    rpcUrl: token.rpcUrl, network: "ethereum", txHash, token, expectedAmount: "19.00",
    fetchImpl: rpcFetch("0xc"),
  });
  assert.equal(confirmed.ok, true);
  const wrongChain = await (await import("./trust-wallet.ts")).verifyEvmStablecoinPayment({
    rpcUrl: token.rpcUrl, network: "bsc", txHash, token, expectedAmount: "19.00",
    fetchImpl: rpcFetch("0xc"),
  });
  assert.equal(wrongChain.ok, false);
});

test("verifies TRON TRC20 contract, recipient, exact amount and receipt result", () => {
  const token: TrustWalletToken = {
    network: "tron", asset: "USDT", standard: "TRC20",
    contract: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
    decimals: 6, walletAddress: "TWkDzYifD4qUWvxStVm3gfNCGYEA11MNXx",
    rpcUrl: "https://tron-rpc.example", confirmations: 20,
  };
  const info = { receipt: { result: "SUCCESS" }, log: [{
    address: "a614f803b6fd780986a42c78ec9c7f77e6ded13c",
    topics: [
      "ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
      "0000000000000000000000000000000000000000000000000000000000000001",
      "000000000000000000000000e3e60fb4f5a61584ca4276b776e90112ca1b3c11",
    ],
    data: "000000000000000000000000000000000000000000000000000000000121eac0",
  }] };
  assert.equal(parseTronStablecoinTransfer(info, token, "19.00").ok, true);
  assert.equal(parseTronStablecoinTransfer({ ...info, log: [{ ...info.log[0], address: "41" + info.log[0].address }] }, token, "19.00").ok, true);
  assert.equal(parseTronStablecoinTransfer(info, token, "20.00").ok, false);
  assert.equal(parseTronStablecoinTransfer({ ...info, receipt: { result: "FAILED" } }, token, "19.00").ok, false);
});

test("checks TRON transaction identity and confirmation depth against full-node RPC", async () => {
  const token: TrustWalletToken = {
    network: "tron", asset: "USDT", standard: "TRC20",
    contract: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
    decimals: 6, walletAddress: "TWkDzYifD4qUWvxStVm3gfNCGYEA11MNXx",
    rpcUrl: "https://tron-rpc.example", confirmations: 3,
  };
  const txHash = "a".repeat(64);
  const info = { id: txHash, blockNumber: 100, receipt: { result: "SUCCESS" }, log: [{
    address: "a614f803b6fd780986a42c78ec9c7f77e6ded13c",
    topics: [
      "ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
      "0000000000000000000000000000000000000000000000000000000000000001",
      "000000000000000000000000e3e60fb4f5a61584ca4276b776e90112ca1b3c11",
    ],
    data: "000000000000000000000000000000000000000000000000000000000121eac0",
  }] };
  const mockFetch = (head: number) => (async (url: any) => new Response(JSON.stringify(
    String(url).endsWith("/wallet/gettransactioninfobyid") ? info
      : { block_header: { raw_data: { number: head } } },
  ), { status: 200 })) as any;
  const pending = await verifyTronStablecoinPayment({
    rpcUrl: token.rpcUrl, txHash, token, expectedAmount: "19.00", fetchImpl: mockFetch(101),
  });
  assert.equal(pending.ok, false);
  assert.equal(pending.reason, "insufficient_confirmations");
  const confirmed = await verifyTronStablecoinPayment({
    rpcUrl: token.rpcUrl, txHash, token, expectedAmount: "19.00", fetchImpl: mockFetch(102),
  });
  assert.equal(confirmed.ok, true);
});

