# ARCHITECTURE — AXYRON ATOMIC PLATFORM (borrador vivo, FASE 0/1)

**Estado:** planificación inicial. Ningún proveedor/servicio se considera contratado. Precios/compatibilidad deben verificarse con documentación oficial actual antes de implementar/integrar.

## Objetivo
SaaS comercial (dominio oficial `https://axyronatomic.com`) con acceso **privado y autenticado** a AXYRON ATOMIC — Autonomous Evolution Engine, suscripciones/créditos, facturación (QvaPay candidato) y **ejecución GPU bajo demanda** (sin GPU permanente).

## Principios
- Frontend, backend, DB, auth, pagos, créditos, admin e inferencia como módulos separados.
- Modelo AXYRON ATOMIC — Autonomous Evolution Engine en repositorio/almacenamiento independiente; **nunca** mezclar pesos/código de modelo con este repo.
- Sin endpoints públicos de inferencia; toda inferencia requiere usuario autenticado/autorizado y créditos.
- GPU efímera: iniciar trabajo → ejecutar → registrar consumo → liquidar créditos → liberar recursos.

## Candidatos tecnológicos (a evaluar)
| Área | Candidato | Estado |
|------|-----------|--------|
| Repo/CI | GitHub (privado) | En uso para código plataforma (autorizado) |
| Frontend | Cloudflare Pages | Candidato, no contratado |
| API/edge | Cloudflare Workers | Candidato, no contratado |
| Async | Cloudflare Queues | Candidato, no contratado |
| DB | Neon PostgreSQL | Candidato, no contratado |
| Modelo privado | Hugging Face (repo privado) | Repositorio HF oficial `AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine` (privacidad, permisos y artefactos deben verificarse; no asumir pesos publicados) |
| GPU serverless | OnlineGPU | Proveedor elegido para el primer entrenamiento, pendiente de preflight, habilitación/cuenta y autorización de presupuesto |
| Pagos | QvaPay | Candidato inicial; verificar docs oficiales, webhooks, firma, idempotencia; renovaciones automáticas no asumidas |

## Rutas previstas
`/` `/register` `/login` `/chat` `/pricing` `/account` `/billing` `/credits` `/api` `/admin`

## Módulos planificados (pendientes de implementación)
1. **Web app** (UI, auth flows, chat, cuenta, billing UI)
2. **API** (auth, usuarios, planes, créditos/ledger, facturas, chat/jobs, admin)
3. **DB + migraciones** (transaccional, ledger inmutable de créditos)
4. **Pagos/QvaPay** (facturas, webhooks verificados, idempotencia, reconciliación; sin acreditar solo por redirect)
5. **Orquestador GPU** (auth+créditos → estimar → seleccionar proveedor compatible → reservar → job → resultado → liquidar → liberar; límites presupuesto/cancelación)
6. **Integración inferencia privada** (adaptador a endpoint autorizado; sin exponer credenciales/pesos)
7. **Admin/auditoría** (RBAC estricto, logs sin secretos)

## Decisiones abiertas (FASE 1)
- Stack concreto (p. ej. Workers+Hono/TS vs. alternativa) compatible con despliegue futuro y pruebas locales.
- Estrategia de sesiones/tokens, email provider, esquema de ledger y reservas de créditos.
- Verificación técnica del modelo nativo (requiere artefactos autorizados y ejecución de evaluación).


## Modelo fundacional nativo — Fase 11

La identidad oficial del modelo es **AXYRON ATOMIC — Autonomous Evolution Engine**. El identificador técnico de artefactos es `AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine`. El modelo se inicializa con `init=random`, arquitectura y tokenizer propios, y corpus/pesos propios. No puede depender de Qwen, DeepSeek ni ATOMIC 1.1 como base, profesor, corpus, destilación o inicialización. La implementación de entrenamiento vive en `training/native` y se mantiene separada del runtime SaaS. El AEE coordina Core, Memory, Learning, Research, Optimization, Training, Experiment, Evaluation, Evolution y Recovery con aprobaciones humanas; ningún motor puede iniciar entrenamiento ni promover/cambiar pesos por sí solo. Ver el [informe Fase 11](./docs/model-native/PHASE11_EXECUTION_REPORT_2026-11-10.md). La infraestructura debe seguir portable para futura salida del VPS.


## Proveedor de entrenamiento GPU

El proveedor elegido para el primer entrenamiento real es OnlineGPU. La primera integración será consola + SSH mediante la capa genérica de host remoto; la API no se considera habilitada ni integrada. No crear instancias ni incurrir en gastos hasta que exista preflight técnico aprobado y presupuesto máximo autorizado. Ver `GPU_PROVIDERS.md` y `docs/gpu-training-prep/GPU_TRAINING_RUNBOOK.md`.
