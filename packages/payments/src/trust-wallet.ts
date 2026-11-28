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
