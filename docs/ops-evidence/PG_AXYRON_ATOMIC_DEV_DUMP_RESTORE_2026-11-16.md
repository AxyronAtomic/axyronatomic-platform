# Restauración aislada — dump `axyron_atomic_dev` (2026-11-16)

**Fuente (solo lectura):** `/var/backups/axyronatomic/pg_axyron_atomic_dev_20261116T002814Z.dump`  
- SHA-256: `10e7a6fa305e1cc88e48e3b284b628440f4c8ca9d8665c66c741885db6c83640`  
- Tamaño: 97,940 bytes  
- Header: dbname `axyron_atomic_dev`, TOC 226, PG 16.15 (dump/server), format custom, gzip  
- Dump previo: `/var/backups/axyronatomic/pg_axyron_atomic_dev_20261115T173713Z.dump` SHA-256 `124a900bc362934646c6367471fce9046cd7a829cac2edf6490513d0d8abb319` (97,940 B)

**Procedimiento:** copia del dump a workdir con permisos para `postgres` → `createdb` temporal `axyron_atomic_dev_rv_20261116T145854Z` → `pg_restore --no-owner --no-privileges` → inspección SQL (esquemas, tablas, columnas, constraints, índices, secuencias, migraciones, extensiones, conteos) → `dropdb` temporal (cleanup ejecutado). Sin modificaciones a DBs/servicios activos. (Intento inicial falló por permisos de lectura del archivo origen como usuario postgres; repetido correctamente en workdir aislado.)

**Resultado observado (DB restaurada aislada):**
- Schemas: `information_schema`, `pg_catalog`, `pg_toast`, `public`
- Tablas públicas: **43** (AEE core/auth/governance/evidence/cycles, audit_log, auth_tokens, conversations, credit_ledger, gpu_jobs, gpu_transfer_sessions, invoices, job_authorizations, login_attempts, messages, plans, protocol_*, rate_limit_buckets, schema_migrations, sessions, subscriptions, training_*, users, worker_sessions)
- Columnas por tabla: verificadas (todas las tablas con columnas esperadas; ej. `users=10`, `gpu_jobs=18`, `aee_auth_requests=23`)
- Constraints: PK/FK/UNIQUE/CHECK presentes por tabla (conteo detallado capturado en `summary.txt`)
- Índices: múltiples por tabla (capturado en `summary.txt`)
- Secuencias: presentes donde aplica (capturado)
- Migraciones (`schema_migrations`): `0001_core` … `0011_aee_governance` (11 entradas)
- Extensiones: `plpgsql|1.0`
- Conteos reales (muestra): `users=18`, `sessions=0`, `audit_log=3`, `invoices=1`, `credit_ledger=43`, `conversations=6`, `messages=3`, `gpu_jobs=11`, `protocol_idempotency=1`, `protocol_replay_nonces=1`, `schema_migrations=11`, `worker_sessions=2`; demás tablas en 0 según `pg_stat_user_tables`/consultas.

**Comparación:** esquema/migraciones/datos difieren de `axyron_test` local actual (que tiene 55 tablas y migraciones hasta `0020_aee_orchestration`, conteos distintos). Esto indica estados/épocas distintos de la plataforma.

**Incertidumbre crítica:** no existe DB activa `axyron_atomic_dev` en el cluster PostgreSQL local actual (`psql -l`); evidencias previas (`docs/ops-evidence/INFRA_EXECUTION_2026-11-15.md`) la asocian a contenedor compose en `127.0.0.1:54329` no presente ahora. **No se puede afirmar que sea base productiva** ni que estos dumps representen el estado actual de producción. Requiere confirmación de origen/uso y, si aplica, restauración verificada desde la instancia fuente correcta.

**Artefactos locales:** `/var/backups/axyronatomic-local/restore_verify_fixed_20261116T145854Z/{meta.txt,restore.stdout,restore.stderr,summary.txt}` y `/var/backups/axyronatomic-local/restore_verify_counts_20261116T150103Z/*`.
