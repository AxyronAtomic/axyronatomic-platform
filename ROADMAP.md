# ROADMAP — AXYRON ATOMIC PLATFORM

Estado real. No se marca completado sin implementación y comprobaciones suficientes.

| Fase | Descripción | Estado | Notas |
|------|-------------|--------|-------|
| 0 | Auditoría del entorno y del modelo | **Parcial (bloqueada externamente)** | Entorno auditado; repos separados. HF AXYRON ATOMIC 2: 401 con token probado; falta token válido/permiso o export técnico. Ver `docs/MODEL_ACCESS_BLOCKER.md`. |
| 1 | Arquitectura, planificación y estructura del repo | **Base implementada** | Monorepo TS, paquetes modulares, docs. Falta CI/ADRs detallados. |
| 2 | Frontend y diseño visual | **Base implementada** | Rutas/vistas previstas, responsive básico, estado honesto. Falta pulido UX, i18n, streaming real. |
| 3 | Backend y API | **Base implementada** | Endpoints core dev/local. Falta hardening, OpenAPI, rate limit distribuido. |
| 4 | Base de datos y migraciones | **Base dev implementada** | SQLite local + esquema Drizzle/migrador. Falta migraciones Neon/Postgres productivas y transacciones completas. |
| 5 | Registro, autenticación y permisos | **Base implementada** | Registro/login/sesión/RBAC básico. Falta verificación email real, reset password, MFA opcional, hardening sesiones/cookies. |
| 6 | Suscripciones y sistema de créditos | **Base implementada** | Ledger y reserva/consumo/liberación con idempotencia. Falta separación fina suscripción/compra, renovaciones, ajustes admin UI completos. |
| 7 | Integración QvaPay en modo de pruebas | **Parcial** | Firma HMAC + webhook idempotente + intent placeholder. **Requiere docs oficiales actuales** para payload/firma/endpoints reales; sin pagos reales. |
| 8 | Orquestador GPU y adaptadores | **Base segura implementada** | Selección/bloqueos, ejecución pagada deshabilitada por defecto. Faltan adaptadores reales autorizados y métricas/cancelación real. |
| 9 | Integración privada con AXYRON ATOMIC 2 | **Bloqueada** | Sin acceso técnico verificado al modelo ni endpoint privado autorizado. No conectar sin credenciales/autorización. |
| 10 | Chat, historial y consumo | **Base implementada (sin inferencia real)** | Historial y flujo de créditos/job; respuesta honesta sin simulación. Falta streaming/cancelación real al integrar motor. |
| 11 | Panel administrativo | **Base implementada** | Summary protegido por rol admin. Falta CRUD completo, filtros, acciones auditadas. |
| 12 | Seguridad, auditoría y pruebas completas | **Parcial** | Tests dev OK; hardening y auditoría prod pendientes. |
| 13 | Documentación y preparación para producción | **Parcial** | Docs actualizadas; sin despliegue. Requiere decisiones/autorizaciones externas. |

## Bloqueantes externos (requieren acción del usuario)
- Token HF válido/permiso o export técnico verificable de `Korzadi/AXYRON-ATOMIC-2`.
- Verificación de docs/precios/compatibilidad oficiales: QvaPay, Cloudflare, Neon, proveedores GPU, Hugging Face privado.
- Credenciales/contratación/autorización para cualquier integración con coste o despliegue.

## Actualización 2026-11-09 (post-auditoría HF / credenciales QvaPay)
- **FASE 0:** HF `Korzadi/AXYRON-ATOMIC-2` ahora público y **auditado con datos verificables** (`docs/AXYRON_ATOMIC_2_AUDIT.md`). Hallazgo: **LoRA/PEFT sobre `Qwen/Qwen2.5-7B-Instruct`** (adapter safetensors ~161MB), tokenizer Qwen2 `model_max_length` 131072 (capacidad declarada; contexto efectivo no verificado), card con licencia/uso comercial incompletos. **No es 250B**. ATOMIC 1.1 no usado.
- **FASE 7:** credenciales QvaPay reales fueron compartidas por el usuario; **no se guardan en repo/commits**. Integración real requiere mapearlas a variables de entorno fuera del repo y verificar endpoints `/v2`/firmas/webhooks contra docs oficiales actuales; implementación actual sigue parcial/segura.
- **FASE 8/9:** siguen bloqueadas por falta de credenciales GPU y **endpoint privado autorizado** para inferencia real (ahora con requisitos técnicos mejor acotados: base 7B + LoRA, no 250B).

## Actualización 2026-11-09 (Modal)
- **FASE 8:** Modal adapter + orquestador actualizado (RunPod alternativo preservado). Ejecución real bloqueada hasta config/endpoints autorizados y `ALLOW_PAID_GPU_EXECUTION`/presupuesto aprobado.
- **FASE 9:** scaffold Modal de inferencia para AXYRON ATOMIC 2 (7B+LoRA verificado) listo para validación autorizada; **no desplegado**. Streaming SSE real pendiente de validación runtime vLLM autorizada.

## 2026-11-09 (GPU BRIDGE)
- **GPU Bridge (training infra, independiente): base implementada + probada local (mock/fixtures).** Incluye paquete, tablas DB, rutas admin, integración panel admin, artefacto histórico retirado scaffold, validación `init=random`, hashing/verificación checkpoint, recuperación por desconexión. **Sin conexión real a Colab/GPU autorizada validada, sin entrenamientos reales, sin despliegue, sin puertos admin abiertos.** Pendiente: sesión real autorizada, canal seguro control/transferencia, ejecución/reanudación real, hardening de transporte.
- **Fase 2 GPU Bridge (comunicación portable / preparación OnlineGPU): PROBADA LOCALMENTE (simulada).** Protocolo, replay/frescura, autorización por job, token revocable/expirable, transporte polling simulado, object-store portable, checkpoints verificables/reanudables (helpers), artefacto histórico retirado scaffold, UI con estados. **No validado en sesión real de OnlineGPU autorizada.** Migración fuera del VPS documentada, no ejecutada.

## 2026-11-09 (GPU Bridge Phase 3 hardening)
- **PROBADO LOCALMENTE (simulado/mocks):** authz por acción en report/complete/fail/checkpoint/cancel, revocación inmediata (worker/auth), TTL/IDs validados, rechazo cross-worker, replay, cliente HTTP worker (fetch mock retries/idempotency), adapters storage portable (mem+FS dev) con SHA/manifest/resume helper, artefacto histórico retirado Phase 3 scaffold, docs sincronizados.
- **PENDIENTE / NO VALIDADO REAL:** control plane desplegado accesible, OnlineGPU autorizado real, storage cloud multipart real, replay store distribuido, KMS, ejecución/reanudación/transferencia real, entrenamiento real autorizado.

## 2026-11-09 (GPU Bridge Phase 4 security/consistency)
- **IMPLEMENTADO/PROBADO LOCALMENTE:** `job.cancel` coherente, idempotencia durable con replay/conflicto de payload, HTTPS+redirect guards, validación estricta de acciones/IDs, transacciones SQLite dev en paths críticos, contratos mock cloud multipart, notebook alineado.
- **PENDIENTE:** PostgreSQL productivo/atomicidad multi-nodo, object storage cloud real, replay distribuido, OnlineGPU/control plane/transferencia reales validados, migración ejecutada.

## 2026-11-09 (GPU Bridge Phase 5 reliability/runtime separation)
- **IMPLEMENTADO/PROBADO LOCALMENTE:** idempotencia con hash canónico, `Idempotency-Key`↔`requestId`, leases de processing recuperables, conflicto payload distinto, fail sin processing permanente (best-effort), HTTPS/redirect-safe, contratos PostgreSQL/S3 skeleton, docs runtime separation.
- **PENDIENTE (requiere validación real):** PostgreSQL adapter+migraciones+concurrencia/idempotencia real, refactor API para Workers/Node split, object storage cloud real, Colab/control plane/transferencia reales.

## Phase 6 corrective hardening (local) — done with constraints
- [x] SHA-256 portable + canonicalización estricta determinista.
- [x] Idempotencia reforzada (lease/retention, fencing owner, replay/conflict, key policy, safe abandon, tests locales SQLite).
- [x] `SECURITY.md` recuperado y ampliado con matriz honesta.
- [x] Contratos PostgreSQL/object storage clarificados (draft/placeholder), docs/validaciones locales.
- [ ] Validación PostgreSQL real distribuida/migraciones productivas.
- [ ] Integración object storage real (autorizada).
- [ ] Runtime split Cloudflare/edge-safe comprobado.
- [ ] Sesión OnlineGPU real autorizada validada y entrenamiento controlado (fase posterior, con aprobación).

## Hoja de ruta maestra
Ver `docs/PRODUCTION_MASTER_PLAN.md`, `docs/PRODUCTION_GATES.md`, `docs/PROJECT_PROGRESS.md`, `docs/OWNER_ACTION_PLAN.md`. Las fases 7–15 requieren prerequisitos y, en varios casos, autorización/credenciales/presupuesto/deploy explícitos.


## Destino oficial del modelo nativo — 2026-11-10

**Nombre oficial e invariable:** `AxyronAtomic-v1.0-APEX-AEE`.

**Organización Hugging Face:** `AxyronAtomic`.

**Repositorio oficial de artefactos:** https://huggingface.co/AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE

El repositorio de Hugging Face ya fue creado por el propietario. Este es el destino canónico para los artefactos de distribución del modelo nativo. No crear un segundo repositorio ni cambiar el nombre visible del modelo por el slug técnico.

- **GitHub `korzadi/axyronatomic-platform`:** código de la plataforma, arquitectura, pipeline, herramientas, pruebas y documentación.
- **Hugging Face:** pesos finales aprobados, tokenizer, configuración, model card, metadatos, versiones/linaje, checkpoints seleccionados y evaluaciones publicables.
- **Estado actual:** repositorio de destino creado; no se afirma que sus permisos, privacidad, licencia o contenido hayan sido verificados por esta actualización documental.
- **Publicación:** no subir pesos ni checkpoints experimentales todavía. Requiere modelo terminado, entrenamiento verificable, evaluación reproducible, auditoría y autorización explícita del propietario.
- **Construcción nativa:** inicialización aleatoria `init=random`, arquitectura/tokenizer/pesos propios. No inicializar desde Qwen, DeepSeek ni ATOMIC 1.1.
- **Licencia:** propuesta propietaria AXYRON ATOMIC; documento legal definitivo, condiciones y metadatos Hugging Face pendientes de redacción/revisión. No declarar una licencia final mientras no exista el texto aprobado.

Relacionar este destino con la fase de modelo nativo, la fase de Autonomous Evolution Engine y los gates de empaquetado/publicación. La creación del repositorio no significa que el modelo esté entrenado, validado ni publicado.


## Actualización Fase 11 — 2026-11-10

La Fase 11 se trabaja en `phase/11-native-model`, sincronizada desde `master`. El informe M0–M10 y el cálculo de viabilidad 10B están en `docs/model-native/PHASE11_EXECUTION_REPORT_2026-11-10.md`. La base de software nativa incluye Transformer PyTorch, tokenizer byte-BPE, pipeline de corpus/manifiestos, trainer/checkpoints/evaluación y motores AEE gobernados. El objetivo final del modelo queda actualizado a 250B parámetros y 125.000 tokens de contexto (125K). La arquitectura de contexto largo aún debe diseñarse, implementarse y validarse; el límite de configuración no equivale a capacidad probada. El preset 10,39B citado en el informe es un análisis histórico/intermedio, no el objetivo final ni una prueba de viabilidad de 250B. Una T4 de 16 GB no permite entrenar ese preset con el trainer AdamW actual; 250B exige arquitectura distribuida, sharding/optimizer-state partitioning, offload y mediciones en hardware multi-GPU aún no implementados ni validados. Entrenamiento real, GPU/Colab y publicación de pesos permanecen desactivados y requieren autorizaciones separadas.


## Nueva línea de trabajo AEE — 30 trabajadores autónomos (2026-11-12)

**Prioridad: alta. Estado: dirección arquitectónica aprobada; auditoría e implementación pendientes.**

El AEE conservará sus diez motores especializados y añadirá una capa de ejecución con 30 trabajadores iniciales en diez equipos funcionales. Los trabajadores no son motores adicionales. Core Engine coordinará planificación, asignación, dependencias, concurrencia, supervisión y consolidación de resultados. Se contemplan memoria y comunicación controladas, evaluación cruzada, auditoría independiente y escalado dinámico sujeto a límites de CPU, RAM, GPU, tokens, concurrencia y presupuesto.

- **Primera tarea obligatoria:** completar auditoría arquitectónica y de seguridad del AEE, contratos, APIs, persistencia, eventos, motores y rutas reales de ejecución; construir matriz rol→capacidad/motor y análisis de brechas.
- **Regla:** no comenzar implementación de workers antes de completar y revisar la auditoría y los contratos de arquitectura.
- **Fases:** (1) auditoría; (2) contratos y arquitectura; (3) coordinación Core durable; (4) Runtime/Manager/Registry y tres trabajadores centrales; (5) otros nueve equipos/27 roles; (6) memoria y colaboración; (7) evaluación independiente; (8) escalado y distribución; (9) seguridad, resiliencia y aceptación.
- **Requisitos no negociables:** preservar motores/contratos; mínimo privilegio; autorizaciones explícitas; no autoaprobación ni autopromoción; no modificación directa de pesos, despliegue, publicación o acciones destructivas por workers; registro durable, idempotencia, leases/fencing, recuperación y límites de recursos.
- **Documento arquitectónico y criterios de aceptación:** `docs/model-native/AXYRON_AEE_30_WORKERS_ARCHITECTURE_PLAN.md`.
- **Estado actual honesto:** el registro contiene diez motores `base_local`; la auditoría AEE del 2026-11-12 identifica coordinación end-to-end incompleta y ausencia verificada de Worker Runtime/Manager/Registry, catálogo de 30 roles, scheduler DAG durable y escalado dinámico. Esta nueva línea es planificación, no implementación funcional.

## Addendum 2026-11-13 (preparación, sin ejecución sensible)
- [x] Investigación de 9 fuentes C con evidencia primaria registrada y priorización condicionada (0 aprobadas; autorización humana pendiente).
- [x] Hardening de preparación del tokenizer (manifest/hash/train-only/trazabilidad/bloqueo C-D/validation-test) + pruebas unitarias; tokenizer definitivo bloqueado hasta corpus aprobado.
- [x] Notebook oficial `notebooks/AXYRON_T4_DOMAIN_TRAINING_V1.ipynb` creado con celdas sensibles bloqueadas por defecto.
- [x] Docs OnlineGPU actualizadas (requisitos canónicos, estimaciones vs mediciones). Pendiente: autorización, corpus aprobado, tokenizer definitivo, medición/preflight real, provisión aprobada y ventana >= 2026-12-01.

## Addendum Fase 2 — 2026-11-13 (preparación corpus real, sin ejecución sensible)
- [x] 9 paquetes individuales de aprobación/decisión de fuentes C con separación legal/técnica/autorización owner.
- [x] Matriz comparativa y priorización por utilidad/viabilidad (4 especialidades).
- [x] Procedimientos de adquisición reproducible, inventarios y manifiestos preparados (sin incorporación de no aprobadas; sin aceptar términos gated).
- [x] Estructura definitiva de corpus (4 dominios, train/validation/test) y controles de integridad/dedup/leakage/hash/procedencia/licencia.
- [x] Integración de controles/manifiestos en notebook; ejecución bloqueada sin aprobaciones/autorizaciones/manifiesto/tokenizer/config/condiciones.
- [ ] Pendiente: decisiones/aprobaciones humanas, adquisición autorizada, corpus aprobado verificado, tokenizer definitivo train-only, medición hardware y autorizaciones de ejecución.
