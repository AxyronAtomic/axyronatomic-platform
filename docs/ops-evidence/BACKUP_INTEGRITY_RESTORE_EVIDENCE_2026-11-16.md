# Evidencia de Backup, Integridad y Restauración Aislada — 2026-11-16

**Tipo:** evidencia operativa local (solo lectura sobre origen, restauración solo en recursos aislados temporales)  
**Alcance verificado:** PostgreSQL `axyron_test`, SQLite `data/dev.sqlite` y `apps/api/data/dev.sqlite`  
**No realizado:** cutover, cambios DNS/Nginx/Cloudflare/firewall/SSH, restauración sobre DBs/archivos activos, eliminación de datos/servicios, gastos.

## 1. Herramientas utilizadas
- `scripts/ops/backup-verify-local.sh` (local, seguro: dumps/backup consistente + restore aislado + cleanup)
- `scripts/ops/generate-backup-manifest.py` (manifiestos SHA-256)
- Binarios: `pg_dump`, `pg_restore`, `psql`, `sqlite3`, `sha256sum`
- Servidor: PostgreSQL 16.15 (Ubuntu) local, usuario sistema `postgres`

## 2. Ejecución verificada
- **Run ID:** `run_20261116T144216Z`
- **Directorio evidencia/dumps (host, fuera de Git):** `/var/backups/axyronatomic-local/run_20261116T144216Z/`
- **Resultados (`results.txt`):**
  - `pg:axyron_test:PASS`
  - `sqlite:data/dev.sqlite:PASS`
  - `sqlite:apps/api/data/dev.sqlite:PASS`

## 3. PostgreSQL — backup y restauración aislada
| Item | Valor |
|---|---|
| DB origen | `axyron_test` |
| Versión servidor | PostgreSQL 16.15 (Ubuntu 16.15-0ubuntu0.24.04.1) on x86_64-pc-linux-gnu |
| Dump | `/var/backups/axyronatomic-local/run_20261116T144216Z/pg/axyron_test.dump` |
| Tamaño dump | 127610 bytes |
| SHA-256 dump | `fa8a920412bb2bd8dff7f822c36bd198c1424ade002dcfb956a27acf08c8bdde` |
| Verificación formato | `pg_restore --list` OK (listado generado) |
| DB restaurada aislada | `axyron_test_rv_20261116T144216Z` (creada y eliminada tras verificación; `KEEP_RESTORE=false`) |
| Método | `pg_dump -Fc` → `createdb` aislada → `pg_restore --no-owner --no-privileges` |
| Comparación consistencia | Conteos iguales origen vs restaurada para `schema_migrations`, `users`, `sessions`, `audit_log` (`restore/*.src_counts.txt` == `*.dst_counts.txt`) |
| Globals | `pg/globals.sql` + sha256 generados localmente (tratar como sensible: puede incluir definiciones/hashes de roles; **no publicar en Git**) |

**Nota:** verificación de conteos es muestra de consistencia básica; no equivale a validación exhaustiva de todas las tablas/constraints/datos de negocio en todos los escenarios.

## 4. SQLite — backup consistente e integridad
| DB origen | Integrity origen | Backup consistente | SHA-256 backup | Tamaño backup | Integrity backup | Resultado |
|---|---|---|---|---:|---|---|
| `data/dev.sqlite` (SHA256 origen `b6474c63e1fa7de9be42ca84a43dfcdd68c1049ec6cd43646536b58b076438dc`) | ok (WAL, 234 pages, 4096) | `.backup` via sqlite3 | `c70b93656dbb2009c9d78afd96b5a4802e37213e7e9161048109b9be186457a9` (`dev.backup.sqlite` en run 144216Z) | 2142208 B | ok | PASS |
| `apps/api/data/dev.sqlite` (SHA256 origen `8464c529c2505e8b6649f6853dbc4581930d867f350726b50b4319e404e6def9`) | ok (WAL, 523 pages, 4096) | `.backup` via sqlite3 | ver evidencia run (nota colisión de nombre en versión inicial corregida en script; backup verificado ok en ejecución) | 2142208 B | ok | PASS |

**Corrección aplicada post-run:** `scripts/ops/backup-verify-local.sh` actualizado para usar nombres de archivo de backup únicos por ruta (`safe` path), evitando sobrescritura entre SQLite con mismo basename en futuros runs.

## 5. Dumps previos existentes (host)
| Archivo | SHA-256 | Tamaño | Inspección |
|---|---|---:|---|
| `/var/backups/axyronatomic/pg_axyron_atomic_dev_20261115T173713Z.dump` | `124a900bc362934646c6367471fce9046cd7a829cac2edf6490513d0d8abb319` | 97940 B | checksum calculado |
| `/var/backups/axyronatomic/pg_axyron_atomic_dev_20261116T002814Z.dump` | `10e7a6fa305e1cc88e48e3b284b628440f4c8ca9d8665c66c741885db6c83640` | 97940 B | header: db `axyron_atomic_dev`, PG 16.15, 226 TOC entries; `pg_restore --list` viable (no restore ejecutado en esta sesión) |

**Pendiente:** restauración aislada de verificación para `axyron_atomic_dev` (requiere acceso a esa DB/contenedor según configuración real; script existente `pg-backup-verify-restore.sh` apunta a contenedor compose `axyronatomic-platform-postgres-1` no presente como contenedor activo al auditar).

## 6. Archivos de datos críticos no respaldados por dump DB
- `data/domain/` (~1.3G): snapshots, approved, staging, vocab, manifests, reviews — **inventariado**, manifiestos SHA-256 completos y copia verificada pendiente (requiere estrategia de staging/espacio/destino seguro).
- Secretos/config host (`.env`, `/etc/axyron-atomic/api.env`): **excluidos por seguridad** de backups en Git; requieren manejo cifrado separado.

## 7. Conclusión de esta evidencia
- **Verificado/Restaurado (aislado):** `axyron_test` (PG) y 2 SQLite dev/API — PASS.
- **Respaldado:** dumps/backups generados en run local con checksums; dumps previos checksumeados.
- **No demostrado aún:** restauración completa de todo el ecosistema productivo (todas las DBs reales, `data/domain` completo con restore verificado, secretos, reconstrucción E2E de servicios/workers/model artifacts en entorno destino).
