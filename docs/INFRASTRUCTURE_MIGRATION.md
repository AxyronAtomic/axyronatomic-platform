# Infrastructure Migration (Planned, Not Executed)

Current VPS Korzadi is **temporary development infrastructure**. Do not execute migration now.

## Scope to migrate later
- Control plane app/API (stateless where possible).
- Database (users/admin/commercial + GPU Bridge metadata separated by domain concerns; preserve integrity and auditability).
- Object storage for checkpoints/artifacts/results/manifests.
- Worker protocol endpoint/base URL config.
- Secrets/credentials via managed secret store (worker tokens hashed/rotated; never in repo).
- Domain/networking/TLS/WAF/rate limiting.
- Background job processing if introduced (separate from commercial inference queues).

## Migration principles
1. Keep protocol stable (`axyron.gpu-bridge.v1` envelopes, portable schemas).
2. Use storage adapters; copy/verify checkpoints by SHA-256 manifests before cutover.
3. Export/import DB with referential integrity checks and downtime/dual-write plan approved by user.
4. Preserve audit/history/experiment/job records.
5. Revoke/rotate worker credentials during migration windows.
6. No destructive deletion of source data until verified.
7. Validate in staging/authorized environment before production cutover.

## User authorization required
Any real migration, DNS change, deployment, DB cutover, object storage provisioning, credential rotation in live systems, or paid resource use.
