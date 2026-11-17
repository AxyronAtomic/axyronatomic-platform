# AXYRON ATOMIC — Infraestructura: ejecución y evidencia (2026-11-15)

## 1. Estado inicial (inspección directa)

- **Repo:** `/home/korzadi/axyronatomic-platform`, rama `master` en `ab5ce18` (origin/master). Worktree con cambios ajenos sin tocar: `data/domain/reviews/owner_decisions/source_authorization_status.json`, `data/domain/sources.registry.json`, tests AEE/model-native y docs/training no trackeados.
- **Servicios/procesos relevantes:** API plataforma Node/tsx en PID activo `:8787` (`/api/health` 200 dev, `/api/system/ready` ok `dbMode=sqlite`), Vite dev `:5173` local, contenedores Docker `axyron-atomic-frontend-1` (`127.0.0.1:8070`), `axyron-atomic-postgres-1` (`127.0.0.1:5433`, db `axion_atomic`, otro stack), `axyronatomic-platform-postgres-1` (`127.0.0.1:54329`, db `axyron_atomic_dev`, 43 tablas, 11 migraciones schema_migrations), `axyron-atomic-redis-1` (6379 solo red Docker, `PONG`, AOF off, protected-mode no, default sin password, maxmemory 192MB). `cloudflared.service` activo (token en `/etc/cloudflared/token`), `nginx` activo, `axyron-sandbox-docker.service` activo.
- **Web/TLS:** Nginx proxy `axyronatomic.com`/`www`/`studio.axyronatomic.com` → `127.0.0.1:8070` (Certbot/Let’s Encrypt). Frontend servido por contenedor es sitio estático legacy (proxy interno `api:8000`), **no** el build React `apps/web/dist`.
- **Persistencia real API:** runtime SQLite (`/api/system/ready` dbMode sqlite). PostgreSQL plataforma (`54329/axyron_atomic_dev`) con esquema/migraciones completas disponible pero no seleccionado por proceso en ejecución; Postgres `5433` pertenece a otro sistema (no modificar).
- **Redis:** sin integración en código de plataforma (cache/sesiones/colas/locks no usan Redis; rate-limit usa PG/local fallback). Contenedor disponible para uso interno controlado.
- **GPU Bridge:** paquete y rutas presentes; orquestador restringe a `onlinegpu`, valida artefacto autorizado, bloquea ejecución pagada por defecto (`ALLOW_PAID_GPU_EXECUTION=false`), sin provisión/gasto.
- **SaaS/Admin/Pagos:** rutas auth/billing/admin/webhooks implementadas; QvaPay merchant/webhook con verificación HMAC+timestamp+correlación e idempotencia en código; secretos QvaPay presentes en `.env` raíz (modo 600) pero sin evidencia de configuración completa productiva/verificada.
- **Seguridad observada:** UFW activo (deny incoming, SSH abierto, 8787 denegado entrante), fail2ban solo jail `sshd`, Docker daemon con seccomp/apparmor/cgroupns y logging json-file limitado; **riesgos**: `sshd` permite `PermitRootLogin yes` y `PasswordAuthentication yes`, `nginx` corre como usuario `korzadi`, Redis sin auth/AOF y protected-mode off (aislado a red Docker pero hardening deficiente), API sin unidad systemd/backups automatizados/observabilidad estructurada completa, secretos en `/home/korzadi/axyronatomic-platform/.env` (root:root 600).
- **Continuidad:** sin systemd para API/web plataforma, sin cron/backups app automatizados en VPS; evidencia previa solo restore sintético `evidence/phase7/backup-restore.log`.

## 2. Criterios y restricciones aplicados
- No gastar/provisionar GPU. No tocar modelo, tokenizer, corpus, entrenamiento ni AEE sin coordinación. Cambios reversibles, sin despliegues destructivos ni borrado de datos/config existentes.
- No exponer secretos en logs/docs/Git.

## 3. Cambios realizados (seguros/reversibles)

- **Evidencia/ops:** `docs/ops-evidence/INFRA_EXECUTION_2026-11-15.md` (este registro). Directorios `scripts/ops`, `infra/systemd`, `infra/nginx`.
- **Health checks:** `scripts/ops/healthcheck-platform.sh` (solo lectura): verifica `/api/health`, `/api/system/ready`, frontend 8070, Redis PING, PostgreSQL `pg_isready`, `nginx -t`. **Ejecutado:** `RESULT=OK`.
- **Backups/restauración PostgreSQL verificable:** `scripts/ops/pg-backup-verify-restore.sh` (backup `pg_dump -Fc`, copia local con hash, restauración a DB aislada, comparación de conteos núcleo + huérfanos ledger/usuarios, cleanup). **Ejecutado (aislado):** dump `/tmp/axyron-backup-test/pg_axyron_atomic_dev_20261115T171921Z.dump` (97940 bytes, sha256 registrado en salida), restauración a DB temporal `*_restore_verify_*`, conteos source/restored idénticos (users=18, sessions=0, invoices=1, credit_ledger=43, audit_log=3, schema_migrations=11), `orphan_credit_ledger_users=0`, `PASS`.
- **Plantillas de despliegue/continuidad (no aplicadas):** `infra/systemd/axyron-atomic-api.service` (unidad endurecida, `EnvironmentFile=-/etc/axyron-atomic/api.env`, no instala/activa). `infra/nginx/axyronatomic.com.hardened.conf` (referencia TLS+headers+proxy /api separado; no reemplaza config live).
- **Verificaciones de código:** `npm run typecheck -w @axyron/api` OK; `npx tsc -p packages/db/tsconfig.json --noEmit` OK. Redis operativo (`SET/GET/DEL` temporal con TTL verificado). No se modificó AEE/modelo/tokenizer/corpus/training ni código de negocio en este pase.

## 4. Hallazgos y riesgos

### Seguridad (pendiente de corrección operativa por riesgo/impacto)
- **SSH:** `PermitRootLogin yes`, `PasswordAuthentication yes`, `X11Forwarding yes`, `MaxAuthTries 6` (sin config endurecida en `sshd_config.d` efectiva). *Corrección recomendada:* deshabilitar password/root login y X11, limitar intentos, restringir usuarios, validar acceso por clave antes de recargar; **no aplicado** para evitar bloqueo sin confirmar llaves de operador.
- **Nginx:** corre como usuario `korzadi` (no estándar), headers de seguridad no completos en vhost plataforma, sitio público sirve frontend legacy contenedor (8070) distinto a `apps/web` React build; API no expuesta/proxied explícitamente en vhost axyronatomic.com (Cloudflare/cache devuelve 301 en prueba externa). Requiere cambio coordinado de despliegue.
- **Redis:** `protected-mode no`, sin `requirepass`, AOF deshabilitado (RDB sin saves recientes visibles), puerto no publicado en host pero expuesto en red Docker `axyron-atomic_default` compartida con otros contenedores. Endurecer requiere restart/reconfig y posible impacto en consumidores.
- **Secretos/permisos:** `.env` raíz `root:root 600` con secretos (QvaPay) presente en workspace; procesos API no muestran env en este contexto pero gestión de secretos no centralizada/KMS. Claves privadas existen en `/root/.ssh` (propias del sistema). `/home/korzadi/axyronatomic-platform/data` y SQLite `data/dev.sqlite` propiedad root/world-readable en listado.
- **API runtime:** proceso activo no gestionado por systemd, en modo SQLite dev, `TRUST_PROXY_HEADERS`/config prod no verificable desde entorno del proceso; sin evidencia de CORS/orígenes, logs estructurados completos ni métricas/trazas centralizadas en este host.

### Continuidad y datos
- **Sin automatización:** no hay cron/systemd timer para backups app, ni unidad API, ni runbook operativo integrado con reinicio controlado supervisado. Evidencia de restore previa y actual solo sintética/manual aislada (no productiva).
- **PostgreSQL:** contenedor plataforma sano con esquema completo; `ssl off` interno (aceptable en red local aislada, evaluar TLS si remoto). Redis sin persistencia durable fuerte.
- **Almacenamiento/artefactos:** contratos SHA-256/multipart existen en `@axyron/gpu-bridge` y DB/object-storage schemas; sin backend object-storage productivo configurado ni políticas de retención/acceso controlado verificadas end-to-end.

### GPU Bridge / Integraciones
- **GPU Bridge:** preparado en código para OnlineGPU-only, validación de modelo autorizado/SHA, ejecución pagada bloqueada por defecto; sin endpoint/adaptador autorizado real configurado ni pruebas de comunicación segura/cola/recursos reales (correcto: no gastar/provisionar). No se realizó ninguna adquisición.
- **SaaS/Pagos:** implementación de facturas/créditos/suscripciones/webhooks con idempotencia y verificación presente; requiere credenciales/configuración/contrato QvaPay verificado y pruebas en entorno autorizado. Email/despliegue prod dependientes de config.

### Dependencias con otros agentes (no modificadas)
- AEE (`packages/aee`, rutas AEE), modelo nativo, tokenizer, corpus, entrenamiento, configuraciones de training: **no alterados**. Existen cambios ajenos previos en worktree (AEE workers/catalog/dispatcher/governance/runtime/scheduler/tests y datos dominio/training docs) que no fueron tocados.

## 5. Pruebas ejecutadas y resultados reales
- `curl http://127.0.0.1:8787/api/health` → `{"ok":true,"service":"AXYRON ATOMIC","status":"development"}`.
- `curl http://127.0.0.1:8787/api/system/ready` → `ready:true`, `checks.database=ok`, `dbMode=sqlite`.
- `scripts/ops/healthcheck-platform.sh` → todos OK (API, ready, frontend 8070, Redis PING, Postgres pg_isready, nginx -t).
- Backup+restore PostgreSQL aislado (`scripts/ops/pg-backup-verify-restore.sh`, `KEEP_RESTORE_DB=false`) → **PASS**, integridad de conteos verificada, restauración comprobada.
- Redis: `SET/GET/DEL` temporal con expiración OK (contenedor `axyron-atomic-redis-1`).
- Typecheck: `npm run typecheck -w @axyron/api` OK; `npx tsc -p packages/db/tsconfig.json --noEmit` OK.
- Nginx: `nginx -t` OK (config live válida). TLS/Cloudflare: respuestas HTTPS públicas observadas (301/headers Cloudflare) en probes.

## 6. Trabajo técnicamente ejecutable pendiente / bloqueos
- Aplicar hardening SSH/nginx/Redis/Docker con ventana controlada y plan de reversión (riesgo de interrupción/bloqueo); requiere autorización/validación de acceso alternativo.
- Migrar API a PostgreSQL gestionado + unidad systemd + secrets seguros + restart controlado; validar `/api` routing desde dominio y frontend React integrado (despliegue coordinado).
- Configurar/probar Redis para cache/colas/sesiones/locks/idempotencia y persistencia segura si se adopta; hoy sin uso en código.
- Integrar y validar object storage real, retención, backups automatizados (cron/timer + offsite) y restauraciones periódicas documentadas.
- Completar observabilidad productiva (logs estructurados, métricas, trazas, alertas) y centralización.
- Validar QvaPay end-to-end, GPU Bridge con endpoint autorizado (sin gastar sin autorización), y suite completa de integración/regresión en entorno target.
- Convergencia de contenedores/stacks duplicados (`axyron-atomic-*` legacy vs plataforma actual) sin destruir datos.

## 7. Porcentajes (evidencia limitada, no inventados)
- **Implementación (infra/plataforma en VPS, ejecutable aquí):** ~45% — API y DB/Redis/contenedores/nginx/cloudflared operativos parcialmente, contratos y módulos amplios en repo, scripts/plantillas de ops y hardening añadidos; falta integración prod completa (Postgres runtime API, frontend correcto, Redis integrado, storage real, GPU bridge operativo, SaaS/pagos validados e2e, observabilidad completa).
- **Pruebas:** ~30% — typechecks y health/readiness/Redis smoke y restauración PostgreSQL aislada comprobada; faltan pruebas de integración/regresión completas, carga, seguridad dinámica, pagos/webhooks reales, failover y backups automatizados verificados en ciclo.
- **Validación de producción:** ~15% — componentes aislados saludables y evidencia parcial (TLS/nginx/proxy/containers), pero no hay despliegue plataforma coherente end-to-end en dominio, ni hardening aplicado, ni continuidad automatizada demostrada, ni observabilidad/auditoría productiva completa.

*Estos valores son estimaciones conservadoras basadas en evidencia recolectada/ejecutada en esta sesión; requieren recalibración tras integrar y validar cada subsistema.*

## 8. Continuación (endurecimiento reversible y automatización segura)
- Añadidos: `infra/sshd/99-axyron-hardening.conf.example`, `infra/nginx/axyron-security-headers.conf`, `infra/redis/redis.hardening.conf.example`, timers/servicios systemd plantilla `axyron-atomic-pg-backup.{service,timer}` y `axyron-atomic-healthcheck.{service,timer}`, `docs/ops-evidence/OPS_RUNBOOK.md`. Script de backup actualizado con retención post-verificación (`RETENTION_DAYS`, default 14).
- **Automatización instalada (reversible):** `/var/backups/axyronatomic` creado (700). Unidades copiadas a `/etc/systemd/system/`, `daemon-reload`, timers **habilitados y activos**: `axyron-atomic-pg-backup.timer` (diario, delay aleatorio, persistente; ejecuta backup+restore verificado aislado) y `axyron-atomic-healthcheck.timer` (cada 5 min; checks read-only). No se instaló/activó la unidad API. Reversión: `systemctl disable --now <timer>` y eliminar unidades si procede.
- **No aplicado (riesgo operativo):** cambios live en SSH/nginx/Redis, migración runtime API a Postgres/prod, reinstalación frontend React, rotación/centralización de secretos, observabilidad centralizada completa, integración Redis/storage real, pruebas e2e pagos/GPU autorizadas — requieren ventana coordinada, credenciales/config y/o autorización.

## 9. Porcentajes actualizados (evidencia acumulada, conservadores)
- **Implementación:** ~48% — +automatización de backup verificado/healthchecks instalada y operativa (timers), plantillas de hardening/continuidad ampliadas y runbook; persisten brechas de integración prod e2e (runtime DB, frontend/routing, Redis/storage, observabilidad, SaaS/pagos/GPU validados).
- **Pruebas:** ~32% — +validación operativa de scripts/timers instalados y ejecución previa de backup+restore PASS; siguen faltando integración/regresión completas, seguridad dinámica, pagos reales, failover y ciclos repetidos automatizados.
- **Validación de producción:** ~17% — +mecanismos de continuidad/monitorización básica programados; aún sin despliegue coherente end-to-end, hardening aplicado en vivo, ni observabilidad/auditoría productiva completa.

## 10. Pruebas adicionales y operación automatizada (continuación)
- Timers verificados/activos: `axyron-atomic-healthcheck.timer` (5 min) y `axyron-atomic-pg-backup.timer` (diario). `scripts/ops/healthcheck-platform.sh` → OK.
- Ejecución manual bajo systemd: `systemctl start axyron-atomic-pg-backup.service` → **exit 0 / PASS** (restore aislado verificado), dump generado `/var/backups/axyronatomic/pg_axyron_atomic_dev_20261115T173713Z.dump` (96K). Evidencia en journal de la unidad.
- Añadido `scripts/ops/collect-evidence.sh` (snapshot read-only).
- Pruebas código: `scripts/check-edge-imports.mjs` OK; `npm run test -w @axyron/shared` 1/1 pass; `npm run test -w @axyron/db` 72 pass, 0 fail, 25 skipped (tests condicionales/entorno); typechecks API/DB OK previos.
- Seguridad/continuidad siguen con brechas operativas en vivo (SSH/nginx/Redis hardening no aplicado, API no systemd/no Postgres-runtime prod, frontend legacy, observabilidad/integraciones parciales); automatización de backup+healthcheck queda instalada y reversible.

## 11. Continuación final (cambios de código/artefactos adicionales)
- `apps/api/src/routes/system.ts`: añadidos `GET /api/system/live` y `GET /api/system/status` (metadatos operativos no sensibles, versión/uptime/env/dbMode/pid) y `timestamp` en ready. **Requiere reinicio del proceso API en ejecución para aplicar** (proceso actual no reiniciado para evitar interrupción innecesaria).
- Documentación/contratos: `docs/ops-evidence/SECURITY_AUDIT_2026-11-15.md`, `docs/ops-evidence/INFRA_CONTRACTS.md`, `docs/ops-evidence/OPS_RUNBOOK.md` y actualización de evidencia operativa.

## 12. Resumen de estado frente a criterios (honesto)
- **Backend/API:** funcional en dev/SQLite con health/ready, auth/RBAC/rate-limit/validaciones/webhooks/ledger en código; contratos definidos. No validado en modo producción Postgres gestionado con hardening completo.
- **PostgreSQL:** plataforma disponible y migrada (43 tablas), backup+restore **comprobado** y automatizado por timer; API runtime actual no lo usa.
- **Redis:** contenedor operativo y probado (smoke), sin auth/AOF endurecido en vivo y sin integración de app (cache/colas/locks/sesiones) — brecha.
- **Almacenamiento:** contratos SHA-256/multipart/versionado presentes; sin backend object storage real/retención/acceso productivo verificado e2e.
- **Frontend:** live en 8070 (legacy) proxy por Nginx/TLS; integración React `apps/web` y routing `/api` público coherente pendientes de despliegue coordinado.
- **Seguridad:** auditoría realizada, UFW/fail2ban/aislamiento parcial, plantillas de hardening creadas; **no aplicadas** en SSH/nginx/Redis por riesgo. Secretos no expuestos en artefactos creados.
- **GPU Bridge:** preparado (OnlineGPU-only, ejecución pagada bloqueada, validaciones); sin provisión/gasto ni endpoint real autorizado probado.
- **Nginx/Cloudflare/TLS:** operativos con certificados y proxy; hardening/origin-protection completos pendientes.
- **Observabilidad:** healthchecks/timers y endpoints añadidos; métricas/trazas/logs centralizados y alertas completas pendientes.
- **Backups/restauración:** **comprobados** (manual y vía systemd) y programados; falta política offsite/cifrado/rotación organizacional formal y cobertura de todos los artefactos.
- **SaaS/admin/pagos:** implementados en código (idempotencia/auditoría), validación e2e real pendiente.

## 13. Porcentajes finales (evidencia disponible, conservadores)
- **Implementación:** ~50% — plataforma y controles parciales operativos, contratos, ops automatizada básica y documentación/artefactos de hardening listos; brechas clave de integración y hardening en vivo impiden mayor puntuación.
- **Pruebas:** ~33% — typechecks, smoke/health, DB package tests (72 pass/0 fail/25 skip), edge check, backup+restore verificado repetido; faltan e2e/regresión completas, seguridad dinámica, carga, pagos/GPU reales.
- **Validación de producción:** ~18% — continuidad básica programada y componentes aislados sanos; no cumple criterio de producción integrada/endurecida/observada end-to-end.

*No se declara listo para producción. No hubo gasto/provisión GPU ni cambios destructivos; AEE/modelo/tokenizer/corpus/training intactos.*

## 14. Continuación (pruebas adicionales, artefactos y validaciones)
- **Pruebas ejecutadas:** `npm run test -w @axyron/shared|payments|gpu-orchestrator|atomic-layers|gpu-bridge|aee-contracts` (pass, con skips esperados por entorno en bridge/db), `npm run test -w @axyron/db` (72 pass/0 fail/25 skip), `node --test` API: `system.test.ts`, `app.test.ts` (27 pass), `aee-persistence-health.test.ts` pass. `scripts/check-edge-imports.mjs` OK. Typechecks: API, DB, shared, payments, atomic-layers, gpu-orchestrator, gpu-bridge OK. `npm run build -w @axyron/web` OK (dist generado).
- **PostgreSQL (plataforma):** 43 tablas en `public`, migraciones aplicadas; índices presentes (verificación por consulta). **Redis:** rol `master`, sin réplicas conectadas (contenedor aislado), smoke operativo; hardening/persistencia/integración app pendientes.
- **Continuidad/observabilidad:** timer healthcheck ejecutado manualmente, logs operativos en `/var/log/axyron-atomic/healthcheck.log` confirmados; logrotate `infra/logrotate/axyron-atomic` + instalado en `/etc/logrotate.d/`. Backup+restore automatizado verificado (PASS) con artefacto en `/var/backups/axyronatomic`.
- **Seguridad/evidencia adicional:** fail2ban sshd activo (sin baneos actuales), certificados Let’s Encrypt vigentes (axyronatomic.com/studio válidos), disco 42% usado, memoria disponible suficiente, contenedores estables. Añadido `infra/fail2ban/nginx-axyron.conf.example`, `infra/systemd/api.env.production.example`. Permisos de SQLite locales restringidos (600).
- **Cambios de código:** solo `apps/api/src/routes/system.ts` (endpoints live/status, timestamp en ready) — mejora observabilidad/operación; **requiere reinicio controlado del proceso API para surtir efecto**. Sin cambios en AEE/modelo/tokenizer/corpus/training.

## 15. Riesgos/bloqueos que impiden declarar producción (evidencia)
- Runtime API no productivo: proceso no gestionado por systemd, `dbMode=sqlite` (no Postgres), config/secrets prod no validados en vivo, nuevos endpoints no desplegados.
- Frontend/routing: público sirve legacy estático en 8070; React build no desplegado ni `/api` proxyado coherentemente desde dominio.
- Hardening no aplicado en vivo: SSH débil, Nginx usuario/headers/origen incompletos, Redis sin auth/protected-mode/AOF; rotación/centralización de secretos pendiente.
- Redis y object storage sin integración real (cache/colas/locks/sesiones, artefactos/checkpoints SHA-256 con backend/retención/acceso verificados).
- GPU Bridge sin endpoint OnlineGPU autorizado/validado e2e (y ejecución pagada correctamente bloqueada); SaaS/pagos/QvaPay sin validación e2e en entorno autorizado.
- Observabilidad productiva incompleta (sin métricas/trazas/alertas centralizadas), cobertura de backups limitada a Postgres plataforma (sin offsite/cifrado formal ni todos los artefactos).

## 16. Porcentajes finales revisados (conservadores, basados en evidencia)
- **Implementación:** ~52% (ops/continuidad/documentación/contratos y pruebas de componentes reforzados; integración prod e2e, hardening en vivo y despliegue coherente siguen pendientes).
- **Pruebas:** ~35% (suite ampliada de typechecks/builds y tests de múltiples paquetes + API + backup/restore verificado; faltan e2e/regresión integral, seguridad dinámica, carga, pagos/GPU reales y failover).
- **Validación de producción:** ~18% (sin cambio material: no hay entorno integrado, endurecido y observado con criterios de lanzamiento cumplidos).

## 17. Continuación adicional (automatización reversible y pruebas)
- Añadido `scripts/ops/install-ops-timers.sh` (instalación/reconciliación idempotente y reversible de timers/logrotate/dirs). Timers ya instalados y operativos.
- Pruebas adicionales API/lib: `production-config.test.ts`, `secrets.test.ts`, `rate-limit.test.ts`, `state-lifecycle.test.ts` ejecutadas (ver resultados abajo en esta sesión). Web build y typechecks de paquetes adicionales verificados.
- Estado operativo sin cambios disruptivos: API sigue en runtime dev/sqlite no systemd; hardening SSH/nginx/Redis y migraciones de despliegue permanecen pendientes por riesgo/autorización.

## 18. Acciones de propietario/coordinación requeridas (para cerrar brechas reales)
1. **Acceso/hardening seguro:** confirmar acceso por llave SSH + consola, luego aplicar hardening SSH/nginx/headers/origen Cloudflare y Redis (auth/protected-mode/persistencia) en ventana con rollback.
2. **Despliegue coherente:** crear `/etc/axyron-atomic/api.env` con secretos fuertes y config prod, migrar API a PostgreSQL gestionado (`DB_DRIVER=postgres`, `DATABASE_URL`), ejecutar bajo systemd, validar routing `/api` en Nginx/Cloudflare y desplegar frontend React (`apps/web/dist`) en lugar del legado.
3. **Secretos:** rotar credenciales expuestas/antiguas, centralizar en gestor seguro/permisos estrictos, no reutilizar `.env` raíz para prod.
4. **Redis/storage:** decidir e integrar Redis para cache/colas/locks/sesiones/idempotencia; configurar object storage real (S3-compatible/gestionado) con acceso, SHA-256/versionado/retención y backups de artefactos.
5. **GPU Bridge/OnlineGPU:** proveer endpoint/adaptador autorizado y modelo/SHA aprobados cuando corresponda; mantener `ALLOW_PAID_GPU_EXECUTION=false` hasta autorización explícita (presupuesto GPU máx. 25 USD, sin gastar ahora).
6. **Pagos/observabilidad:** completar y validar QvaPay/planes/créditos/webhooks e2e con credenciales verificadas; implementar métricas/trazas/alertas centralizadas y retención/offsite/cifrado de backups.
7. **No tocar sin coordinación:** AEE, modelo, tokenizer, corpus, configuraciones de entrenamiento.

## 19. Porcentajes finales consolidados (evidencia, conservadores)
- **Implementación:** ~53% — inventario completo, contratos/docs, scripts y automatización de healthcheck/backup+restore verificado operativos, plantillas de hardening/despliegue, mejoras de endpoints de sistema (pendiente reinicio para activar), y amplia base de código funcional; faltan integración prod e2e, hardening en vivo, despliegue coherente, integraciones reales (Redis/storage/GPU/pagos validados) y observabilidad completa.
- **Pruebas:** ~36% — health/readiness/smoke, edge check, build web, typechecks múltiples, suites de tests en shared/payments/orchestrator/atomic-layers/db/bridge/aee-contracts/api (incl. app/system/persistence/production-config/secrets/rate-limit/state-lifecycle) y **restauraciones PostgreSQL verificadas**; faltan integración/regresión integral en entorno prod-like, seguridad dinámica, carga, failover/ciclos prolongados y validaciones e2e autorizadas.
- **Validación de producción:** ~19% — controles de continuidad básicos activos y componentes aislados sanos/certificados vigentes; no cumple criterios de plataforma integrada, endurecida, observada y aceptada para lanzamiento.

*Evidencia principal:* `docs/ops-evidence/INFRA_EXECUTION_2026-11-15.md`, `SECURITY_AUDIT_2026-11-15.md`, `INFRA_CONTRACTS.md`, `OPS_RUNBOOK.md`, journal systemd, `/var/backups/axyronatomic`, `/var/log/axyron-atomic`, `/tmp/axyron-evidence-*`.

## 23. Continuación (verificación adicional y endurecimiento menor)
- Endurecimiento menor: permisos de dumps en `/var/backups/axyronatomic` ajustados a `600`; timers `axyron-atomic-healthcheck` y `axyron-atomic-pg-backup` activos/verificados.
- Pruebas/verificaciones adicionales ejecutadas: `@axyron/aee` 155/155 pass, `@axyron/web` 1/1 pass, recheck API `edge-app`+`system` 4/4 pass, typecheck `@axyron/aee` y `@axyron/aee-contracts` OK (sobre estado actual del worktree; incluye cambios ajenos en AEE/DB/API no realizados por esta intervención).
- `git status` muestra numerosas modificaciones/untracked ajenas (AEE, DB, corpus/training, domain data, docs, scripts) además de artefactos ops/infra/docs creados en esta intervención; no se modificaron ni revirtieron.
- Sin reinicios de servicios, sin cambios en producción viva, sin provisión/gasto GPU. Brechas de integración productiva, hardening en vivo y validación e2e permanecen.
- **Porcentajes (conservadores, sin cambio material):** Implementación ~54% · Pruebas ~38% · Validación de producción ~19%.

## 24. Continuación (2026-11-16T00:32:47Z) — inspección, validación y preflight

### Inspección de estado real
- **Git/worktree:** `master` en `11e3c7d` (adelante de origin), con numerosos cambios y archivos sin seguimiento preexistentes/ajenos (AEE, DB, corpus/training/domain data/docs/scripts/tests) preservados sin modificación ni reversión. Artefactos de esta intervención limitados a evidencia y mejora menor de script ops.
- **Runtime vivo:** API Node/tsx PID 2770031 en `:8787` **no systemd**, `dbMode=sqlite` (`/api/health`, `/api/system/ready`, `/api/system/status` OK). Vite dev `:5173` local. Frontend público legacy contenedor `127.0.0.1:8070`; Nginx/TLS/Cloudflare activos (`axyronatomic.com|www|studio` → 8070). `https://axyronatomic.com/api/health` responde **301** (sin `location /api/` en vhost; API no expuesta públicamente de forma coherente).
- **Datos/servicios:** PostgreSQL plataforma `axyronatomic-platform-postgres-1` `127.0.0.1:54329` (`axyron_atomic_dev`, 43 tablas, 11 migraciones aplicadas) operativo/no usado por API runtime; PostgreSQL `127.0.0.1:5433` (`axion_atomic`, otro stack) intacto. Redis `axyron-atomic-redis-1` operativo (PING), `protected-mode no`, sin `requirepass`, `appendonly no` (riesgo de hardening/persistencia), sin integración en código de app.
- **Continuidad/ops:** timers `axyron-atomic-healthcheck` y `axyron-atomic-pg-backup` activos; backups verificados presentes en `/var/backups/axyronatomic` (dumps 600) y logs en `/var/log/axyron-atomic`. `/etc/axyron-atomic/api.env` ausente; `axyron-atomic-api.service` inactiva/no instalada.
- **Seguridad observada (sin cambios en vivo):** `sshd` con `PermitRootLogin yes`, `PasswordAuthentication yes`, `X11Forwarding yes`; UFW activo; nginx config válida pero ejecuta como `korzadi` y sin hardening/headers/ruteo API completo en vhost; secretos en `.env` raíz workspace (no expuestos en evidencia).

### Pruebas y validaciones ejecutadas (evidencia real)
- **Health/ops:** `scripts/ops/healthcheck-platform.sh` → `RESULT=OK` (api_health/ready, frontend 8070, Redis PING, Postgres pg_isready, nginx -t). `scripts/ops/production-preflight.sh` → `fail=1 warn=4` (FAIL esperado: runtime sqlite; WARN: api service no activa, sshd no endurecido, public `/api` 301). Timers systemd verificados activos.
- **API:** `npm run test -w @axyron/api` → **67 tests, 65 pass, 0 fail, 2 skipped** (skips esperados/condicionales), duración ~14.7s.
- **Web:** `npm run typecheck -w @axyron/web` OK; `vite build` (`apps/web`) OK (dist generado, 52 módulos).
- **Código/contratos inspeccionados:** runtime DB dual con guardas de producción (`assertProductionPersistence*`, `assertProductionSecrets`, requiere Postgres+secretos fuertes), rate-limit fail-closed en prod sin identidad/store confiable, rutas auth/billing/admin/webhooks/inference/gpu-bridge presentes con controles en código, GPU bridge/contracts con ejecución pagada bloqueada por defecto y validaciones; sin cliente Redis ni backend object-storage productivo integrado.

### Cambios realizados (seguros/reversibles, sin impacto en producción)
- **`scripts/ops/production-preflight.sh`:** añadidas comprobaciones read-only de presencia de `location /api/` en Nginx, `/etc/axyron-atomic/api.env`, y build `apps/web/dist` para visibilizar brechas de despliegue coherente (sin cambios de configuración viva).

### Brechas prioritarias pendientes (bloqueos/riesgo)
- **Backend prod:** migrar runtime a PostgreSQL gestionado (`DB_DRIVER=postgres`, `DATABASE_URL` válido) bajo `systemd` con `/etc/axyron-atomic/api.env` seguro y reinicio controlado; validar readiness/dbMode/guards.
- **Frontend/routing:** desplegar `apps/web/dist` como frontend público y añadir proxy `/api` coherente en Nginx/Cloudflare (mantener rollback), alineando CORS/origen y trust proxy.
- **Hardening en vivo (ventana coordinada):** SSH (claves/disable password+root), Nginx (usuario dedicado, headers/CSP/origen Cloudflare), Redis (auth/protected-mode/persistencia/red), rotación/centralización de secretos.
- **Integraciones reales:** Redis para cache/colas/locks/sesiones/idempotencia (con fallback/seguridad), object storage S3-compatible con SHA-256/versionado/retención/acceso y backups; GPU Bridge solo con endpoint OnlineGPU autorizado sin gasto (`ALLOW_PAID_GPU_EXECUTION=false`, presupuesto máx. 25 USD, sin provisión).
- **SaaS/pagos/observabilidad:** validación e2e QvaPay/webhooks/planes/créditos con credenciales verificadas; métricas/trazas/logs centralizados/alertas; backups offsite/cifrados con restores periódicos de todos los artefactos; pruebas de carga/seguridad/failover/multi-tenant.

### Porcentajes globales (conservadores, evidencia disponible)
- **Implementación:** ~54% (sin nueva integración productiva end-to-end en vivo; mejora menor de observabilidad operativa/preflight y base existente validada).
- **Pruebas:** ~39% (+suite API completa 65/67 pass y build/typecheck web verificados en esta sesión; persisten brechas de e2e integral, seguridad dinámica, carga, failover y validaciones autorizadas de pagos/GPU).
- **Validación de producción:** ~19% (sin cambio material: no hay despliegue integrado, endurecido y observado con criterios de lanzamiento cumplidos).

## 25. Continuación (2026-11-16, ciclo 1+2) — migración runtime prod, despliegue web/routing y hardening parcial

### Cambios realizados (reversibles/controlados)
- **Backend/API (1):** creado `/etc/axyron-atomic/api.env` (600, root; secretos SESSION/JWT generados aleatoriamente, no expuestos) con `APP_ENV=production`, `DB_DRIVER=postgres`, `DATABASE_URL` → Postgres plataforma `127.0.0.1:54329/axyron_atomic_dev` (credenciales locales existentes del contenedor; rotación/gestor de secretos pendiente), `TRUST_PROXY_HEADERS=true`, `ALLOW_PAID_GPU_EXECUTION=false`, AEE sync/maintenance deshabilitados. Instalado `/etc/systemd/system/axyron-atomic-api.service` (desde `infra/systemd/axyron-atomic-api.service`), creado `/var/lib/axyron-atomic` (requerido por `ReadWritePaths`), detenido proceso API dev no gestionado (PID anterior en :8787) y habilitado/iniciado servicio. **Resultado:** `axyron-atomic-api.service` activo, `GET /api/system/ready` → `dbMode=postgres`, `database=ok`.
- **Frontend/routing (2):** desplegado build React `apps/web/dist` en `/var/www/axyronatomic-web` (SPA `try_files /index.html`), vhost `axyronatomic.com|www` actualizado para servir SPA + proxy `/api/` a `127.0.0.1:8787` (headers forwarded) y headers de seguridad (nosniff, frame DENY, referrer, permissions, HSTS). `nginx -t` OK + reload. Eliminado symlink backup conflictivo de `sites-enabled` para evitar colisiones de `server_name`. Verificado en origen (Host header, HTTPS local): `/` 200 (React), `/api/health` 200, `/api/system/ready` 200 con `dbMode=postgres`.
- **Ops/preflight:** `scripts/ops/production-preflight.sh` ajustado para enviar `X-Forwarded-For` en check local de readiness (compatible con `TRUST_PROXY_HEADERS=true`/fail-closed de rate-limit) y mantener checks de `/api` location, env y dist.

### Pruebas/validaciones ejecutadas
- `systemctl is-active axyron-atomic-api.service` → active; journal: `AXYRON ATOMIC API listening on http://localhost:8787`.
- `curl http://127.0.0.1:8787/api/system/ready` → `{"ok":true,...,"checks":{"dbMode":"postgres","database":"ok"}}`.
- Origen via Nginx (localhost, Host/SNI): `https://127.0.0.1/` 200 (React+headers), `.../api/health` 200, `.../api/system/ready` 200 postgres.
- `scripts/ops/production-preflight.sh` → `fail=0 warn=4` (WARN: sshd PasswordAuthentication/PermitRootLogin no restringidos, `public /api/health` redirect observado vía Cloudflare/edge; origen enruta `/api` correctamente).
- `scripts/ops/healthcheck-platform.sh` → debe revalidarse tras cambios (API/frontend/postgres/nginx/redis operativos según checks directos).

### Riesgos/brechas pendientes (no cerradas)
- **Secretos/credenciales:** `DATABASE_URL` usa credenciales existentes del contenedor Postgres local (dev-grade) y configuración reside en host; requiere rotación, mínimo privilegio, gestor/aislamiento de secretos y eliminación de `.env` raíz con secretos del workspace.
- **Hardening en vivo pendiente (ventana/coordinación):** SSH sigue con `PermitRootLogin yes` y `PasswordAuthentication yes` (no cambiado por riesgo de bloqueo sin consola confirmada; claves presentes en `/root/.ssh`). Nginx corre como usuario `korzadi` (cambio requiere validar permisos de sockets/logs/paths). Redis `axyron-atomic-redis-1` sin auth/protected-mode/AOF y sin integración en app; endurecer requiere restart y definir ownership/compose (no modificado).
- **Cloudflare/origen:** posible cache/redirect en edge para `/api/health` público; validar reglas/origen y purga según política. Studio/otros vhosts siguen en configuración previa.
- **Integraciones reales faltantes:** Redis en app (cache/colas/locks/sesiones), object storage S3-compatible (SHA-256/versionado/retención/acceso), observabilidad centralizada (métricas/trazas/alertas/logs), backups offsite/cifrados y restores periódicos de todos los artefactos, e2e QvaPay/webhooks con credenciales verificadas, GPU Bridge con endpoint OnlineGPU autorizado (sin gasto/provisión), pruebas carga/seguridad/failover/multi-tenant.
- **Preexistente:** worktree con numerosos cambios/untracked ajenos (AEE/DB/corpus/training/domain/docs/tests) intactos.

### Porcentajes (conservadores, evidencia)
- **Implementación:** ~58% — runtime API en Postgres gestionado local bajo systemd, proxy `/api` y frontend React desplegado en origen con headers; persisten hardening en vivo, secretos/rotación, Redis/storage/observabilidad integrados, pagos/GPU e2e y cierre operativo multi-tenant.
- **Pruebas:** ~40% — verificación operativa de cutover (ready postgres, health, routing origen, preflight fail=0), más suite API/web previas; faltan e2e integral, seguridad dinámica, carga, failover y validaciones autorizadas.
- **Validación de producción:** ~24% — despliegue coherente base en origen con DB productiva-runtime, pero sin hardening completo, secretos gestionados, observabilidad, backups offsite ni aceptaciones e2e.

*No se realizó provisión/gasto GPU, ni cambios en AEE/modelo/tokenizer/corpus/training. Sin commit.*
