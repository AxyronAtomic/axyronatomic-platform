# ADR-008: API request correlation and safe error boundary

- Status: accepted (local implementation)
- Date: 2026-11-16
- Scope: `apps/api` HTTP edge of Node/Hono runtime

## Context
Production readiness requires traceability across requests, admin audit markers, and incident debugging without leaking sensitive data. The API already records `x-request-id` in admin audit metadata when provided, but did not consistently generate or return a correlation identifier, and unhandled exceptions could bypass a uniform safe response contract.

## Decision
- Accept an inbound `x-request-id` only when it matches a bounded safe format (`[A-Za-z0-9._:-]{8,128}`); otherwise generate a UUID per request.
- Echo `x-request-id` on API responses and allow it in CORS headers.
- Add a global `app.onError` handler that returns `{ ok: false, error: "internal_error", requestId? }` (HTTP 500) and emits a minimal structured JSON log (`event`, `requestId`, `method`, `path`, truncated `message`) without stack/secret payloads.
- Include `requestId` in 404 responses for operator correlation.

## Consequences
- Improves observability and support correlation; aligns with existing admin audit behavior.
- Does not replace distributed tracing, PII/secret scrubbing pipelines, or centralized log aggregation (still required for production).
- Route-level handlers remain responsible for domain-specific errors and must continue to avoid leaking internal details.

## Follow-ups
- Propagate request IDs into downstream service calls/jobs where applicable.
- Add structured logging library/fields and metrics exporters when production observability stack is selected.
- Validate behavior under staging/proxy deployments with trusted `x-request-id` policies.

## Update (2026-11-16, continued)
- Added structured request completion logging middleware (`api.request`) with `requestId`, method, path, status, duration, and authenticated actor id/role when present; excludes bodies/credentials.
- Propagated `requestId` into auth, permission, and rate-limit JSON error responses for cross-signal correlation.
- Added system/readiness/request-id tests and read-only staging header probe script/docs for operator verification (no infra changes).
- Set `Cache-Control: no-store` on API responses by default to reduce accidental caching of sensitive/dynamic data at intermediaries.
