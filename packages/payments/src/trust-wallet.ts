import { createHash } from "node:crypto";

export type CryptoNetwork = "tron" | "ethereum" | "bsc";
export type CryptoAsset = "USDT" | "USDC";
export type CryptoStandard = "TRC20" | "ERC20" | "BEP20";

export interface TrustWalletToken {
  network: CryptoNetwork;
  asset: CryptoAsset;
  standard: CryptoStandard;
  contract: string;
  decimals: 6 | 18;
  walletAddress: string;
  rpcUrl: string;
  confirmations: number;
}

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const TOKEN_CONTRACTS: Record<string, string> = {
  "ethereum:USDT": "0xdac17f958d2ee523a2206206994597c13d831ec7",
  "ethereum:USDC": "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
  "bsc:USDT": "0x55d398326f99059ff775485246999027b3197955",
  "bsc:USDC": "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d",
  "tron:USDT": "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
};
const ENV_KEYS: Record<CryptoNetwork, { wallet: string; rpc: string }> = {
  tron: { wallet: "TRUST_WALLET_TRON_ADDRESS", rpc: "TRON_RPC_URL" },
  ethereum: { wallet: "TRUST_WALLET_ETHEREUM_ADDRESS", rpc: "ETHEREUM_RPC_URL" },
  bsc: { wallet: "TRUST_WALLET_BSC_ADDRESS", rpc: "BSC_RPC_URL" },
};

export function supportedTrustWalletMethods(): Array<{ network: CryptoNetwork; asset: CryptoAsset; standard: CryptoStandard; contract: string; decimals: 6 | 18 }> {
  return [
    { network: "tron", asset: "USDT", standard: "TRC20", contract: TOKEN_CONTRACTS["tron:USDT"], decimals: 6 },
    { network: "ethereum", asset: "USDT", standard: "ERC20", contract: TOKEN_CONTRACTS["ethereum:USDT"], decimals: 6 },
    { network: "ethereum", asset: "USDC", standard: "ERC20", contract: TOKEN_CONTRACTS["ethereum:USDC"], decimals: 6 },
    { network: "bsc", asset: "USDT", standard: "BEP20", contract: TOKEN_CONTRACTS["bsc:USDT"], decimals: 18 },
    { network: "bsc", asset: "USDC", standard: "BEP20", contract: TOKEN_CONTRACTS["bsc:USDC"], decimals: 18 },
  ];
}

export function trustWalletConfigFromEnv(env: Record<string, string | undefined>): TrustWalletToken[] {
  const result: TrustWalletToken[] = [];
  for (const method of supportedTrustWalletMethods()) {
    const keys = ENV_KEYS[method.network];
    const walletAddress = env[keys.wallet]?.trim() ?? "";
    const rpcUrl = env[keys.rpc]?.trim() ?? "";
    if (!walletAddress || !rpcUrl || !/^https:\/\//i.test(rpcUrl)) continue;
    if (method.network !== "tron" && !/^0x[0-9a-fA-F]{40}$/.test(walletAddress)) continue;
    if (method.network === "tron" && !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(walletAddress)) continue;
    const confirmations = method.network === "ethereum"
      ? Number(env.ETHEREUM_MIN_CONFIRMATIONS || 12)
      : method.network === "bsc"
        ? Number(env.BSC_MIN_CONFIRMATIONS || 15)
        : Number(env.TRON_MIN_CONFIRMATIONS || 20);
    if (!Number.isSafeInteger(confirmations) || confirmations < 1) continue;
    result.push({ ...method, walletAddress, rpcUrl, confirmations });
  }
  return result;
}

export function parseStablecoinAmount(amount: string, decimals = 6): bigint {
  const value = amount.trim();
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 18) throw new Error("invalid_token_decimals");
  const pattern = new RegExp("^(?:0|[1-9]\\d*)(?:\\.\\d{1," + decimals + "})?$");
  if (!pattern.test(value)) throw new Error("invalid_crypto_amount");
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * (10n ** BigInt(decimals)) + BigInt((fraction + "0".repeat(decimals)).slice(0, decimals) || "0");
}

export function parseEvmStablecoinTransfer(
  receipt: any,
  token: TrustWalletToken,
  expectedAmount: string,
): { ok: true; amountRaw: string; recipient: string } | { ok: false; reason: string } {
  if (token.network === "tron") return { ok: false, reason: "wrong_network_verifier" };
  if (!receipt || String(receipt.status).toLowerCase() !== "0x1") return { ok: false, reason: "transaction_failed_or_missing" };
  const expectedRecipient = token.walletAddress.trim().toLowerCase();
  const expectedRaw = parseStablecoinAmount(expectedAmount, token.decimals).toString();
  const matching = (Array.isArray(receipt.logs) ? receipt.logs : []).find((log: any) => {
    const topics = Array.isArray(log.topics) ? log.topics : [];
    if (String(log.address ?? "").toLowerCase() !== token.contract.toLowerCase()) return false;
    if (String(topics[0] ?? "").toLowerCase() !== TRANSFER_TOPIC || !topics[2]) return false;
    const recipient = "0x" + String(topics[2]).slice(-40).toLowerCase();
    let amount: bigint;
    try { amount = BigInt(String(log.data ?? "0x0")); } catch { return false; }
    return recipient === expectedRecipient && amount === BigInt(expectedRaw);
  });
  if (!matching) return { ok: false, reason: "matching_token_transfer_not_found" };
  return { ok: true, amountRaw: expectedRaw, recipient: token.walletAddress };
}

export function isValidTransactionHash(network: CryptoNetwork, txHash: string): boolean {
  return network === "tron" ? /^[a-fA-F0-9]{64}$/.test(txHash) : /^0x[a-fA-F0-9]{64}$/.test(txHash);
}

export function cryptoPaymentReference(invoiceId: string, network: CryptoNetwork, asset: CryptoAsset): string {
  return createHash("sha256").update([invoiceId, network, asset].join(":")).digest("hex");
}

export interface EvmVerificationResult {
  ok: boolean;
  reason?: string;
  transactionHash: string;
  confirmations?: number;
  blockNumber?: number;
  amountRaw?: string;
}

export async function verifyEvmStablecoinPayment(input: {
  rpcUrl: string;
  network: "ethereum" | "bsc";
  txHash: string;
  token: TrustWalletToken;
  expectedAmount: string;
  minConfirmations?: number;
  fetchImpl?: typeof fetch;
}): Promise<EvmVerificationResult> {
  if (input.token.network !== input.network || !isValidTransactionHash(input.network, input.txHash)) {
    return { ok: false, reason: "network_or_transaction_hash_mismatch", transactionHash: input.txHash };
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  let requestId = 0;
  const rpc = async (method: string, params: unknown[]) => {
    const response = await fetchImpl(input.rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++requestId, method, params }),
    });
    if (!response.ok) throw new Error("rpc_http_error");
    const payload = await response.json() as { result?: unknown; error?: { message?: string } };
    if (payload.error || payload.result === undefined) throw new Error("rpc_response_error");
    return payload.result;
  };
  try {
    const chainId = String(await rpc("eth_chainId", [] )).toLowerCase();
    const expectedChainId = input.network === "ethereum" ? "0x1" : "0x38";
    if (chainId !== expectedChainId) return { ok: false, reason: "rpc_chain_id_mismatch", transactionHash: input.txHash };
    const receipt = await rpc("eth_getTransactionReceipt", [input.txHash]) as any;
    if (!receipt) return { ok: false, reason: "transaction_not_found", transactionHash: input.txHash };
    if (String(receipt.transactionHash ?? "").toLowerCase() !== input.txHash.toLowerCase()) {
      return { ok: false, reason: "rpc_transaction_hash_mismatch", transactionHash: input.txHash };
    }
    const matched = parseEvmStablecoinTransfer(receipt, input.token, input.expectedAmount);
    if (!matched.ok) return { ok: false, reason: matched.reason, transactionHash: input.txHash };
    const [headRaw, receiptBlockRaw] = await Promise.all([
      rpc("eth_blockNumber", []),
      Promise.resolve(receipt.blockNumber),
    ]);
    const head = Number(BigInt(String(headRaw)));
    const block = Number(BigInt(String(receiptBlockRaw)));
    if (!Number.isSafeInteger(head) || !Number.isSafeInteger(block) || block < 0 || head < block) {
      return { ok: false, reason: "invalid_block_height", transactionHash: input.txHash };
    }
    const confirmations = head - block + 1;
    const minConfirmations = input.minConfirmations ?? input.token.confirmations;
    if (!Number.isSafeInteger(minConfirmations) || minConfirmations < 1) {
      return { ok: false, reason: "invalid_confirmation_policy", transactionHash: input.txHash };
    }
    if (confirmations < minConfirmations) {
      return { ok: false, reason: "insufficient_confirmations", transactionHash: input.txHash, confirmations, blockNumber: block, amountRaw: matched.amountRaw };
    }
    return { ok: true, transactionHash: input.txHash, confirmations, blockNumber: block, amountRaw: matched.amountRaw };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "rpc_verification_failed", transactionHash: input.txHash };
  }
}

export interface TronVerificationResult {
  ok: boolean;
  reason?: string;
  transactionHash: string;
  confirmations?: number;
  blockNumber?: number;
  amountRaw?: string;
}

const TRON_BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function tronBase58CheckToHex(address: string): string {
  if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(address)) throw new Error("invalid_tron_address");
  let value = 0n;
  for (const char of address) {
    const digit = TRON_BASE58.indexOf(char);
    if (digit < 0) throw new Error("invalid_tron_address");
    value = value * 58n + BigInt(digit);
  }
  let hex = value.toString(16).padStart(50, "0");
  let bytes = Buffer.from(hex, "hex");
  let leadingZeroes = 0;
  while (leadingZeroes < address.length && address[leadingZeroes] === "1") leadingZeroes++;
  if (leadingZeroes) bytes = Buffer.concat([Buffer.alloc(leadingZeroes), bytes]);
  if (bytes.length !== 25) throw new Error("invalid_tron_address");
  const payload = bytes.subarray(0, 21);
  const checksum = bytes.subarray(21);
  const expected = createHash("sha256").update(createHash("sha256").update(payload).digest()).digest().subarray(0, 4);
  if (!expected.equals(checksum) || payload[0] !== 0x41) throw new Error("invalid_tron_address_checksum");
  return payload.toString("hex");
}

export function parseTronStablecoinTransfer(
  transactionInfo: any,
  token: TrustWalletToken,
  expectedAmount: string,
): { ok: true; amountRaw: string; recipient: string } | { ok: false; reason: string } {
  if (token.network !== "tron" || token.standard !== "TRC20") return { ok: false, reason: "wrong_network_verifier" };
  if (!transactionInfo || String(transactionInfo.receipt?.result ?? "").toUpperCase() !== "SUCCESS") {
    return { ok: false, reason: "transaction_failed_or_missing" };
  }
  let contractHex: string;
  let recipientHex: string;
  let expectedRaw: string;
  try {
    contractHex = tronBase58CheckToHex(token.contract);
    recipientHex = tronBase58CheckToHex(token.walletAddress).slice(2).toLowerCase();
    expectedRaw = parseStablecoinAmount(expectedAmount, token.decimals).toString();
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "invalid_payment_configuration" };
  }
  const logs = Array.isArray(transactionInfo.log) ? transactionInfo.log : [];
  const matching = logs.find((log: any) => {
    const rawLogAddress = String(log.address ?? "").replace(/^0x/i, "").toLowerCase();
    const logAddress = rawLogAddress.length === 42 && rawLogAddress.startsWith("41") ? rawLogAddress.slice(2) : rawLogAddress;
    const topics = Array.isArray(log.topics) ? log.topics.map((v: unknown) => String(v).replace(/^0x/i, "").toLowerCase()) : [];
    if (logAddress !== contractHex.toLowerCase().slice(2)) return false;
    if (topics[0] !== TRANSFER_TOPIC.slice(2) || !topics[2]) return false;
    const recipient = topics[2].slice(-40);
    if (recipient !== recipientHex) return false;
    try { return BigInt("0x" + String(log.data ?? "")) === BigInt(expectedRaw); }
    catch { return false; }
  });
  if (!matching) return { ok: false, reason: "matching_token_transfer_not_found" };
  return { ok: true, amountRaw: expectedRaw, recipient: token.walletAddress };
}

export async function verifyTronStablecoinPayment(input: {
  rpcUrl: string;
  txHash: string;
  token: TrustWalletToken;
  expectedAmount: string;
  minConfirmations?: number;
  fetchImpl?: typeof fetch;
}): Promise<TronVerificationResult> {
  if (input.token.network !== "tron" || !isValidTransactionHash("tron", input.txHash)) {
    return { ok: false, reason: "network_or_transaction_hash_mismatch", transactionHash: input.txHash };
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  const post = async (path: string, body: unknown) => {
    const response = await fetchImpl(input.rpcUrl.replace(/\/$/, "") + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error("tron_rpc_http_error");
    return await response.json() as any;
  };
  try {
    const [info, head] = await Promise.all([
      post("/wallet/gettransactioninfobyid", { value: input.txHash }),
      post("/wallet/getnowblock", {}),
    ]);
    if (String(info.id ?? "").toLowerCase() !== input.txHash.toLowerCase()) {
      return { ok: false, reason: "rpc_transaction_hash_mismatch", transactionHash: input.txHash };
    }
    const matched = parseTronStablecoinTransfer(info, input.token, input.expectedAmount);
    if (!matched.ok) return { ok: false, reason: matched.reason, transactionHash: input.txHash };
    const block = Number(info.blockNumber);
    const headNumber = Number(head.block_header?.raw_data?.number);
    if (!Number.isSafeInteger(block) || !Number.isSafeInteger(headNumber) || block < 0 || headNumber < block) {
      return { ok: false, reason: "invalid_block_height", transactionHash: input.txHash };
    }
    const confirmations = headNumber - block + 1;
    const minConfirmations = input.minConfirmations ?? input.token.confirmations;
    if (!Number.isSafeInteger(minConfirmations) || minConfirmations < 1) {
      return { ok: false, reason: "invalid_confirmation_policy", transactionHash: input.txHash };
    }
    if (confirmations < minConfirmations) {
      return { ok: false, reason: "insufficient_confirmations", transactionHash: input.txHash, confirmations, blockNumber: block, amountRaw: matched.amountRaw };
    }
    return { ok: true, transactionHash: input.txHash, confirmations, blockNumber: block, amountRaw: matched.amountRaw };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "tron_rpc_verification_failed", transactionHash: input.txHash };
  }
}

