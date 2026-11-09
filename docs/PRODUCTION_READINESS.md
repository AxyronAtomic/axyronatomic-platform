# PRODUCTION_READINESS — AXYRON ATOMIC PLATFORM / GPU BRIDGE

**Repo:** `korzadi/axyronatomic-platform` (`main`, separado de modelo HF). **Dominio oficial:** `https://axyronatomic.com`.  
**Fecha:** 2026-11-09. **Sin despliegues, sin GPU jobs reales, sin pagos reales, sin migraciones productivas, sin modificación de otros proyectos VPS.**

## Leyenda estricta
- **IMPLEMENTADO**: código/config presente.
- **PROBADO LOCALMENTE**: verificado por typecheck/tests/build/mocks locales.
- **VALIDADO EN SERVICIO REAL**: confirmado en servicio/proveedor real con autorización.
- **PENDIENTE**: falta implementación, autorización, proveedor, o validación real.

## Resumen
| Área | IMPLEMENTADO | PROBADO LOCALMENTE | VALIDADO EN SERVICIO REAL |
|---|---:|---:|---:|
| Plataforma SaaS base (auth/RBAC/chat honest/ledger/admin) | Sí | Sí | No |
| QvaPay (paths/docs, webhook HMAC/idempotencia parcial) | Parcial | Parcial | No |
| Inferencia comercial AXYRON ATOMIC 2 (Modal/RunPod adapters/scaffold) | Sí (scaffold) | Gates/tests | No (sin deploy/run) |
| GPU Bridge control/worker/storage/transport portable (Phase 3) | Sí (base hardening) | Sí (mocks/simulados) | No (sin Colab real) |
| Cloudflare/Neon/Modal prod config | Plantillas | N/A | No |
| Migración fuera del VPS | Documentada | N/A | No |

## GPU Bridge — estado detallado
| Componente | IMPLEMENTADO | PROBADO LOCALMENTE | VALIDADO EN SERVICIO REAL | Pendiente |
|---|---|---|---|---|
| Auth worker (token hash, expiración, revocación, admin RBAC) | Sí | Sí | No | KMS/secret manager, rotación operativa real |
| Autorización por job (workerSessionId/jobId/acciones/TTL/revocación inmediata) | Sí | Sí | No | Store distribuido en prod |
| Protocolo `axyron.gpu-bridge.v1` (schema, frescura, replay nonce/request, acciones permitidas) | Sí | Sí | No | Replay store distribuido/TTL en edge |
| Endpoints worker HTTP saliente (poll/heartbeat/report) | Sí | Sí (simulado con `app.request`) | No | Control plane desplegado+TLS+worker real |
| Cliente HTTP worker portable (fetch, timeout, reintentos, idempotency key) | Sí | Sí (fetch mock) | No | Prueba contra control plane real |
| Almacenamiento portable (`ObjectStore`, memoria, adapter FS dev) | Sí | Sí | No | Adapter cloud S3-compatible/otro en prod |
| Transfer/checkpoints (SHA-256, manifiesto, partes reanudables, verificación, receipt) | Sí (helpers/base) | Sí | No | Upload multipart real, confirmación, reanudación real |
| Colab notebook (detección, auth env, poll/report, validación `init=random`, placeholders checkpoint) | Sí (scaffold) | No ejecución real | No | Sesión Colab/GPU autorizada real |
| Entrenamiento nativo (`init=random`, config reproducible) | Config/validación | Sí | No | Ejecución real, datasets reales, evaluación, recursos validados |
| Portabilidad fuera VPS / migración | Sí (diseño+docs) | Parcial | No | Ejecución migración autorizada |

## Bloqueos reales para “producción” GPU Bridge
1. **Sesión real autorizada**: Colab/GPU worker conectado al control plane desplegado; validar poll/heartbeat/report/checkpoint/reconexión.
2. **Control plane desplegado**: URL HTTPS portable, TLS, DB persistente productiva, rate limits, observabilidad sin secretos.
3. **Storage cloud real**: adapter object storage (checkpoints/manifiestos), multipart/resume real, verificación y retención.
4. **Seguridad operativa**: KMS, rotación tokens, replay/idempotencia distribuida, límites payload/frecuencia por worker.
5. **Entrenamiento real**: solo con autorización explícita, dataset/corpus validado, recursos medidos; T4 16GB insuficiente para afirmar entrenamiento completo 10B+ sin estrategia validada.
6. **Migración VPS -> cloud**: documentada, no ejecutada; requiere aprobación y plan de integridad.

## Comprobaciones locales (última ejecución Phase 3)
- `npm run typecheck` — OK
- `npm run test` — OK (workspaces; incluye gpu-bridge phase1/2/3 + API worker protocol)
- `npm run build -w @axyron/web` — OK
- Secret scan staged diff — OK (sin credenciales detectadas)

## No realizado
- Sin despliegue, sin GPU real, sin entrenamientos, sin créditos/pagos, sin proveedores contratados, sin migración, sin cambios en otros proyectos VPS/servicios/contenedores, sin abrir puertos admin, sin modificar repo HF del modelo.
