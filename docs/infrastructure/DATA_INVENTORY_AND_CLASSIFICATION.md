# AXYRON ATOMIC — Inventario y Clasificación de Datos (VPS temporal)
**Fecha auditoría:** 2026-11-16 (UTC)  
**Repo:** `AxyronAtomic/axyronatomic-platform` · rama `master` · ruta `/home/korzadi/axyronatomic-platform`  
**Modo:** Solo lectura/inventario; sin modificación de servicios, datos originales, DNS, firewall ni producción. WIP de modelo nativo preservado.

> **No incluye secretos ni valores de credenciales.** Ubicaciones de secretos se documentan solo por nombre/ruta/consumidor.

## 1. Resumen ejecutivo
| Categoría | Estado | Evidencia |
|---|---|---|
| Código versionado | Inventariado / sincronizado (lotes no-modelo) | Git history `origin/master` |
| PostgreSQL local (cluster 16) | Inventariado, respaldado y restauración aislada verificada (DB `axyron_test`) | `BACKUP_INTEGRITY_RESTORE_EVIDENCE_2026-11-16.md`, dump+restore en `/var/backups/axyronatomic-local/run_20261116T144216Z` |
| SQLite (dev/API) | Inventariado, backup consistente y verificación `integrity_check=ok` | evidencia 2026-11-16 |
| `data/domain` corpus/snapshots/approved/manifiestos | Inventariado (tamaños/rutas/manifiestos existentes), backup/restore de archivos críticos pendiente de ejecución completa con espacio/destino seguro | inventario tamaños; hashes parciales por generar |
| Config/infra host | Inventariado (nombres/rutas) | systemd/nginx/cloudflared/env paths |
| Secretos | Inventariado por ubicación/nombre, no respaldados en Git | `.env`, `/etc/axyron-atomic/api.env` |
| Artefactos modelo/checkpoints grandes | Parcialmente inventariado; no hay pesos 30B entrenados en evidencia local | evidencia gpu-training-prep pequeña; training WIP |
| Datos usuarios/SaaS/pagos (prod) | **Pendiente confirmar**: cluster local tiene `axyron_test` y `postgres` (sistema, sin tablas app); DB operativa productiva no identificada en este host por nombre distinto — requiere confirmación del propietario/entorno | `psql -l`, `\dt` postgres vacío |

## 2. Inventario detallado

### 2.1 Código versionado (Git)
| Elemento | Ruta | Clasificación | Notas |
|---|---|---|---|
| Monorepo apps/packages/scripts/docs/infra | repo completo | 1. Código versionado | `origin/master` sincronizado para lotes no-modelo; 5 archivos WIP nativos sin commitear preservados |
| Migraciones SQL | `packages/db/migrations/sql/0001-0020*.sql` (19 archivos) | 1/3 Código+config esquema | Fuente de verdad de esquema |
| Scripts ops/backup | `scripts/ops/*.sh`, `*.mjs`, `*.py` | 1. Código versionado | incluye `backup-verify-local.sh`, `generate-backup-manifest.py`, `pg-backup-verify-restore.sh` |

**No versionado/intencional:** `node_modules/`, `.env`, caches, builds, datos grandes según `.gitignore`.

### 2.2 PostgreSQL (local cluster)
| Elemento | Valor | Clasificación | Estado |
|---|---|---|---|
| Versión | PostgreSQL 16.15 (Ubuntu) en 127.0.0.1:5432, cluster `16/main` | 3. Config/servicio | Inventariado |
| Data dir (nombres) | `/var/lib/postgresql/16/main` | 2. Datos persistentes | Inventariado (no inspección de contenido sensible) |
| Roles (nombres) | `postgres`, `axyron_test`, `pg_*` roles sistema | 3/4 Config/secreto potencial | Inventariado sin passwords |
| DB `axyron_test` | ~46 MB, schema `public`, 55 tablas app/AEE (users, sessions, auth_tokens, invoices, credit_ledger, aee_*, workers/queue/memory/outbox/receipts, etc.), 19 migraciones aplicadas (`0001`–`0020`), extensiones `plpgsql` | 2. Datos persistentes (entorno test/dev con esquema completo) | **Respaldado+Verificado+Restaurado en aislado (PASS)** 2026-11-16 |
| DB `postgres` | ~7.5 MB, schema `public` sin tablas app, `plpgsql` | 3/6 Sistema/reproducible parcial | Inventariado; globals dump generado localmente (puede contener hashes de roles → tratar como sensible, no Git) |
| Templates | `template0/1` | 6. Reproducible | Sistema |
| DB operativa productiva dedicada | No identificada como nombre separado en listado | 2/7 **Pendiente confirmar** | Verificar si app usa `axyron_test`, otra DB remota, o SQLite; revisar `DATABASE_URL` solo en entorno seguro (nombre redacted en auditoría) |

**Conteos clave `axyron_test` (muestra, 2026-11-16):** `aee_auth_requests=3`, `users=1`, `sessions=1`, `audit_log=3`, resto tablas AEE objetivo/tareas/workers en 0.

**Actividad/conexiones (observación puntual, 2026-11-16):** `pg_stat_activity` mostró solo sesión `psql` de auditoría en DB `postgres`; `axyron_test` sin backends activos al momento. `axyron-atomic-api.service` activo en host pero driver/URL real redacted — no determina inequívocamente DB productiva.

### 2.3 SQLite y archivos persistentes
| Archivo | Tamaño aprox | Estado | Clasificación | Notas |
|---|---:|---|---|---|
| `data/dev.sqlite` (+ `-shm`, `-wal`) | 958 KB (WAL mode) | integrity ok, backup consistente verificado | 2. Datos persistentes (dev) | Backup `.backup` + restore-check PASS |
| `apps/api/data/dev.sqlite` (+ `-shm`, `-wal`) | ~2.1 MB total dir | integrity ok, backup consistente verificado | 2. Datos persistentes (dev/local API) | PASS |
| `data/test/*` | 72 KB | Inventariado | 6. Datos prueba/reproducible | No producción |

**Mecanismos:** WAL presente; backups deben usar `sqlite3 .backup` o API equivalente, no copia naive en caliente.

### 2.4 Datos de dominio, corpus, tokenizer, artifacts (`data/domain`)
| Ruta | Tamaño | Clasificación | Estado backup |
|---|---:|---|---|
| `data/domain/staging/` | 607 MB | 2/7 Datos persistentes/grandes (staging) | Inventariado; manifiestos/hashes completos pendientes |
| `data/domain/snapshots/` | 320 MB | 2. Datos persistentes (fuentes/snapshots) | Inventariado; contiene `MANIFEST_PINS_CANDIDATAS_2026-11-15.json` |
| `data/domain/approved/` | 145 MB | 2/7 **Crítico autorizado** (corpus aprobado) | Inventariado; manifests train/val/test presentes |
| `data/domain/approved_expanded_with_mitre_2026-11-15/` | 145 MB | 2 (derivado/expandido) | Inventariado |
| `data/domain/approved_expanded_2026-11-15/` | 59 MB | 2 (derivado) | Inventariado |
| `data/domain/backup_approved_20261115-175411/` | 24 MB | 2 (backup interno previo) | Inventariado |
| `data/domain/corpus_real/` | 1.8 MB | 2. Datos corpus/estructura | Inventariado |
| `data/domain/production_vocab/` | 1.1 MB | 2/7 Artifact tokenizer/vocab (ByteBPE 32768 objetivo asociado) | Inventariado; `axyron_byte_bpe_32768.json` + manifest |
| `data/domain/reviews/` | 708 KB | 2/3 Evidencia/gobernanza corpus | Inventariado |
| `data/domain/sources.registry.json`, README, ACQUISITION_GUIDE | 56 KB | 3. Config/documentación dominio | Inventariado |

**Gobernanza corpus (vigente):** solo fuentes aprobadas CISA KEV y OpenAI GSM8K train pool para ingesta/tokenizer; GSM8K test solo evaluación. No incorporar fuentes adicionales ni ejecutar entrenamiento/evaluación/publicación.

### 2.5 Configuración, infraestructura y runtime
| Elemento | Ruta/Ubicación | Clasificación | Notas |
|---|---|---|---|
| Systemd Axyron | `/etc/systemd/system/axyron-atomic-*`, `axyron-sandbox-docker.service` | 3. Config infra host | inventariado |
| Nginx/Cloudflared | `infra/nginx/*`, `/etc/nginx/sites-enabled/*`, `cloudflared.service` | 3. Config/edge | acoplamiento VPS/host compartido |
| Docker compose dev | `docker-compose.dev.yml` | 3. Config dev | no prod |
| Env ejemplos | `.env.example`, `infra/neon/.env.neon.example`, `infra/cloudflare/workers.env.example` | 1/3 | en repo |
| Env/secretos runtime | `.env` (root, ignorado), `/etc/axyron-atomic/api.env` (nombres: APP_ENV,NODE_ENV,PORT,APP_BASE_URL,CORS_ORIGIN,TRUST_PROXY_HEADERS,DB_DRIVER,DATABASE_URL,PG_*,SESSION_SECRET,JWT_SECRET,*TTL,ALLOW_PAID_GPU_EXECUTION,AEE_WORKER_*,RATE_LIMIT_*) | 4. Secretos/config sensible | **No respaldar en Git; recuperar por canal seguro** |
| Runtime dirs | `/var/lib/axyron-atomic` (vacío observado), `apps/api/data` | 2/3 | inventariado |

### 2.6 Workers, memoria, colas, estados AEE
| Elemento | Ubicación | Clasificación | Notas |
|---|---|---|---|
| Esquema/estado AEE en PG | tablas `aee_workers`, `aee_worker_tasks`, `aee_worker_outbox`, `aee_worker_memory`, `aee_worker_event_receipts`, `aee_objectives`, `aee_objective_tasks`, `aee_events`, `aee_decisions` etc. en `axyron_test` | 2. Datos persistentes/app | backup/restore DB cubre si es DB activa |
| Código workers/motores | `packages/aee/src/workers/*`, `packages/aee/src/engines/*`, orquestación | 1. Código versionado | 10 motores + 30 workers lógicos preservados |
| Colas/leases/fencing | implementado en DB/código (PG/SQLite stores) | 1+2 | estado en DB |

### 2.7 Usuarios, SaaS, facturación, pagos
| Elemento | Ubicación | Clasificación | Notas |
|---|---|---|---|
| Tablas `users/sessions/subscriptions/plans/invoices/credit_ledger/payments` relacionadas | esquema en `axyron_test` (conteos bajos) | 2. Datos sensibles negocio | tratar como datos no reconstruibles si productivos; confirmar origen |
| Integración pagos QvaPay | código `packages/payments`, rutas API; env names `QVPAY_*` en `.env` | 1+4 | credenciales/secrets fuera Git |

### 2.8 Modelo nativo, checkpoints y artifacts
| Elemento | Ubicación | Clasificación | Notas |
|---|---|---|---|
| Código entrenamiento/modelo | `training/native/atomic_native/*`, `configs/training_axyron_30b_target_v1.json` | 1. Código versionado | **WIP activo preservado**: `distributed_train.py`, `torch_model.py`, `torch_train.py` |
| Tests modelo nativo WIP | `tests/model-native/test_tensor_parallel_runtime.py`, `test_gpu_training_master_infra.py` | 1 | preservados |
| Checkpoints locales pequeños/evidencia | `evidence/gpu-training-prep/cpu-smoke-run/run1/checkpoint-last.pt` + manifest | 5/7 Artifact reproducible/evidencia | inventariado, pequeño |
| Pesos 30B entrenados | No evidenciados en host | 7. N/A | no existen/no publicados; HF privado `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE` sin publicación autorizada |
| Tokenizer/vocab | `data/domain/production_vocab/axyron_byte_bpe_32768.json` | 2/7 | crítico para reproducibilidad del pipeline |

### 2.9 Backups existentes y evidencias
| Elemento | Ubicación | Tamaño | Estado |
|---|---|---:|---|
| Dumps PG host previos | `/var/backups/axyronatomic/pg_axyron_atomic_dev_20261115T173713Z.dump`, `20261116T002814Z.dump` | 97,940 B c/u | checksums verificados; restore aislado dump 20261116 ejecutado con inspección profunda (43 tablas, migraciones 0001–0011, datos históricos) — ver `docs/ops-evidence/PG_AXYRON_ATOMIC_DEV_DUMP_RESTORE_2026-11-16.md` |
| Evidencia backup/restore verificado | `/var/backups/axyronatomic-local/run_20261116T144216Z/`, `/var/backups/axyronatomic-local/restore_verify_fixed_20261116T145854Z/`, `/var/backups/axyronatomic-local/restore_verify_counts_20261116T150103Z/` | directorios run (host, fuera Git) | **PASS** `axyron_test` + 2 SQLite; **PASS** restore/inspección dump `axyron_atomic_dev` |
| Manifiestos dominio | `docs/infrastructure/data-domain-full.manifest.json`, `docs/infrastructure/domain-critical-subset.manifest.json` | 58 KB / 19 KB | SHA-256 completos generados 2026-11-16 |
| Backup dominio previo | `data/domain/backup_approved_20261115-175411/` | 24 MB | inventariado + hashes en manifiesto completo |

## 3. Clasificación consolidada
1. **Código versionado:** apps, packages, training/native, scripts, infra defs, docs, migraciones.
2. **Datos persistentes no reconstruibles/fuente:** DBs con datos reales, `data/domain/approved*`, snapshots autorizados, vocab/tokenizer autorizado, evidencias de decisión/gobernanza, datos SaaS/facturación si productivos.
3. **Configuración:** systemd/nginx/cloudflared/docker-compose, env examples, parámetros runtime.
4. **Secretos:** `.env`, `/etc/axyron-atomic/api.env`, credenciales DB/API/pagos/tokens/keys, posibles hashes en globals dump.
5. **Artefactos reproducibles:** builds, caches, node_modules, venvs, algunos exports derivados si re-generables desde fuente aprobada.
6. **Datos de prueba/dev:** `data/dev.sqlite`, `data/test`, `axyron_test` (si confirmado como test) — no asumir eliminable.
7. **Tratamiento especial:** corpus autorizado por licencia/procedencia (CISA KEV, GSM8K train), GSM8K test solo evaluación; checkpoints/model artifacts (sensibles/grandes); dumps/exports con PII o hashes.

## 4. Riesgos y pendientes
- **DB operativa no confirmada:** no se encontró DB app distinta de `axyron_test`; confirmar dónde persiste producción real (host, otra instancia, SQLite, o si aún no existe).
- **`data/domain` (~1.3G):** backup de archivos con manifiestos SHA-256 completos y copia a destino seguro/cifrado pendiente (tiempo/espacio/I-O); prioridad en `approved`, `production_vocab`, `snapshots` autorizados, manifests y reviews de gobernanza.
- **Secretos:** requieren respaldo/gestión separada cifrada (fuera de Git), nunca en dumps no cifrados publicados.
- **Dumps previos `axyron_atomic_dev`:** checksums disponibles, restore aislado no ejecutado en esta sesión; incluir en plan de verificación.
- **Sin garantías absolutas:** integridad verificada para conjuntos probados; no declara recuperación total de todo el sistema sin completar pendientes.

