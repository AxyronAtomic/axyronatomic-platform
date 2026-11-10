# PRODUCTION_MASTER_PLAN — AXYRON ATOMIC (hoja de ruta central y permanente)

**Repositorio:** `korzadi/axyronatomic-platform` · **Rama:** `main` · **Commit de referencia inicial Fase 6:** `ea9ff5bdb2ab46c716732e5d7ad19e74ca02d6e0` · **Estado actual:** `10a1ea6` + cambios locales de documentación/corrección menor TS · **Fecha revisión:** 2026-11-09

## Propósito
Llevar AXYRON ATOMIC a una plataforma cloud IA **segura, portable, comercial y preparada para producción**, sin declarar producción hasta cumplir gates reales. **Preparar ≠ desplegar.** No se ejecutan despliegues, conexiones reales, pagos, GPU, Colab, entrenamiento, DNS/puertos, migraciones productivas ni modificación del VPS sin autorización expresa.

## Principios innegociables
- VPS actual **temporal**; arquitectura portable fuera de él. No retirar VPS sin autorización.
- No perder funcionalidades/documentación existente. Cambios aditivos/correctivos trazables.
- Separar: SaaS/comercial, inferencia comercial, GPU Bridge de entrenamiento, AEE/evolución gobernada.
- Modelo nativo AXYRON ATOMIC: arquitectura/tokenizer/corpus/pesos propios, `init:"random"`, entrenamiento desde cero cuando se autorice. **No** inicializar desde Qwen/DeepSeek/ATOMIC 1.1. **No** presentar LoRA existente como modelo nativo. **Modelo nativo no entrenado.**
- Mocks/fixtures/simulaciones/local SQLite **no** cuentan como integración/validación real de servicio.
- Secrets nunca en repo/logs/UI; `.env` local gitignored.

## Inventario (resumen)
| Área | Estado real | Evidencia local |
|---|---|---|
| Frontend (Vite/React) | base funcional dev; páginas/rutas/admin/AEE | build web OK, test web OK |
| Backend API (Hono/Node) | funcional dev; rutas auth/billing/chat/admin/gpu-bridge/AEE/webhooks | typecheck OK, tests API OK |
| DB (SQLite dev + Drizzle/migrator aditivo) | dev/local; ~30 tablas migradas | db tests OK, migraciones locales ejecutables |
| Auth/sesiones/RBAC/ledger base | implementado parcial, probado local | tests/API/AEE/gpu-bridge; gaps prod documentados |
| QvaPay | contrato/código parcial; webhook HMAC/idempotencia básica; **sin pagos reales** | payments tests OK; firma/contrato oficial no confirmado en prod |
| Inferencia comercial (ATOMIC 2 LoRA) | scaffolds/orquestador; **no endpoint real autorizado/deploy/costos validados** | orchestrator tests OK; guards `ALLOW_PAID_GPU_EXECUTION=false` |
| GPU Bridge entrenamiento | hardening Fase 6 local (SHA-256/canonical/idempotencia lease+fencing, worker protocol, contratos); **sin Colab/GPU real** | gpu-bridge 25 tests OK, notebook JSON OK |
| AEE 0–12 base | coordinación/gates/memoria/eval/research/opt/proposals/versioning/promotion bloqueada/recovery local | AEE 10 tests OK; sin efectos reales |
| PostgreSQL | **draft/contrato, no adapter productivo, no conectado, no validado** | schema draft presente |
| Object Storage | **mock probado; S3-compatible placeholder sin credenciales/llamadas** | contratos/tests mock |
| Cloudflare | **no compatible declarado** (API depende Node/SQLite/FS/better-sqlite3) | `worker.ts` wrapper existe; edge-safe no validado |
| Modal/RunPod/HF real ops | scaffolds/config refs; **sin deploy/ejecución/costos reales** | — |
| Observabilidad/CI prod/seguridad operativa | **pendiente** | — |

## Fases, dependencias, responsables, criterios de aceptación

| Fase | Objetivo | Depende de | Responsable | Criterio de aceptación (no marcar done sin cumplir) | Ejecución externa |
|---|---|---|---|---|---|
| 6 (correctiva, local) | Idempotencia segura, canonical SHA-256, SECURITY.md recuperado, contratos PG/S3 claros | repo/ea9ff5b ref | OpenCode+revisión owner | typecheck/tests/build OK; sin FNV; lease/retention/owner fencing; docs honestas; sin claims reales | No |
| 7 PostgreSQL | Adapter real, repos, transacciones, migraciones versionadas, constraints/índices/FK, concurrencia, idempotencia distribuida, backups/restore plan, pruebas PG real aislado | 6 | OpenCode prepara; owner autoriza entorno/creds | pruebas PG real aislado pasan (concurrencia/idempotencia/recovery), migraciones reproducibles, sin migración productiva | Credenciales/entorno autorizado |
| 8 Object Storage | Adapter S3-compatible real, upload/download/multipart/resume, SHA-256/manifest/receipt, auth worker+job, cleanup incompletas, descargas verificables, signed URLs least privilege | 6,7 (metadatos/auditoría según diseño) | OpenCode prepara; owner autoriza proveedor/creds | pruebas integración autorizada no productiva; sin credenciales en repo; permisos mínimos | Proveedor/credenciales/presupuesto posible |
| 9 Arquitectura cloud portable | Split edge-compatible vs Node stateful; CF Pages/Workers donde aplique; API Node separada si necesario; secret manager/observabilidad/rate limit/backups | 7,8 diseño | OpenCode prepara; owner aprueba | bundle/imports edge-safe validados; sin SQLite/FS/better-sqlite3 en edge; staging plan aprobado | Decisiones/servicios/deploy aprobación |
| 10 GPU Bridge real-ready | Lifecycle completo, auth/rotación/revocación, heartbeat/poll/assign/authz/report/checkpoint/cancel/disconnect/recovery/transfer/resume; control plane HTTPS | 6,7,8,9 | OpenCode prepara; owner autoriza sesión real | validación en servicio real autorizado (sin entrenamiento masivo no aprobado) con evidencia; idempotencia/TLS/authz verificados | Sesión/infra autorizada |
| 11 Modelo nativo AXYRON ATOMIC | Diseño y viabilidad progresiva del objetivo final 250B y contexto 125K (memoria/hardware/coste/duración/entrenamiento distribuido y arquitectura long-context), pipeline `init=random` propio, checkpoints verificables, evaluación reproducible | 10 (infra entrenamiento) | Owner decide alcance/presupuesto; OpenCode prepara | plan técnico aprobado + dry-run autorizado; **no entrenamiento** hasta autorización; no claims de modelo entrenado | GPU/presupuesto/decisión |
| 12 Inferencia comercial | Adaptadores GPU, carga modelo privado, versión, streaming real, cancelación, colas, escalado, timeouts/reintentos, límites coste, métricas, protección endpoints | 9 + endpoint/modelo autorizado | OpenCode + owner/proveedores | pruebas reales autorizadas, límites de coste, sin endpoint público sin auth, separación de GPU Bridge entrenamiento | Proveedor/modelo/costos/deploy |
| 13 SaaS/pagos completo | Registro/verificación email/login/reset/sesiones/RBAC/cuenta/historial/chat/créditos/ledger/reservas/consumo/liberación/suscripciones/renovaciones/QvaPay/webhooks/idempotencia pagos/reembolsos/admin/auditoría | 7,9,12 según flujo | OpenCode + owner verificación contratos | contratos QvaPay verificados, reconciliación, pruebas no productivas autorizadas, sin pagos reales no aprobados | QvaPay/contratos/decisión |
| 14 Seguridad y calidad | Threat model, dep audit, secret scanning CI, rate limit distribuido, CSRF/cookies/sesiones, permisos/auditoría, carga/fallos/recuperación, backups restaurables, observabilidad/alertas, respuesta incidentes | transversal | OpenCode + owner/ops | gates de seguridad/calidad aprobados con evidencia; no secretos en CI/logs | Herramientas/servicios/decisión |
| 15 Lanzamiento | Dev/staging/prod, DNS/TLS/dominios, CI/CD, secretos, migraciones controladas, backups, observabilidad, aceptación, migración fuera VPS temporal, cutover gradual, rollback | 7–14 completas/validadas | Owner aprueba; equipo ejecuta | aceptación + rollback probado + aprobación explícita de deploy/migración | Autorización explícita, presupuesto, DNS/proveedores |

## Dependencias críticas
`6 → 7 → 8/9 → 10 → 11` (entrenamiento) y `7/9 → 12/13`; seguridad/observabilidad (14) transversal antes de 15.

## Bloqueantes globales actuales
- Sin PostgreSQL real validado / idempotencia distribuida probada en PG.
- Sin object storage real.
- API no edge-safe para Cloudflare Workers tal cual.
- Sin control plane HTTPS desplegado ni sesión Colab/GPU real validada.
- Sin endpoint inferencia comercial real autorizado/costes validados.
- Sin contratos QvaPay productivos completamente confirmados/pruebas reales autorizadas.
- Sin CI/CD productivo, observabilidad, backups restaurables validados, threat model formal completo.
- Modelo nativo no entrenado; decisión/presupuesto/hardware pendientes.

## Condición para declarar “listo para producción”
Solo cuando **todos** los gates en `docs/PRODUCTION_GATES.md` estén en PASS con evidencia real (servicio desplegado autorizado, pruebas de integración/recuperación/seguridad, observabilidad, backups, rollback, aprobaciones del propietario). Hasta entonces: **no producción**.


## Destino canónico Hugging Face del modelo nativo — 2026-11-10

- **Nombre visible oficial:** `AXYRON ATOMIC — Autonomous Evolution Engine` (no sustituirlo por el identificador técnico).
- **Organización:** `AxyronAtomic`.
- **Repositorio creado por el propietario:** https://huggingface.co/AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine
- **GitHub `korzadi/axyronatomic-platform`** conserva el código, la arquitectura, los pipelines, las herramientas, las pruebas y la documentación. **Hugging Face** es el destino de distribución de artefactos del modelo.
- Artefactos previstos: pesos aprobados, tokenizer, configuración, model card, metadatos de versión/linaje, checkpoints seleccionados y resultados de evaluación.
- La creación del repositorio no acredita privacidad, permisos, licencia aplicada ni publicación de pesos; esos puntos deben verificarse antes de cualquier release.
- No publicar pesos hasta que el modelo nativo esté terminado, entrenado, evaluado de forma reproducible y auditado, con autorización expresa del propietario.
- El modelo nativo mantiene `init=random` y componentes propios; no se inicializa desde Qwen, DeepSeek ni ATOMIC 1.1.
- La licencia propietaria AXYRON ATOMIC es una decisión propuesta, pendiente de texto contractual definitivo y revisión; no etiquetar el repositorio como si ya existiera una licencia legal aprobada.
- Esta publicación se vincula al trabajo de modelo nativo y AEE, y a un gate de release específico. La publicación de artefactos es posterior a los gates de entrenamiento y evaluación, no una tarea de la creación inicial del repositorio.


## Actualización de ejecución — Fase 11 (2026-11-10)

- Rama de trabajo exclusiva: `phase/11-native-model`; base sincronizada con `master` en `d28e3bb188f585d468709d51e50c12595029a250`.
- Identidad canónica: `AXYRON ATOMIC — Autonomous Evolution Engine`; HF `AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine`.
- Contrato técnico explícito `init=random`; arquitectura Transformer, tokenizer, trainer, checkpoints, evaluación y corpus propios. Sin Qwen/DeepSeek/ATOMIC 1.1 como base, profesor, corpus, destilación o dependencia.
- El informe M0–M10 está en `docs/model-native/PHASE11_EXECUTION_REPORT_2026-11-10.md`.
- Análisis histórico del preset intermedio 10B: 10,39B parámetros; suelo AdamW FP32 154,84 GiB; suelo mixed precision del trainer actual 174,20 GiB; T4 16 GB no viable para ese preset con el trainer actual. Este cálculo no valida 250B: entrenamiento distribuido, sharding, offload, throughput y coste para 250B siguen sin implementarse ni medirse.
- No se inicia entrenamiento real, GPU/Colab, gasto ni publicación. El merge queda condicionado a CI actualizado y auditoría del diff. Fase 10 integrada en `master` solo demuestra infraestructura de software local, no GPU Bridge real.
