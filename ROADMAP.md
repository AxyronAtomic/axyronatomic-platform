# Roadmap vigente — AXYRON ATOMIC Platform

**Corte:** 2026-11-23  
**Repositorio:** `AxyronAtomic/axyronatomic-platform`  
**Fuente de estado:** [docs/PROJECT_PROGRESS.md](./docs/PROJECT_PROGRESS.md) y código del HEAD vigente.

Este roadmap describe exclusivamente la plataforma. El runtime nativo, corpus, tokenizer, entrenamiento y checkpoints se mantienen en el repositorio privado del modelo.

## Prioridad 1 — Inferencia durable y ledger

- Completar la matriz de concurrencia SQLite/PostgreSQL.
- Cubrir claim duplicado, worker crash, recovery, requeue, reclaim y fencing del worker antiguo.
- Cubrir cancelación concurrente con claim/recovery.
- Verificar settlement/release exactamente una vez, idempotencia de reportes y consistencia del ledger.
- Verificar retry budget, dead-letter y liberación de reservas.
- Ejecutar tests reales en SQLite y PostgreSQL aislado; no confundir mocks con integración.

**Criterio de salida:** todos los escenarios críticos pasan en ambos motores y se conserva evidencia reproducible asociada al commit.

## Prioridad 2 — Validación integral de plataforma

- Typecheck, tests de workspace y build en el mismo HEAD.
- Migraciones PostgreSQL desde una base aislada y pruebas concurrentes.
- E2E de API/web, auth, créditos, pagos e inferencia con servicios autorizados.
- Verificar OpenAPI frente a rutas reales.
- Corregir defectos encontrados antes de ampliar alcance.

**Criterio de salida:** ejecución identificable y verde, sin fallos ignorados ni resultados heredados de otro commit.

## Prioridad 3 — Seguridad y gobernanza

- Threat model y pruebas adversariales.
- Secret scanning, dependencia y SBOM.
- Aislamiento multiusuario, RBAC, límites, auditoría y revocación.
- Verificar que workers no puedan autoaprobar acciones ni ampliar permisos.

**Criterio de salida:** controles críticos probados y evidencia revisable.

## Prioridad 4 — Operaciones y recuperación

- Validar object storage real y readiness.
- Ejecutar backup/restore aislado y medir recuperación.
- Completar observabilidad, alertas, rollback y runbooks.
- Validar staging antes de cualquier cutover productivo.

**Criterio de salida:** drills reproducibles y gates operativos aprobados.

## Prioridad 5 — Comercial, legal y aceptación

- Verificar contrato vigente, firmas y conciliación QvaPay.
- Completar licencias, copyright, derechos de colaboradores y avisos de terceros.
- Completar matriz global de aceptación y obtener aprobación del propietario.

**Criterio de salida:** gates comerciales, legales y de aceptación aprobados.

## Restricciones permanentes

- No declarar producción por tener código, mocks o tests locales.
- No crear recursos pagados ni desplegar sin autorización específica.
- GPU.ai es el único proveedor autorizado para el primer entrenamiento del modelo; verificar fondos y cargos en vivo antes de provisionar.
- Entrenamiento, evaluación y publicación mantienen autorizaciones separadas.
- No duplicar activos del modelo nativo en el repositorio de plataforma.
- Mantener `main` y `master` idénticas, sin reescribir historial ni force-push.

## Progreso

Consultar la tabla única de [docs/PROJECT_PROGRESS.md](./docs/PROJECT_PROGRESS.md). No replicar porcentajes en este roadmap.
