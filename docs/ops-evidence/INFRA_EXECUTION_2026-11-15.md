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
