# ADR-008 — AXYRON AI MODEL ENGINE: Free, BYOK and Premium Routing

- **Status:** Accepted; provider-neutral contracts and an initial NanoGPT catalog bridge are committed; free/BYOK execution and full routing remain pending
- **Date:** 2026-12-05
- **Scope:** AXYRON ATOMIC Platform only
- **Branch:** `main`
- **Production deployment:** Not authorized by this ADR

## Context

The current platform has a working NanoGPT commercial inference path and a separate GPU.ai worker-queue path. The NanoGPT path owns model discovery, provider pricing normalization, a per-request USD ceiling, credit reservation, confirmed usage settlement, and uncertain-outcome handling. The generic GPU orchestrator currently accepts only `gpu.ai` and `nanogpt`.

The chat route currently loads the NanoGPT catalog, validates a selected NanoGPT model, builds a request using the canonical native AXYRON model identity, selects a paid provider, checks the paid-execution authorization and credit balance, and reserves credits. The user interface loads `/api/chat/models` and submits only a model ID.

The repository has no user BYOK credential store, no provider-key encryption service, and no platform-wide shared-free model quota ledger. Existing Core plan quotas are separate product entitlements and must not be reused as shared inference quotas.

## Decision

Introduce a provider-neutral model catalog and routing boundary while preserving the existing premium accounting path.

### 1. Three access modes are separate billing domains

| Mode | Provider credentials | Inference payer | AXYRON credits |
|---|---|---|---|
| `free_shared` | AXYRON-managed provider credentials | AXYRON, bounded by global and per-user quotas | Never charged |
| `byok` | User-owned, encrypted credentials | User pays provider directly | Never charged for inference |
| `premium` | Existing AXYRON NanoGPT credential | AXYRON, reconciled to user credits | Existing ledger remains authoritative |

The router must reject an unavailable selected mode. It must never silently switch from free to premium, from BYOK to shared credentials, or between user credentials.

### 2. Preserve NanoGPT and the existing ledger

- Keep NanoGPT as the existing premium provider and preserve its current API integration.
- Keep the existing credit ledger, reservation, settlement, release, refund, and reconciliation contracts.
- Do not create a second NanoGPT billing implementation.
- The model engine may normalize NanoGPT catalog metadata for display, but premium execution must continue through the existing, verified NanoGPT execution and accounting path until a separately reviewed migration proves equivalence.
- Keep GPU.ai worker provisioning and native AXYRON inference boundaries distinct from conversational model-provider adapters.

### 3. Provider adapter boundary

Create a new package boundary, proposed as `packages/ai-model-engine`, with provider-neutral contracts for:

- catalog discovery and normalization;
- model capability and access-mode metadata;
- credential validation and revocation;
- availability/health checks;
- inference request/response normalization;
- usage and price receipts;
- timeout and error classification;
- idempotency and uncertain-outcome reporting.

Adapters are independent modules. Initial candidates may include Google AI Studio/Gemini, Groq, NVIDIA, and OpenRouter, but a provider is not considered integrated until its official API contract, credential validation, catalog, price/usage receipt, and live inference path have been verified.

A model is not free because its name, marketing label, or provider tier suggests it is free. Free eligibility requires recorded evidence of the provider's current pricing, rate limits, quota conditions, and applicable terms.

### 4. Credential security

- Store only authenticated ciphertext for user provider credentials.
- Use authenticated encryption (AES-256-GCM or an equivalently reviewed AEAD construction), with a unique nonce per encryption and separately stored authentication tag.
- Store a key version identifier to support master-key rotation.
- Keep master encryption keys only in Railway environment secrets; never use `SESSION_SECRET` or `JWT_SECRET` as an implicit encryption key.
- Never return plaintext or ciphertext credentials to the browser after creation.
- Never log request headers, API keys, decrypted credentials, or raw provider error bodies.
- Resolve credentials server-side by both credential ID and authenticated owner ID.
- Provider adapters use fixed, reviewed provider origins. Do not accept arbitrary user-supplied base URLs or proxy destinations.
- Disable redirects for authenticated provider requests and apply strict timeouts and response-size limits.

### 5. Free quota accounting

Free quota accounting is separate from the credit ledger.

The production implementation must use PostgreSQL atomic transactions/conditional updates for shared counters across API replicas. Quotas are partitioned by UTC date and account for at least:

- user + provider + model daily request count;
- user + provider + model input/output token consumption;
- provider-wide request/token ceilings;
- reserved and confirmed consumption;
- concurrent in-flight requests;
- idempotency key and request hash;
- reservation state and reconciliation state.

A request must reserve quota atomically before provider submission. Confirmed provider usage settles the reservation. A definitive rejection releases it. An uncertain provider outcome remains reserved or enters reconciliation; it must not be blindly retried or refunded.

SQLite remains supported for local/single-process development and tests using transactional writes. SQLite local counters are not evidence of distributed multi-instance quota correctness. Production shared quotas require PostgreSQL.

Daily quota boundaries use UTC, not server-local time.

### 6. Smart router and fallback

The router evaluates, in order:

1. explicit user-selected access mode;
2. user authorization and plan/product permissions;
3. provider/model availability;
4. credential ownership and validity for BYOK;
5. quota availability for shared-free;
6. estimated cost and credit reservation for premium;
7. provider/model capability compatibility;
8. request execution and confirmed usage recording.

Fallback is permitted only inside the explicitly selected access mode and only when the candidate model matches required capabilities, context/output limits, and privacy constraints. Fallback across access modes is forbidden unless the user explicitly changes the selection.

For providers that do not support idempotency, a network timeout after request submission is an uncertain outcome. The router must reconcile where possible and must not issue an automatic duplicate request.

### 7. Catalog and persistence model

The implementation should add normalized, provider-neutral persistence for:

- provider configuration and enabled state;
- discovered model metadata and verification timestamps;
- access-mode classification and model overrides;
- user-owned encrypted credentials and validation status;
- free quota policy and global provider caps;
- daily user/provider/model quota counters;
- quota reservations and usage receipts;
- provider health and administrative change history.

Use additive, versioned migrations for PostgreSQL and SQLite. Do not reuse migration identifiers, rewrite historical migrations, or change ledger semantics. PostgreSQL and SQLite schema/migration paths must be reviewed together before a migration is accepted.

### 8. API and UI integration

Keep the existing chat conversation and message APIs stable where possible. Extend the model-selection contract with explicit access mode and, for BYOK, an opaque credential reference. The server remains authoritative for ownership, provider selection, pricing, quotas, and billing.

Add authenticated credential management endpoints for create/validate/list-status/update/revoke. List/status responses contain only safe metadata (provider, label, masked fingerprint, status, timestamps), never secrets.

Extend the existing chat model selector with the labels `GRATIS`, `API PROPIA`, and `PREMIUM`, plus availability, context/output limits, pricing or remaining free quota. Preserve the current visual system and existing chat history/job-monitor behavior.

### 9. Administration and audit

Extend the existing admin route and permission model rather than creating an unprotected parallel administration surface. Administrative changes to providers, model classification, price metadata, quotas, and global limits must record actor, action, target, timestamp, and a redacted before/after summary.

Credential material and provider authorization headers must never enter audit metadata.

## Important repository findings to resolve before implementation

1. `packages/gpu-orchestrator/src/types.ts` defines only `gpu.ai` and `nanogpt`; `packages/gpu-orchestrator/src/index.ts` filters adapters to those two providers.
2. `apps/api/src/routes/chat.ts` is coupled to the NanoGPT catalog and paid-credit flow. Free and BYOK requests must branch before premium reservation, without weakening native-model identity validation.
3. `apps/api/src/lib/secrets.ts` is a provider-neutral secret access abstraction backed by environment variables; it is not a user credential vault or encryption implementation.
4. `apps/api/src/middleware/rate-limit.ts` provides request-level rate limiting, not token/request quota accounting for models.
5. `apps/api/src/routes/admin.ts` currently manages NanoGPT model enable/disable overrides; it does not manage provider lifecycle or access-mode policy.
6. `apps/web/src/pages/ChatPage.tsx` currently receives a NanoGPT model list and submits a model ID without an access-mode field.
7. `.env.example` does not document the current NanoGPT billing variables observed in code and its native-model format/runtime examples conflict with the canonical values enforced by `apps/api/src/lib/model.ts`. This documentation/configuration drift must be corrected in a dedicated, reviewed change.
8. The existing OpenRouter mention in AEE worker protocol code is a structured-output format helper, not evidence of an OpenRouter model-inference adapter.

## Rollout order

1. Complete the remaining runtime/provider verification without exposing secret values or issuing billable inference calls.
2. Implement provider-neutral types, catalog metadata, and adapter contract without changing the premium execution path.
3. Add additive PostgreSQL and SQLite persistence and migration coverage.
4. Add shared-free quota reservation/settlement and concurrency protection.
5. Add BYOK encryption, ownership checks, validation, revocation, and safe metadata APIs.
6. Integrate the router with the chat route while retaining NanoGPT's premium path.
7. Extend user UI and admin controls.
8. Verify provider-specific integrations and billing/quota invariants individually.
9. Update operational documentation and report verified/blocked providers explicitly.

## Acceptance and safety gates

- No provider/model is labeled free without current evidence.
- No user can read or use another user's credentials.
- No free or BYOK inference debits AXYRON credits.
- Premium NanoGPT requests continue using the existing ledger.
- Quotas are atomic across PostgreSQL API replicas.
- Uncertain outcomes cannot create duplicate provider requests or double charges.
- No fallback crosses access modes without user consent.
- No migration is deployed to production without explicit authorization.
- No GitHub Actions/CI run is part of this work unless the user separately authorizes it.
- No production deployment is authorized by this ADR.

## Verification status

This ADR remains the design authority. The provider-neutral contracts, catalog integrity checks, catalog-only adapter boundary, and an API bridge for the existing NanoGPT catalog are committed. `GET /api/chat/models` adds an `engineCatalog` field while preserving its previous response fields. NanoGPT is explicitly `configured_unverified` in this new metadata layer: this bridge proves catalog normalization only, not a new live inference integration. The existing NanoGPT inference and credit-ledger path remains unchanged. Test cases were added but not executed. No free/BYOK provider execution, persistence/migration, credential encryption, shared quota accounting, frontend selector, live provider validation, CI run, or production deployment has been performed.
