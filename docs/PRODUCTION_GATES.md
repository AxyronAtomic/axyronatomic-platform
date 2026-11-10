# PRODUCTION_GATES — AXYRON ATOMIC

Ninguna fase se marca como terminada sin cumplir **todos** sus criterios. Estados permitidos: `NOT_STARTED`, `IN_PROGRESS`, `BLOCKED`, `PASS_LOCAL_ONLY`, `PASS_SERVICE_REAL` (solo con evidencia). **Producción requiere PASS_SERVICE_REAL donde aplique + aprobaciones.**

| Gate | Criterio de aceptación | Evidencia mínima | Estado | Bloqueantes |
|---|---|---|---|---|
| G0 Repo hygiene | Sin secretos en repo, `.gitignore`, secret scan, commits trazables, sin borrado funcional no autorizado | git history, scans, revisión | PASS_LOCAL_ONLY | mantener en CI |
| G1 Core local quality | Typecheck, tests, builds, migraciones locales, notebook JSON válidos | salidas de CI/local | PASS_LOCAL_ONLY | ampliar cobertura e2e/carga |
| G2 GPU Bridge protocol (local) | SHA-256/canonical determinista, idempotencia lease+retention+fencing, authz/revocación, replay/conflicto/recovery probados local | gpu-bridge tests 25/25 | PASS_LOCAL_ONLY | **no** distribuido real |
| G3 PostgreSQL real | Adapter transaccional, migraciones versionadas, constraints/FK/índices, claim atómico/`SKIP LOCKED` o equivalente, concurrencia/idempotencia distribuidas probadas, backups/restore | pruebas PG real aislado + runbook | NOT_STARTED | credenciales/entorno autorizado |
| G4 Object storage real | S3-compatible real con auth least privilege, multipart/resume, SHA-256/manifest/receipt, cleanup, signed URLs si aplica, pruebas integración | pruebas proveedor autorizado no prod | NOT_STARTED | proveedor/credenciales |
| G5 Runtime cloud compatible | Edge/Node split validado; sin SQLite nativo/FS persistente en edge; bundle/imports y smoke tests | build/bundle + deploy staging autorizado | NOT_STARTED | refactor runtime |
| G6 Control plane GPU Bridge real | HTTPS/TLS desplegado, authn/authz/rotación/revocación, idempotencia observada, sin ejecución no autorizada | evidencia staging/servicio autorizado | NOT_STARTED | G3,G4,G5, autorización |
| G7 Colab/worker real (manual, seguro) | Sesión autorizada, hardware detectado, heartbeat/poll/report/checkpoint seguros; sin entrenamiento masivo no aprobado | logs/evidencia controlada | NOT_STARTED | G6 + autorización owner |
| G8 Modelo nativo | `init=random` propio, tokenizer/corpus/pesos propios, checkpoints verificables, evaluación reproducible; sin claims falsos | artefactos y métricas verificables | NOT_STARTED | G7, presupuesto, decisión |
| G9 Inferencia comercial real | Endpoint privado autorizado, versión modelo, streaming/cancelación/colas/timeouts/reintentos, límites coste, métricas, separación entrenamiento | pruebas reales autorizadas | NOT_STARTED | proveedor/modelo/coste/aprobación |
| G10 SaaS/pagos reales | Flujos auth completos, ledger/transacciones atómicas, QvaPay contratos/firma/webhooks/idempotencia/reconciliación verificados en pruebas autorizadas, RBAC/auditoría | evidencia no productiva/prod aprobada | NOT_STARTED | G3,G9 parcial, QvaPay verificación |
| G11 Seguridad/calidad operativa | Threat model, SAST/dep/secret CI, rate limit distribuido, CSRF/cookies, carga/fallos/recuperación, observabilidad/alertas, respuesta incidentes | reportes + runbooks | NOT_STARTED | herramientas/entorno |
| G12 Lanzamiento producción | Staging PASS, backups restaurables probados, DNS/TLS/CI/CD/secretos, migración controlada fuera VPS temporal, cutover/rollback ensayados, aceptación y aprobación explícita | checklist firmada + evidencia | NOT_STARTED | G3–G11 + autorización explícita |

## Regla de cierre
**“Listo para producción” = G12 PASS_SERVICE_REAL** (y todos los gates previos aplicables en PASS). Cualquier mock/local-only no satisface gates de servicio real.


## Gate adicional — Publicación controlada en Hugging Face

| Gate | Criterio de aceptación | Evidencia mínima | Estado | Bloqueantes |
|---|---|---|---|---|
| G13 Hugging Face model release | Publicación únicamente del modelo nativo terminado y aprobado en el repositorio canónico de `AxyronAtomic`; pesos/tokenizer/config/model card/versionado/linaje coherentes; licencia y permisos revisados; artefactos y evaluaciones reproducibles; autorización expresa del propietario | revisión de artefactos, hashes/manifiestos, model card, informe de evaluación/auditoría, comprobación de permisos/licencia y aprobación registrada | NOT_STARTED | modelo nativo no terminado/entrenado/evaluado; revisión legal/licencia; autorización de release |

**Destino canónico:** https://huggingface.co/AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine

La existencia del repositorio no satisface G13. No subir pesos, checkpoints experimentales ni datos sensibles antes de que el gate esté aprobado. El estado del repositorio (privado/público), los permisos y la licencia aplicada deben comprobarse directamente antes de publicar.


## Gate de preparación del modelo nativo — Fase 11

Estado actual: **IN_PROGRESS / PASS_LOCAL_ONLY parcial**. El código y los contratos pueden probarse localmente; no existe corpus productivo autorizado, medición GPU, entrenamiento real, evaluación independiente ni release. La meta final ahora es 250B parámetros con una ventana de contexto de 125.000 tokens (125K). El código experimental todavía no demuestra soporte real de 125K; requiere arquitectura posicional y atención eficiente, entrenamiento long-context y evaluación de recuperación/calidad en toda la ventana. El análisis histórico del preset intermedio 10,39B requiere estimaciones de 154,84 GiB de suelo FP32 AdamW y 174,20 GiB mixed precision antes de overhead adicional; T4 16 GB queda descartada para entrenamiento completo de ese preset con el trainer actual; estas cifras no son una estimación suficiente de 250B. Para 250B faltan diseño y validación de entrenamiento distribuido, sharding, comunicación entre nodos, offload y coste. Para avanzar a entrenamiento se requieren corpus con derechos verificados, CI limpio, hardware y almacenamiento autorizados, runbook de recuperación, métricas medidas y aprobación explícita. La publicación HF requiere además G13 y aprobación de release independiente. Ver `docs/model-native/PHASE11_EXECUTION_REPORT_2026-11-10.md`.
