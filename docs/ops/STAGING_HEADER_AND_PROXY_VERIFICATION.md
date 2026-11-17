# Staging header and proxy verification (read-only)

This complements `STAGING_READINESS_CHECKLIST.md`. It provides a safe, read-only probe script for basic operability/security headers on staging/preview environments.

## Script
- `scripts/ops/check-staging-headers.mjs`

## Usage (authorized environments only)
```bash
node scripts/ops/check-staging-headers.mjs https://<staging-host>
```

## What it checks (GET only)
- Reachability/non-5xx for `/api/health`, `/api/system/live`, `/api/system/ready`, `/api/system/status`
- `x-request-id` correlation header present/echo behavior
- Baseline API security headers: `x-content-type-options`, `x-frame-options`, `referrer-policy`, `permissions-policy`, `cache-control: no-store`, `content-security-policy` (`default-src 'none'`), `x-permitted-cross-domain-policies: none`
- JSON body parseability for health/system endpoints

## Not covered (must be validated separately)
- TLS/HSTS, CSP, CORS preflight/origin policy, cookie attributes, auth/RBAC flows
- Trusted proxy/client-IP correctness for rate limiting (`TRUST_PROXY_HEADERS`, forwarded header stripping)
- WAF/rate-limit enforcement under load, webhook signature handling, DB/backup/restore, external integrations
- Full production edge/nginx/CDN configuration

## Safety
- Read-only GET requests only; no credentials, no writes, no state-changing calls.
- Do not run against unauthorized systems. Treat results as preliminary checks, not production evidence.
