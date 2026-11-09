# Production readiness checklist (FASE 13 prep, not deployed)

## Blockers (must resolve with authorization/access)
- [ ] **AXYRON ATOMIC 2 technical audit**: valid HF access or verified export (architecture/params/format/tokenizer/context/quant/VRAM/engine/license/commercial). Current: 401.
- [ ] **QvaPay**: verify official current docs (endpoints, payloads, webhook signature, idempotency, recurrence support). No real payments.
- [ ] **GPU provider(s)**: verify compatibility/pricing/regions; authorized credentials and budget; real adapters.
- [ ] **Private inference endpoint**: authorized, authenticated, non-public.
- [ ] **Domain/DNS/deploy**: explicit approval for `axyronatomic.com` and target platforms.

## Required before go-live
- [ ] Migrate SQLite dev schema to Neon/Postgres with transactional migrations.
- [ ] Email verification + password reset with real provider (authorized).
- [ ] Harden sessions (HttpOnly/SameSite/CSRF as architecture dictates), CORS allowlist, distributed rate limits.
- [ ] Reconcile payments only from verified webhooks; admin adjustment audit.
- [ ] Credit ledger: atomic reserve/settle/refund, separation subscription vs purchased credits.
- [ ] Observability without secrets/PII; incident runbooks.
- [ ] Dependency/security audit gate in CI; pen test.
- [ ] Legal: terms/privacy text reviewed (not generated as legal advice).
