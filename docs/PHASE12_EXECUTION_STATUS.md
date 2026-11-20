> **REGISTRO HISTÓRICO:** esta revisión es del 2026-11-10 y sus branch refs, SHA, porcentajes y estado de adapters no son una verificación del HEAD actual. El tracker histórico mencionaba una integración Modal/Qwen/LoRA; esa referencia no es una ruta aprobada para el modelo fundacional y no debe reactivarse. El modelo nativo y su runtime se mantienen en el repositorio privado separado. Estado vigente de la plataforma: [PROJECT_PROGRESS.md](./PROJECT_PROGRESS.md).

# PHASE 12 — Commercial Inference execution status

**Date:** 2026-11-10  
**Working branch:** `phase/12-commercial-inference`  
**Baseline:** `master` = `main` = `d28e3bb188f585d468709d51e50c12595029a250`  
**Status:** IN_PROGRESS — NOT production-ready; no provider or external endpoint activated.

## Progress rules

- **Implemented** means code/contracts exist in the repository; it does not mean verified behavior.
- **Locally tested** means a relevant automated test exists and has passed in recorded evidence. This review did not execute the repository test suite.
- **Real service** means an authorized provider/model endpoint was exercised with evidence. Current value is 0%; no such call was made.
- Percentages below are engineering estimates based on source inspection, not certifications.

## Work breakdown

| Work item | Implemented | Locally tested | Real service | Findings / remaining |
|---|---:|---:|---:|---|
| 1. Audit current inference | 100% | 0% | 0% | Source inspection completed; tests not rerun in this review. |
| 2. GPU provider adapters | 70% | 40% | 0% | Adapters enforce bounded HTTP timeouts and reject responses without a real provider job ID. Provider submission exceptions now release reserved credits in PostgreSQL and SQLite paths. Pricing remains placeholder; no real provider was exercised. |
| 3. Private, versioned model loading | 25% | 0% | 0% | Commercial requests now fail closed unless `AXYRON_AUTHORIZED_MODEL_REF` and a matching 64-character `AXYRON_AUTHORIZED_MODEL_SHA256` are configured; no artifact loader or deployment attestation yet. |
| 4. Real streaming | 0% | 0% | 0% | No streaming transport contract or end-to-end implementation. |
| 5. Request cancellation | 45% | 30% | 0% | API cancellation exists; provider cancellation is best-effort/no-op for Modal. Race-safe cancellation is not proven. |
| 6. Queues | 35% | 20% | 0% | Job states and PostgreSQL recovery exist; no verified durable claim/dispatch worker for commercial inference. |
| 7. Concurrency | 15% | 0% | 0% | Ledger/PG work exists, but no bounded inference execution concurrency or distributed worker limit is proven. |
| 8. Timeouts and retries | 25% | 20% | 0% | Provider HTTP requests now have bounded 1–120 second abort timeouts; safe retry/idempotency policy and end-to-end deadline propagation remain absent. Tests were added but not executed. |
| 9. Usage and cost limits | 45% | 35% | 0% | Credit reservation and operational budget exist; provider cost/latency values are placeholders, not measured prices. |
| 10. Metrics | 5% | 0% | 0% | No production inference metrics/telemetry pipeline verified. |
| 11. Endpoint protection | 75% | 55% | 0% | Inference routes use authentication and user-scoped job lookup; deployment/network policy and streaming auth are unverified. |
| 12. Authentication/authorization | 70% | 55% | 0% | Existing bearer auth and ownership checks; fine-grained model/tenant quotas and cross-service authorization need tests. |
| 13. Separation from training GPU Bridge | 65% | 45% | 0% | Separate packages/routes exist; deployment, credentials, queues and operational boundaries need proof. |
| 14. Scalability and recovery | 40% | 35% | 0% | PostgreSQL recovery logic exists; no autoscaling, durable dispatch, multi-worker concurrency, or disaster-recovery exercise. |

**Historical estimated completion (2026-11-10):** 44% implemented, 22% test coverage written, 0% validated against an authorized real inference service. Current platform estimate: 44% (see `docs/PROJECT_PROGRESS.md`); not freshly revalidated. The implementation estimate is the rounded arithmetic mean of the 14 work-item estimates above. Provider HTTP calls now use bounded abort timeouts, and adapters reject successful responses that do not return a genuine provider job identifier. Regression tests cover malformed request controls, configured digests, missing provider job IDs and timeout signal behavior; they have not been executed in this review. Provider submission exceptions now release reservations and persist failed job state; a dedicated regression test remains outstanding.

## Critical blockers

1. The historical Modal/Qwen+LoRA adapter description is not an approved native-model path. Do not use or re-enable it as a foundation-model substitute.
2. No native model artifact/version/digest has been verified as available for inference. The Phase 11 source documents a native training scaffold and explicitly says no trained/released native model has been verified.
3. Modal status/cancel behavior is placeholder/no-op; RunPod pricing and runtime behavior are placeholders pending authorized validation.
4. Current chat flow starts provider execution synchronously before setting the job to `queued`; this is not a durable queue dispatcher.
5. There is no real streaming implementation.
6. No timeout/retry policy proves safe idempotency for provider submission. Do not retry paid submissions blindly.
7. No provider, endpoint, external deployment, training job, or paid execution was activated during this review.

## Required implementation order to finish quickly without unsafe shortcuts

1. Keep the commercial path fail-closed with an explicit approved model reference + SHA-256 digest. The request path reads these values only from server environment and rejects missing/mismatched identities and malformed inference controls before provider selection. Provider adapters now reject fabricated/missing job identifiers and apply bounded request timeouts. Next: bind the digest to a verified private artifact/version and verify provider-side artifact pinning/attestation.
2. Add provider-neutral execution contracts: abortable streaming, cancellation, idempotency key, timeout, health/capability reporting, and measured quote semantics.
3. Implement durable PostgreSQL queue claiming/leases and bounded concurrency; separate enqueue from provider dispatch.
4. Add safe retry rules only for idempotent operations; add request deadlines and cancellation propagation.
5. Add tenant/user rate and token limits, cost ceilings, metrics and audit events.
6. Add contract/unit tests plus isolated PostgreSQL concurrency, cancellation, queue recovery and HTTP streaming tests.
7. Run only local/isolated tests. Real-provider validation remains blocked until the owner authorizes a specific provider, endpoint, model artifact and spending ceiling.

## Branch comparison snapshot

All comparisons below are against `main` (the repository default branch). `master` currently points to the same commit as `main`; no merge or ref update was performed.

| Branch | Commits ahead | Commits behind | Files changed | Additions | Deletions | Status |
|---|---:|---:|---:|---:|---:|---|
| `phase/06-corrective-hardening` | 12 | 0 | 5 | 117 | 27 | ahead |
| `phase/07-postgresql` | 1 | 0 | 1 | 39 | 9 | ahead |
| `phase/08-object-storage` | 19 | 0 | 12 | 730 | 3 | ahead |
| `phase/09-cloud-portability` | 10 | 0 | 14 | 395 | 15 | ahead |
| `phase/10-gpu-bridge` | 25 | 0 | 9 | 365 | 23 | ahead |
| `phase/11-native-model` | 40 | 0 | 21 | 347 | 30 | ahead |
| `phase/12-commercial-inference` | 24 | 0 | 10 | 227 | 47 | ahead |
| `phase/13-saas-payments` | 90 | 0 | 25 | 1548 | 137 | ahead |
| `phase/14-security-quality` | 61 | 0 | 29 | 779 | 78 | ahead |
| `phase/15-production-launch` | 10 | 0 | 5 | 318 | 1 | ahead |

At the historical comparison snapshot, the Phase 12 branch had 24 commits ahead of `main`: implementation commits cover immutable model identity checks, fail-closed tests, exclusion of the unapproved Modal runtime, and credit release when provider submission throws. The latest code changes remove Modal from commercial provider selection, ensure `/api/inference/status` no longer reports a Modal endpoint as an available commercial integration, and reject malformed generation parameters before any provider quote or execution. Phase 9 and 11 dependency branches contain work not present on the current baseline. Do not merge or rebase dependency branches automatically: review their ownership and gates first, then integrate the required, approved commits into the Phase 12 working branch. Never update `main`.

## Safety and integration

- No external provider calls, paid GPU jobs, model uploads, deployments, or secret changes. Modal was removed from commercial selection; RunPod remains disabled unless explicitly configured and authorized. The required environment variables are configuration gates only; do not populate them until an approved native artifact and its SHA-256 digest are verified. The required environment variables are configuration gates only; do not populate them until an approved native artifact and its SHA-256 digest are verified.
- No model other than the approved native AXYRON ATOMIC artifact may be selected.
- No merge to `master` until the phase acceptance tests pass and the dependency changes are reviewed.
- `main` remains untouched.
