# Trust Wallet stablecoin payment integration

## Accepted payment methods

This integration accepts only these five exact token/network combinations:

| Network | Asset | Standard | Token contract | Decimals |
|---|---|---|---|---:|
| TRON | USDT | TRC20 | TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t | 6 |
| Ethereum | USDT | ERC20 | 0xdAC17F958D2ee523a2206206994597C13D831ec7 | 6 |
| Ethereum | USDC | ERC20 | 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 | 6 |
| BNB Smart Chain | Binance-Peg USDT | BEP20 | 0x55d398326f99059fF775485246999027B3197955 | 18 |
| BNB Smart Chain | Binance-Peg USDC | BEP20 | 0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d | 18 |

USDC on TRON is intentionally unsupported. The BNB Chain tokens above are Binance-Peg assets and must not be represented as issuer-native Circle/Tether tokens.

## Required production configuration

Configure the following on the API service only. Wallet addresses are public receiving addresses; RPC URLs must be HTTPS endpoints from providers approved by the operator.

- TRUST_WALLET_TRON_ADDRESS
- TRUST_WALLET_ETHEREUM_ADDRESS
- TRUST_WALLET_BSC_ADDRESS
- TRON_RPC_URL
- ETHEREUM_RPC_URL
- BSC_RPC_URL

Optional confirmation thresholds:
- TRON_MIN_CONFIRMATIONS (default 20)
- ETHEREUM_MIN_CONFIRMATIONS (default 12)
- BSC_MIN_CONFIRMATIONS (default 15)

Never configure seed phrases or private keys. The payment receiver does not need wallet signing access.

## Settlement requirements

A payment must not activate a subscription based on a browser redirect, a user-provided screenshot, token symbol, or transaction hash alone. Server-side verification must check the transaction receipt on the selected chain, exact allowlisted token contract, recipient address, exact invoice amount using the token's actual decimals, successful execution, confirmation depth, and replay/idempotency state. A transaction hash must be globally unique per chain.

Stablecoin amounts are denominated 1:1 against USD only as an invoice quote; settlement still records the exact asset, network, contract, amount, transaction hash, and block. Underpayments, overpayments, wrong-network transfers, unsupported tokens, failed/reverted transactions, and insufficient confirmations must remain uncredited for manual reconciliation.

## Current implementation boundary

`packages/payments/src/trust-wallet.ts` currently provides the allowlisted token registry, fail-closed environment configuration parsing, decimal-safe amount parsing, EVM Transfer-log matching, transaction-hash format validation, and deterministic invoice references.

This is a payment-validation foundation, not an end-to-end payment processor. It does not yet create crypto invoices, poll RPC endpoints, verify confirmation depth, persist transaction receipts, renew subscriptions, or issue CORE leases. Do not enable live crypto checkout until those pieces and their integration tests are implemented and deployed.
