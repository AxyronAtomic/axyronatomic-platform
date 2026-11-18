# Migration, Backup, Restore & Disaster Recovery Runbook — AXYRON ATOMIC

**Status:** `PARCIALMENTE VERIFICADO (evidencia local 2026-11-16)` — ver `docs/ops-evidence/BACKUP_INTEGRITY_RESTORE_EVIDENCE_2026-11-16.md`  
**Repo:** `AxyronAtomic/axyronatomic-platform` · `master` · `/home/korzadi/axyronatomic-platform`  
**Scope:** plataforma completa (API, web, AEE 10 motores/30 workers lógicos, DB, datos, configs, secretos, artefactos no-Git, modelo nativo).

## 0. Reglas críticas (obligatorias)
- No interrumpir IA en desarrollo; no sobrescribir WIP activo (especialmente modelo nativo).
- Prohibido: `git reset --hard`, `git clean`, `git restore`, `git push --force`, eliminar DB/archivos/servicios, cambiar DNS/Nginx/Cloudflare/firewall/SSH/servicios prod, migraciones destructivas, publicar secretos/credenciales, generar gastos.
- Inventario/auditoría primero (solo lectura). Backups/restores de verificación **solo** en recursos aislados; nunca restaurar sobre DBs/servicios activos.
- VPS temporal: no retirar ni hacer cutover sin autorización expresa.

## 1. Inventario y clasificación (qué respaldar)
Fuente de detalle: `docs/infrastructure/DATA_INVENTORY_AND_CLASSIFICATION.md`.

| Clase | Ejemplos | Prioridad | Tratamiento |
|---|---|---|---|
| 1. Código versionado | `apps/`, `packages/`, `training/native/`, `scripts/`, `infra/`, migraciones SQL, docs | Alta | Git (`origin/master`), tags/release si autorizado |
| 2. Datos persistentes | PostgreSQL (todas las DBs app), SQLite, `data/domain/approved*`, snapshots autorizados, `production_vocab`, reviews/manifiestos, datos SaaS/usuarios/facturación, estados AEE/workers/memoria/colas en DB | **Crítica** | Dump/export consistente + SHA-256 + restore aislado verificado |
| 3. Configuración | systemd/nginx/cloudflared, compose, env examples, parámetros | Alta | Copia versionable/redactada; plantillas |
| 4. Secretos | `.env`, `/etc/axyron-atomic/api.env`, DB/API/pagos/tokens/keys, `globals.sql` con hashes roles | **Crítica (separado)** | Almacén cifrado fuera de Git; rotación; nunca publicar |
| 5. Artefactos reproducibles | builds, caches, node_modules, derivados regenerables | Media/Baja | No prioridad de backup |
| 6. Prueba/dev | `data/dev.sqlite`, `data/test`, `axyron_test` (si test) | Media | No asumir eliminable; respaldar según necesidad |
| 7. Tratamiento especial | corpus por licencia/procedencia (CISA KEV, GSM8K train; GSM8K test solo eval), checkpoints/model artifacts grandes, dumps con PII | **Crítica** | Preservar hashes/licencias/manifiestos; cifrado; sin publicación no autorizada |

**Datos que no pueden reconstruirse (asumir):** DBs con datos reales de negocio/usuarios/estado AEE, corpus aprobado/snapshots autorizados únicos, decisiones/evidencias de gobernanza, secretos no documentados en gestor seguro.

## 2. PostgreSQL — backup y restauración

### 2.1 Inventario (2026-11-16)
- PostgreSQL 16.15, cluster local `16/main`, puerto 5432. DBs: `postgres` (sistema), `axyron_test` (~46MB, 55 tablas, migraciones `0001`–`0020`, `plpgsql`). Roles: `postgres`, `axyron_test`, sistema.
- Dumps previos host: `/var/backups/axyronatomic/pg_axyron_atomic_dev_20261115*.dump`, `20261116*.dump` (DB `axyron_atomic_dev`, checksums registrados en evidencia; restore no re-ejecutado).
- **Acción pendiente:** confirmar si existe DB productiva activa distinta (nombre/conexión) y su política de backup.

### 2.2 Backup lógico (herramientas oficiales)
```bash
# Ejemplo aislado/controlado (ajustar DB, usuario, destino seguro; NO en Git)
TS=$(date -u +%Y%m%dT%H%M%SZ); DEST=/secure/pg/$TS; mkdir -p "$DEST" && chmod 700 "$DEST"
sudo -u postgres pg_dump -Fc -d <db> -f "$DEST/<db>.dump"
sudo -u postgres pg_dumpall --globals-only > "$DEST/globals.sql"   # sensible
sha256sum "$DEST"/* > "$DEST/SHA256SUMS"
sudo -u postgres pg_restore --list "$DEST/<db>.dump" > "$DEST/<db>.list.txt"
```
Metadatos mínimos en manifiesto: DB, versión PG, fecha UTC, origen host/cluster, tamaño, SHA-256, migraciones aplicadas, resultado verificación.

### 2.3 Restauración aislada (verificada para `axyron_test`)
```bash
# NUNCA sobre DB activa
RESTORE_DB="<db>_restore_verify_${TS}"
sudo -u postgres createdb "$RESTORE_DB"
sudo -u postgres pg_restore --no-owner --no-privileges -d "$RESTORE_DB" "$DEST/<db>.dump"
# comparar conteos/tablas críticas, constraints, extensiones, migraciones
sudo -u postgres dropdb --if-exists "$RESTORE_DB"  # cleanup
```
**Evidencia 2026-11-16:** `axyron_test` dump `fa8a9204...` (127610 B), restore aislada OK, conteos `schema_migrations/users/sessions/audit_log` coincidentes. PASS.

### 2.4 Automatización disponible
- `scripts/ops/backup-verify-local.sh` — backup+restore aislado+integridad (PG + SQLite), genera evidencia en `OUT_BASE` (default `/var/backups/axyronatomic-local`).
- `scripts/ops/pg-backup-verify-restore.sh` — flujo para contenedor compose (requiere contenedor/DB configurados; no activo en auditoría).
- `scripts/ops/verify-postgres-integration-readiness.mjs` — probe read-only.

## 3. SQLite — backup consistente y restauración

### 3.1 Inventario
- `data/dev.sqlite` (WAL, integrity ok), `apps/api/data/dev.sqlite` (WAL, integrity ok), `data/test/*`.

### 3.2 Backup consistente (obligatorio)
```bash
# NO copiar .sqlite activo naive si hay WAL/actividad concurrente
sqlite3 <db> ".timeout 5000" ".backup '/secure/sqlite/<name>.backup.sqlite'"
sqlite3 "file:/secure/sqlite/<name>.backup.sqlite?mode=ro" "PRAGMA integrity_check;"
sha256sum <db> /secure/sqlite/<name>.backup.sqlite > /secure/sqlite/<name>.sha256
```
**Evidencia 2026-11-16:** ambos SQLite dev/API con `.backup` + `PRAGMA integrity_check=ok`. PASS.

### 3.3 Restauración/validación
- Restaurar copiando backup verificado a ruta aislada/temporal, ejecutar `PRAGMA integrity_check`, `foreign_key_check`, consultas de conteo/esquema y pruebas de lectura de app en entorno aislado.
- Verificar coherencia WAL/SHM (backup consolidado no depende de WAL externo).

## 4. Backup de archivos (`data/domain`, configs, evidencias)
```bash
# Manifiesto SHA-256 (read-only)
python3 scripts/ops/generate-backup-manifest.py data/domain/production_vocab data/domain/approved \
  --label domain-critical --classification persistent-critical > /secure/manifests/domain-critical.json
# Copia preservando atributos a destino cifrado (cuando autorizado/disponible)
rsync -a --info=progress2 --checksum <src>/ <dst>/
```
Prioridad de ejecución: `approved/`, `approved_expanded*`, `snapshots/` autorizados, `production_vocab/`, `corpus_real/`, `reviews/` gobernanza, manifests, `backup_approved_*`, luego `staging/` (607MB).
Cada conjunto: SHA-256, tamaño, fecha, origen, clasificación, versión/manifiesto, estado de validación.

## 5. Verificación de integridad y restauración aislada (procedimiento)
1. **Integridad origen:** `PRAGMA integrity_check` SQLite, `pg_dump` legible + `pg_restore --list`, hashes SHA-256.
2. **Restore aislado:** DB temporal / directorio temporal; nunca tocar activos.
3. **Comparación:** conteos, esquema/tablas/extensiones/migraciones, constraints/FKs huérfanas (muestras), hashes de archivos.
4. **Pruebas lectura:** queries seguras y smoke tests en entorno aislado con config de prueba (sin secretos prod).
5. **Registro:** comando (redactado), timestamp UTC, artefactos, hashes, pass/fail, incidencias.
6. **Si falla:** no reintentar destructivamente; documentar causa exacta y bloqueante.

## 6. Recuperación ante desastres (DR)

### 6.1 Qué respaldar y frecuencia (objetivo)
| Activo | Frecuencia recomendada | RPO objetivo | RTO objetivo | Nota |
|---|---|---:|---:|---|
| PostgreSQL app (si productiva) | diaria + antes de cambios/migraciones | ≤24h (mejorable con WAL/PITR si disponible) | 1–4h (depende tamaño/destino) | requiere destino verificado |
| SQLite runtime | diaria + pre-cambio | ≤24h | <1h | `.backup` consistente |
| `data/domain` crítico aprobado/vocab/manifests | por cambio + semanal | 0 (en cambios controlados) | 2–8h | ~1.3G total, priorizar crítico |
| Config no secreta | por cambio (Git) | 0 | <1h | repo |
| Secretos | por rotación/cambio | 0 | variable | gestor cifrado separado |
| Código | cada commit/push | 0 | <1h | GitHub |

*RPO/RTO realistas, no garantizados; dependen de tamaño, ancho de banda, destino gratuito verificado y validaciones.*

### 6.2 Dependencias externas
- GitHub (`origin/master`), runtime Node/Python, PostgreSQL 16, Nginx/Cloudflare (actual VPS), destino futuro $0 verificado (pendiente), HF privado `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE` (privado, sin publicación), GPU.ai (único proveedor; gasto autorizado hasta los fondos realmente disponibles, sin tope acumulado fijo; entrenamiento/evaluación/publicación requieren aprobaciones independientes).

### 6.3 Recuperación de aplicación/DB/workers/modelo
- **App:** restaurar repo/config no secreta, reinstalar deps, aplicar migraciones en DB restaurada aislada→validada, configurar secretos en destino seguro, levantar API/web con healthchecks.
- **DB:** restore dump verificado + validar migraciones/integridad + reconectar servicios.
- **Workers/AEE:** estado durable en DB/outbox/memoria según esquema; reconstruir procesos desde código versionado; 10 motores y 30 workers lógicos en ejecución compartida/bajo demanda.
- **Modelo nativo:** código/config en repo; tokenizer/vocab y corpus aprobado desde backups de `data/domain`; checkpoints locales si existen y verificados; pesos 30B no disponibles/no autorizados — preservar WIP y policy (from scratch, ByteBPE 32768, GPU.ai único).

### 6.4 Secretos (recuperación separada)
- Inventariados por nombre/ruta: `.env` (QVPAY_*, ALLOW_PAID_GPU_EXECUTION, etc.), `/etc/axyron-atomic/api.env` (DB/SESSION/JWT/APP/FLAGS). Recuperar desde gestor seguro/custodia autorizada; rotar si compromiso o migración.

## 7. Rollback
- Mantener VPS intacto; revertir tráfico/DNS/proxy al estado previo; no eliminar backups.
- Si restore en destino falla: detener cutover, conservar evidencia, corregir, re-verificar.
- Sin escrituras productivas en destino durante pruebas.

## 8. Gobernanza corpus y modelo (restricciones vigentes)
- Fuentes aprobadas ingesta/tokenizer: **CISA KEV** y **OpenAI GSM8K train pool**. **GSM8K test solo evaluación.** No incorporar fuentes adicionales ni modificar/ampliar corpus autorizado.
- No iniciar entrenamiento, evaluación ni publicación sin sus aprobaciones independientes. GPU.ai es el único proveedor; el gasto está autorizado hasta los fondos realmente disponibles, sin límite acumulado fijo de USD 25.
- Modelo: `AxyronAtomic-v1.0-APEX-AEE`, arquitectura propia, init desde cero, objetivo 30B, ByteBPE 32768. HF privado destino existente (sin publicar).
- Preservar WIP nativo: `training/native/atomic_native/distributed_train.py`, `torch_model.py`, `torch_train.py`, `tests/model-native/test_tensor_parallel_runtime.py` (y otros WIP detectados).

## 9. Estado de validación (esta fase)
| Elemento | Inventariado | Respaldado | Verificado | Restaurado (aislado) | Pendiente |
|---|:--:|:--:|:--:|:--:|---|
| `axyron_test` (PG) | Sí | Sí | Sí (dump/list/hash/counts) | Sí | validar todas tablas/negocio si pasa a prod |
| DB `postgres` (sistema) | Sí | Parcial (globals) | No | No | backup/restore globals seguro |
| DB productiva real | **No confirmada** | No | No | No | identificar y ejecutar ciclo completo |
| Dumps `axyron_atomic_dev` previos | Sí | Sí (existentes) | Hash/header | No en sesión | restore aislado |
| SQLite `data/dev.sqlite` | Sí | Sí | integrity ok | Sí (backup verificable) | — |
| SQLite `apps/api/data/dev.sqlite` | Sí | Sí | integrity ok | Sí | — |
| `data/domain` crítico | Sí | Parcial/no completo | Manifiestos existentes parciales | No | manifiestos SHA-256 completos + copia verificada |
| `data/domain` completo (~1.3G) | Sí | No | No | No | estrategia espacio/destino/cifrado |
| Configs no secretas | Sí | En Git/parcial | — | — | export redactado host |
| Secretos | Sí (nombres) | No en repo | — | — | gestor cifrado separado |
| Checkpoints/model artifacts grandes | Parcial | No | No | No | inventario hashes/destino |
| Procedimientos DR | Sí | — | Documentado | — | simulacro completo E2E |

## 10. Comandos de verificación rápida (solo lectura)
```bash
git status --porcelain=v1 -uall
bash scripts/ops/git-safe-sync-check.sh
sqlite3 "file:data/dev.sqlite?mode=ro" "PRAGMA integrity_check;"
sudo -u postgres psql -Atc "SELECT datname, pg_size_pretty(pg_database_size(datname)) FROM pg_database;"
```
