# QvaPay credentials (operational note)

- Real credentials were provided by the user and stored **only** in local gitignored `.env` (not committed). User stated they will rotate/revoke the token after setup.
- Present local values support: `QVPAY_USER_TOKEN` (Bearer-style), `QVPAY_LIGHTNING_ADDRESS`, `QVPAY_LIGHTNING_LNURL`, `QVPAY_API_BASE`.
- **Not present (if required by chosen flow):** `QVPAY_APP_ID` + `QVPAY_APP_SECRET` for `/v2` app-auth endpoints, and a verified `QVPAY_WEBHOOK_SECRET` matching QvaPay’s official webhook signature scheme.
- Before production/real charges: rotate exposed token, confirm official endpoint contracts and webhook signature format, and run test-mode verification only with explicit authorization.
