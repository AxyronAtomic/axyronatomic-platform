# AXYRON ATOMIC — Operations Runbook (evidence-based, 2026-11-15)

## Inventory (current)
- API (platform): Node/tsx Hono on `127.0.0.1:8787`, cwd `/home/korzadi/axyronatomic-platform/apps/api`, **not** systemd-managed, runtime `dbMode=sqlite` (per `/api/system/ready`).
- Web (public): Nginx `axyronatomic.com|www|studio` → `127.0.0.1:8070` (docker `axyron-atomic-frontend-1`, legacy static). React build exists at `apps/web/dist` but not deployed as live frontend.
- PostgreSQL (platform): docker `axyronatomic-platform-postgres-1` `127.0.0.1:54329`, db `axyron_atomic_dev`, schema/migrations applied (verified). Not used by running API.
- PostgreSQL (other stack): `axyron-atomic-postgres-1` `127.0.0.1:5433` db `axion_atomic` — **do not modify**.
- Redis: docker `axyron-atomic-redis-1` on internal docker network (no host publish), operational; **not integrated** in platform app code.
- Nginx/Cloudflared/system Docker active; UFW deny-in default, 8787 blocked inbound, SSH allowed; fail2ban sshd jail.
- GPU bridge/orchestrator: OnlineGPU-only, paid execution blocked by default; no authorized endpoint/provisioning.

## Health checks
- Read-only: `scripts/ops/healthcheck-platform.sh` (API health/ready, frontend 8070, Redis PING, Postgres pg_isready, nginx -t).
- API endpoints: `GET /api/health`, `GET /api/system/ready` (DB check + mode), `GET /api/inference/status`.
- Manual: `docker ps`, `ss -tlnp`, `systemctl --failed`, `nginx -T`, `docker logs --tail=200 <container>`.

## Backups and verified restore
- Script: `scripts/ops/pg-backup-verify-restore.sh` — `pg_dump -Fc`, SHA256 recorded, restore into **isolated** temp DB, compare core table counts + orphan check, cleanup, retention prune after success.
- Verified run (2026-11-15): PASS, counts matched (users/sessions/invoices/credit_ledger/audit_log/schema_migrations), no orphan ledger rows. Dump stored under test dir; production target dir configurable via `BACKUP_DIR`.
- Templates (not installed): `infra/systemd/axyron-atomic-pg-backup.{service,timer}` (daily, randomized delay, persistent) and `axyron-atomic-healthcheck.{service,timer}`.
- Redis: AOF off/RDB persistence weak in current container config — treat as cache/ephemeral until hardened with persistence+auth and validated; back up config/data volumes if enabled.
- App/data artifacts: SQLite files in `apps/api/data` and `data/` exist; include in file-level backups if used. Object storage/checkpoints lack configured production backend.

## Controlled restart / recovery
- Inspect: `ps -fp <pid>`, `/proc/<pid>/cwd`, readiness/health, container health. Prefer graceful stop/start with post-checks.
- API (current unmanaged): restart requires coordinated command in correct env/cwd; validate `APP_ENV/DB_DRIVER/DATABASE_URL/TRUST_PROXY_HEADERS` and run `health`+`ready` after. Template unit: `infra/systemd/axyron-atomic-api.service` (do not install without validated env file `/etc/axyron-atomic/api.env`).
- Docker services: `docker restart <name>` per-container with dependency awareness; verify health/readiness.
- Nginx: `nginx -t && systemctl reload nginx` (non-disruptive if valid). Cloudflared: systemd-managed (`systemctl status/restart cloudflared`).
- Rollback: keep previous configs, use reversible changes, restore DB from verified dump into isolated DB first, never overwrite production data without explicit authorization.

## Security hardening (apply with change window/reversibility)
- SSH: `infra/sshd/99-axyron-hardening.conf.example` — only after confirming key access/console; `sshd -t` before reload.
- Nginx: `infra/nginx/axyronatomic.com.hardened.conf`, `infra/nginx/axyron-security-headers.conf` — test in staging/include carefully; live serves legacy frontend and has Certbot-managed blocks.
- Redis: require auth, protected-mode, bind/internal only, persistence policy, resource limits, TLS if exposed beyond trusted network; update dependent clients.
- Secrets: move to env files with strict perms/secret manager; rotate exposed credentials; never commit/log.
- App: enforce production env guards (`assertProductionPersistence/Secrets`), CORS allowlist, `TRUST_PROXY_HEADERS` only behind trusted proxy, strong session/JWT secrets, audit admin/webhook paths.

## Known gaps / blockers
- API not on managed Postgres runtime in production mode; frontend/routing mismatch live vs React app; Redis/object-storage not integrated; observability partial; payments/GPU e2e unverified; automated backups/timers not enabled on host; high-risk hardening (SSH/nginx/redis) not applied live.
