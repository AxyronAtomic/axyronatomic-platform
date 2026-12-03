# SECURITY — AXYRON ATOMIC PLATFORM

> Matriz honesta de estado. No declarar controles como productivos/validados en servicio real si solo existen en código local, mocks o dev SQLite.
> **Estados:** `implementado` (código), `probado_localmente` (tests/dev), `simulado/mock`, `pendiente`, `validado_servicio_real` (requiere evidencia en entorno desplegado/autorizado).

## 1) Plataforma SaaS (auth, usuarios, créditos, pagos, inferencia comercial)

| Control | Estado | Nota |
|---|---|---|
| `.gitignore`/`.env.example`; sin secretos en repo (diff scans usados) | implementado/probado_localmente | no garantiza ausencia histórica total; rotar secretos expuestos |
| Contraseñas hasheadas (bcryptjs) | implementado/probado_localmente (parcial) | política/verificación email/reset productivo pendiente |
| Sesiones: token aleatorio, hash SHA-256 persistente, expiración/revocación | implementado/probado_localmente | cookies/CSRF/rate limit distribuido según despliegue: pendiente |
| Rate limit básico de login por intentos fallidos | implementado local | distribuido/WAF productivo pendiente |
| Autorización backend `requireAuth`/`requireAdmin`; separación por `userId` (chat/billing) | implementado/probado_localmente | revisar cobertura total de endpoints |
| QvaPay webhook: secreto requerido, HMAC timing-safe, idempotencia básica; **no acreditar por redirect** | implementado/probado_localmente | contrato merchant/firma exacta según docs oficiales: pendiente confirmar; reconciliación productiva pendiente |
| Créditos ledger con idempotency keys, reserva insuficiente rechazada, liberación en fallo | implementado/probado_localmente | transacciones atómicas PostgreSQL/Neon productivo: pendiente |
| Inferencia comercial: **no conectada como servicio real autorizado**; chat no simula respuestas | implementado | endpoint/deploy/creds/costos reales requieren autorización |

## 2) GPU Bridge (entrenamiento/control plane, fase 6 hardening local)

| Control | Estado | Nota |
|---|---|---|
| RBAC admin en rutas admin GPU Bridge; separación worker token vs admin auth | implementado/probado_localmente | no validado en servicio real |
| Token de worker hasheado; expiración/revocación/rotación modeladas | implementado/probado_localmente | KMS/rotación operativa/almacenamiento productivo: pendiente |
| Authz por worker+job+acción+TTL; acciones permitidas explícitas | implementado/probado_localmente | validación real desplegada pendiente |
| Protocolo v1: IDs/timestamps/freshness/acciones (`job.cancel`); HTTPS obligatorio salvo localhost dev explícito; redirects bloqueados en cliente | implementado/probado_localmente | TLS/deploy real y comportamiento real de red no validados |
| Idempotencia durable (fase 6): SHA-256 portable sobre canonicalización determinista; `Idempotency-Key` política explícita y coherente con `requestId` (worker protocol); lease owner único (`owner_token`/fencing), `lease_expires_at` separado de retención `record_expires_at`; replay respuesta original; conflicto si misma clave+payload distinto; recuperación conservadora de lease expirado; no sobrescribir completadas; retención/cleanup independiente del lease | implementado/probado_localmente (SQLite/dev) | **NO validado distribuido real** (PostgreSQL multi-instancia, concurrencia real, particiones/red). Atomicidad completa authz+claim+mutación+respuesta en una transacción distribuida: **pendiente/PostgreSQL**. Diseñado modelo recuperable con fencing/leases; requiere adapter PG transaccional real |
| Solicitudes no autorizadas no deben envenenar clave reutilizable legítimamente | implementado/probado_localmente (ruta valida claim post-auth básica; errores permanentes no quedan processing) | revisar todos los paths ante auth tardía/edge cases |
| Checkpoints: SHA-256/manifest/parts/verificación modelados; S3-compatible solo contrato/esqueleto sin credenciales/llamadas | contrato/simulado/parcial | integración object storage real: **pendiente**; no afirmar implementada |
| Preflight GPU.ai read-only (`GET /api/admin/gpu-ai/preflight`): solo GET a rutas documentadas fijas, clave `GPUAI_API_KEY` solo servidor (nunca enviada a endpoints públicos), RBAC admin + auditoría, timeout, esquemas Zod, errores redactados | implementado/probado_localmente (fetch mock) | **sin llamada autenticada real validada** (G11 sigue pendiente); no crea/termina instancias ni gasta |
| Worker lifecycle (create/register/activate/auth/heartbeat/poll/assign/authorize/revoke/expire/reconnect/recovery) coherente en API/protocolo/notebook | implementado/probado_localmente/simulado | **sin sesión Colab/GPU real validada** |

## 3) AEE (Autonomous Evolution Engine, base local)

| Control | Estado | Nota |
|---|---|---|
| Admin-only APIs/UI; auditoría/eventos; policy gates inmutables bloquean/requieren aprobación para efectos reales (training/deploy/publish/promoción prod/gasto GPU/self-modify) | implementado/probado_localmente | no validado en servicio real; no habilita autonomía real en prod |
| Promoción a producción bloqueada por gates/diseño en base actual | implementado/probado_localmente | promoción real solo con aprobaciones + evidencia real + controles operativos |
| Integración GPU Bridge read-only (inspección) para training/experiment/recovery | implementado/probado_localmente | sin ejecución real |

## 4) Modelo nativo AXYRON ATOMIC (decisiones preservadas)
- `init: "random"` obligatorio en config nativa; tokenizer/arquitectura/corpus/pesos propios; entrenamiento desde cero cuando se autorice.
- **No** inicializar desde Qwen, DeepSeek ni ATOMIC 1.1. **No** mezclar inferencia comercial con GPU Bridge de entrenamiento.
- **No afirmar que el modelo nativo está entrenado.**

## 5) Observabilidad y trazabilidad (base local implementada)
- `x-request-id` aceptado (formato acotado) o generado por petición; propagado en cabeceras, errores middleware críticos y 404; permitido en CORS.
- Middleware de log estructurado JSON por petición (`api.request`: método, ruta, status, duración, requestId, actor autenticado si existe) sin cuerpos/credenciales.
- Manejador global de errores devuelve respuesta segura sin filtrar detalles internos; admin audit registra inicio/fin con requestId cuando aplica.
- Cabeceras defensivas API: `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, `Cache-Control: no-store`.
- Pendiente para producción: agregación central, métricas/alertas/SLO, retención, scrubbing/PII policy operativa y trazas distribuidas.

## 6) Pendiente obligatorio antes de producción
- Verificación email/reset password en flujo productivo validado, CSRF/cookies endurecidas según cliente, validación Zod completa en toda superficie, CORS restrictivo, rate limiting distribuido con identidad de cliente confiable, WAF/observabilidad centralizada sin PII/secrets.
- PostgreSQL/Neon real: transacciones atómicas, migraciones versionadas ejecutadas/validadas, `FOR UPDATE SKIP LOCKED`/locking distribuido, idempotencia distribuida, integridad referencial/auditoría productiva.
- Firma/contrato QvaPay oficial confirmado; reconciliación y pruebas autorizadas.
- Dependency audit/SAST/secret scanning CI; hardening admin; gestión de secretos (KMS/provider) y rotación operativa.
- Runtime split: eliminar/aislar dependencias Node (`better-sqlite3`, filesystem persistente, procesos largos) de rutas edge antes de declarar Cloudflare Workers compatible. `nodejs_compat` **no** resuelve SQLite nativo/FS persistente/procesos largos.
- Object storage real, control plane HTTPS desplegado, sesiones GPU autorizadas validadas, runbooks/rollback probados, legal/licencias.

## 6) Avisos
- 2026-11-09: credenciales QvaPay compartidas en conversación; **no escritas en repo ni commiteadas** según verificación de diffs. Tratar como expuestas y **rotar** cuando sea posible; cargar solo por gestor de secretos/entorno autorizado.
- No almacenar tokens HF en código ni en `.env` commiteado. Usar gestor de secretos autorizado fuera del repositorio cuando aplique.
- **Nunca** imprimir/loggear tokens, `.env`, headers secretos o payloads sensibles. VPS actual es temporal.
