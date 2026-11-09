# PRODUCTION ROADMAP — AXYRON ATOMIC
See `docs/PRODUCTION_MASTER_PLAN.md`, `docs/PRODUCTION_GATES.md`, and `IMPLEMENTATION_PROGRESS.md`. This file is a concise audit-aligned roadmap.

## Blocked until owner/external validation
- Confirm QvaPay merchant webhook contract and run authorized non-production flow.
- Deploy/validate PostgreSQL with transactional/idempotent multi-instance semantics (no prod migrations here).
- Validate object storage and control-plane HTTPS deployment outside VPS.
- Validate real GPU/provider inference result collection and cost controls (no paid execution).
- Resolve native AXYRON ATOMIC training strategy (model not trained).

## Next safe local work (if authorized)
- Provider result polling/webhook/callback integration for inference jobs with idempotent settlement.
- Frontend honest job/result states connected to real backend endpoints.
- PostgreSQL adapter tests against local isolated instance when available.
- Runtime split spike with explicit Workers-incompatible inventory.
