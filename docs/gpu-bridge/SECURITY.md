# GPU Bridge Security (Phase 2)

## Controls implemented (local/protocol level)
- Admin RBAC on control endpoints (`requireAuth`, `requireAdmin`).
- Worker auth: bearer token issued once to admin flow, stored as hash server-side; token expiry/revocation fields; worker endpoints reject missing/invalid/expired/revoked credentials.
- Explicit job authorization records (`job_authorizations`) with TTL and allowed action scope.
- Protocol envelopes (`axyron.gpu-bridge.v1`) validated by schema, allowed action types, timestamp freshness, nonce/request replay protection, worker/job binding.
- No arbitrary command execution from server payload; worker notebook validates config and only permitted actions.
- Native training config guard: training configs must declare random initialization; configs hinting external/pretrained base weights are rejected.
- Checkpoint integrity: SHA-256 manifest/hash verification helpers; resumable part planning helpers.
- Audit logging for worker/experiment/job actions.

## Explicitly not done / pending validation
- Real Colab/session transport validation, production TLS termination/deployment config, distributed replay store/rate limiting at edge, KMS/secret-manager integration, signed manifests in production key management, worker attestation, and full storage-provider hardening.
- No ports opened, no SSH/Docker/DB/admin exposure added by this change.

## Rules
Never log secrets/tokens/.env values. Never expose weights to browser. Never run real training/deployments/payments without explicit user authorization.
