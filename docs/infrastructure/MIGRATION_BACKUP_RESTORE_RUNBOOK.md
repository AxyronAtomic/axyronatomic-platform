# Migration, Backup, Restore & Rollback Runbook (Prepared)

**Status:** `PREPARADO — NO EJECUTADO`  
**Scope:** AXYRON ATOMIC full platform (API, web, AEE 10 engines/30 workers, DB, datos, configs, secretos, artefactos no-Git)  
**Rule:** No ejecutar cutover/migración productiva/retiro VPS sin autorización expresa del propietario. No eliminar datos/servicios del VPS actual.

## 1. Principles
- Zero data loss target: backup verificado + restore probado antes de cutover.
- Fail closed on cost/security: no pasos que impliquen facturación automática o exposición de secretos.
- Reversible: VPS permanece operativo hasta aceptación final.
- Evidence-based: registrar hashes, tamaños, fechas, comandos (sin secretos), resultados y responsables.

## 2. Pre-migration inventory (must complete)
1. **Git:** HEAD, branch, working tree clean/identificado, sync con `origin/master`, commits publicados.
2. **PostgreSQL:** por DB (`postgres`, `axyron_test`, y cualquier DB operativa real) listar tamaño, esquemas/tablas, extensiones, roles (nombres), versión, rutas/cluster. No volcar contenido sensible en reportes públicos.
3. **Filesystem/data:** `data/domain` (snapshots/approved/staging/corpus/reviews/vocab), `data/dev.sqlite`, `/var/backups/axyronatomic`, `/var/lib/axyron-atomic`, artefactos/checkpoints/corpus fuera de Git. Calcular manifiestos y checksums SHA-256 por conjunto crítico.
4. **Config/infra:** systemd units, nginx/cloudflared configs, `docker-compose*.yml`, env files (`.env`, `/etc/axyron-atomic/api.env`) — solo nombres/plantillas.
5. **Secretos:** inventario por nombre/ubicación/consumidor; plan de rotación/migración segura (vault/env del destino). Nunca copiar a Git/CI.
6. **Servicios/dependencias:** puertos, procesos, timers, cron, integraciones externas (pagos, HF privado, GPU.ai — bloqueado).

## 3. Backup procedure (design)
### 3.1 PostgreSQL
- Preferir ventana de baja escritura; si hay escrituras, documentar consistencia (snapshot/quiesce si aplica).
- Export por DB: `pg_dump -Fc` (custom) y/o `pg_dump` plain según necesidad; incluir globals/roles si seguro (`pg_dumpall --globals-only`) sin exponer credenciales.
- Guardar en directorio de staging cifrado (ej. fuera de repo, permisos restrictivos). Generar `*.sha256`.
- Verificación: `pg_restore --list` y restore de prueba en DB aislada/temporal con misma versión mayor cuando sea posible.

**Comando plantilla (no ejecutar en prod sin autorización):**
```bash
# ejemplo aislado - ajustar usuario/db/destino seguro
mkdir -p /secure-backup/pg/YYYYMMDD && chmod 700 /secure-backup/pg/YYYYMMDD
pg_dump -Fc -d <db> -f /secure-backup/pg/YYYYMMDD/<db>.dump
sha256sum /secure-backup/pg/YYYYMMDD/<db>.dump > /secure-backup/pg/YYYYMMDD/<db>.dump.sha256
pg_restore --list /secure-backup/pg/YYYYMMDD/<db>.dump >/dev/null
```

### 3.2 Data files (`data/domain`, backups, runtime data)
- Crear manifiestos: `find <path> -type f -print0 | sort -z | xargs -0 sha256sum` (o por lotes) y registro de tamaños/fechas.
- Copiar con preservación de atributos a almacenamiento cifrado (`rsync -a --info=progress2` en entorno controlado).
- Para corpus/model artifacts grandes: priorizar conjuntos aprobados y necesarios; validar espacio/cuota destino.

### 3.3 Configuración y código
- Código: ya en Git (fuente de verdad). Confirmar push y tag/release candidate si se autoriza.
- Config host: exportar unidades nginx/systemd/cloudflared como archivos de referencia (redactar secretos).

## 4. Restore & integrity verification (isolated)
1. Provisionar entorno aislado equivalente (versión PG, extensiones, OS/libs relevantes) — local o destino aprobado.
2. Restaurar dumps (`pg_restore`/`psql`) y aplicar migraciones si el procedimiento lo requiere; comparar conteos de tablas críticas y checksums de export.
3. Restaurar archivos de datos y verificar hashes contra manifiesto.
4. Configurar app con secretos de prueba/destino seguro y ejecutar smoke tests: health, auth básico (si datos sintéticos), rutas críticas API, build web, tareas AEE en modo controlado.
5. Validar permisos, RLS/policies si aplican, y ausencia de secretos en logs.

## 5. Rollback plan
- **Trigger:** fallo de restore/integridad, errores funcionales críticos, degradación seguridad, indisponibilidad destino, o decisión del propietario.
- **Acciones:** mantener VPS sin cambios destructivos; revertir DNS/proxy al VPS; detener tráfico nuevo al destino; conservar evidencia de fallo.
- **DB:** si hubo escritura en destino, evaluar reconciliación antes de cualquier reversión; preferir cutover con freeze breve.
- **Comunicación:** registrar timeline, causa, impacto y pasos ejecutados.

## 6. Cutover checklist (authorization required)
- [ ] Aprobación explícita del propietario.
- [ ] Backups finales verificados (PG + datos + configs) y restore probado.
- [ ] Destino con cuotas/hard-stops/fallback configurados (sin auto-upgrade/coste).
- [ ] Secretos cargados en destino seguro; rotación planificada si hubo exposición.
- [ ] DNS/TLS/edge/proxy plan listo y reversible.
- [ ] Freeze window y plan de validación post-cutover definido.
- [ ] Monitoreo/healthchecks y criterio de go/no-go.
- [ ] VPS retenido hasta aceptación.

## 7. Evidence log template
- Date/time (UTC), operator, phase, commands run (redacted), artifact paths, checksums, sizes, pass/fail, issues, next action.
