# OWNER ACTION REQUIRED — AXYRON ATOMIC

## External/authorized actions (not performed)
1. **QvaPay production contract/signature:** confirm merchant invoice webhook exact fields, signature header/algorithm, status taxonomy, and test with a provider-authorized non-production flow. Set `QVPAY_APP_ID`, `QVPAY_APP_SECRET`, `QVPAY_WEBHOOK_SECRET` (or confirmed value), `QVPAY_WEBHOOK_CALLBACK_URL`, and rotate any previously exposed credentials.
2. **Pricing policy:** confirm `CREDITS_UNIT_CENTS`/currency policy before enabling real billing; server currently defaults to 100 cents per credit.
3. **Email verification delivery:** configure real provider and decide whether to set `REQUIRE_EMAIL_VERIFICATION=true` (default false for compatibility).
4. **Proxy/CORS hardening for deploy:** set `TRUST_PROXY=true` only behind trusted proxy/CDN, set `CORS_ORIGIN` to exact production origin(s), `APP_ENV=production`, `EXPOSE_DEV_AUTH_TOKENS` must not be true in production.
5. **PostgreSQL migration:** provide authorized staging DB target and run non-destructive migration validation; distributed multi-instance idempotency/transactions/outbox not validated.
6. **GPU/inference provider:** OnlineGPU es el único proveedor GPU autorizado para cómputo; cualquier integración adicional requiere autorización explícita. `ALLOW_PAID_GPU_EXECUTION` permanece en false por defecto. No se han ejecutado trabajos GPU reales.
7. **Axyron Atomic native model:** not trained; 10B viability/strategy/corpus/tokenizer/compute plan still requires owner decisions.
8. **Merge/release:** review branch `audit-fixes/credits-inference-lifecycle`, run CI/staging validation, then authorize merge/deploy separately.

## Cycle 6 additions
- Confirm official QvaPay merchant webhook signature/contract before enabling production credit grants.
- Provide authorized PostgreSQL staging target for distributed ledger/idempotency validation (no prod migration executed).
- Decide production runtime (Node stateful vs Workers-compatible split) and object storage target.
