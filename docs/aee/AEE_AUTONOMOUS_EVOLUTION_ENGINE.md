# AXYRON ATOMIC — AUTONOMOUS EVOLUTION ENGINE (AEE)
**Integración incremental en `axyronatomic-platform` · FASE 0 diseño + FASE 1 Atomic Core (base)**

## Estado (honesto)
- **FASE 0:** diseño técnico basado en el repo real (`main @ ea9ff5b` en el momento de integración).
- **FASE 1:** `Atomic Core` base/minimal funcional local (coordinación, estado/registro auditable, policy gates, API admin, UI admin). **IMPLEMENTADO/PROBADO LOCALMENTE (dev SQLite/mocks)**. **NO VALIDADO EN SERVICIO REAL**.
- **FASE 2 base (este cambio, incremental):** `Memory Engine` base local versionado/auditable (`aee_memory_items`, SHA-256 content hash, namespace/kind/key/version, API admin/UI) + boundary **read-only** AEE↔GPU Bridge (`inspect_gpu_bridge_boundary`: workers/experiments/jobs/checkpoints existentes; **sin ejecución, sin control de workers, sin gasto GPU, sin duplicación**) + registry con `memory/training/experiment/recovery` marcados `base_local` (solo inspección/coordinación). **IMPLEMENTADO/PROBADO LOCALMENTE**. **NO VALIDADO EN SERVICIO REAL**, **sin vector DB/servicio externo real**, **sin entrenamiento/deploy/publicación reales**.
- **FASE 3–12:** no implementadas (Learning/Research/Optimization/Evaluation/Evolution avanzados; training/experiment execution real; recovery actions reales; promotion automation). Quedan planificadas e incrementales.

## Auditoría del repo real (base)
- Monorepo npm workspaces (`apps/*`, `packages/*`), Node >=20, TS strict (`tsconfig.base.json`).
- API: Hono (`apps/api`), Node dev + `worker.ts`; rutas montadas en `apps/api/src/app.ts` (`/api/auth,billing,chat,admin,/api/admin/gpu-bridge,/api/gpu-bridge/worker,/api/webhooks`). Auth admin: `requireAuth, requireAdmin` (`apps/api/src/middleware/auth.ts`).
- Web: Vite + React SPA (`apps/web`), rutas en `App.tsx`; panel admin en `pages/Admin.tsx` consumiendo APIs reales (`/api/admin/*`).
- DB dev: SQLite/better-sqlite3 + drizzle-orm + migrador aditivo `packages/db/src/{schema,migrator,client,ledger,index}.ts`. Runtime actual **no desplegable tal cual en Cloudflare Workers** (Node/SQLite/FS).
- GPU Bridge ya existe como subsistema separado `packages/gpu-bridge` (workers/sesiones, jobs/experimentos/checkpoints/autorizaciones/protocolo idempotente, control plane portable, Colab notebook scaffold). **AEE no duplica GPU Bridge**: integra Training/Experiment/Recovery mediante adaptadores/contratos.
- Inferencia comercial AXYRON ATOMIC 2 (`packages/gpu-orchestrator`, Modal/RunPod scaffolds) es subsistema separado; AEE **no ejecuta inferencia comercial** ni modifica modelo HF.
- No existe `AGENTS.md` en raíz del repo (fuera de node_modules). `/home/korzadi/Axyron-Atomic` no se modifica.

## Principios de integración
1. **No romper contratos existentes**: rutas/APIs actuales intactas; cambios aditivos.
2. **Separación de subsistemas**: comercial/inferencia ATOMIC 2 ≠ inferencia Modal/RunPod ≠ GPU Bridge ≠ AEE control/evolution.
3. **Atomic Core coordina, no entrena directamente**: delega ejecución de entrenamiento a GPU Bridge (adapter boundary) y nunca a paths comerciales de inferencia.
4. **Autonomía gobernada**: promoción/despliegue/publicación reales requieren gates explícitos; AEE **no se auto-modifica** (políticas/código/controles inmutables por defecto en runtime).
5. **Honestidad operativa**: toda UI/API debe etiquetar SIMULADO/LOCAL/PREPARADO/NO VALIDADO REAL; no reclamar benchmarks, sesiones GPU reales, publicaciones o despliegues no ejecutados.
6. **Portabilidad**: sin IPs/paths VPS fijos como autoridad; SQLite dev aceptado localmente; diseño compatible con futura migración PostgreSQL/Cloudflare sin reclamarla implementada.
7. **Seguridad**: admin-only, audit log, sin secretos en Git/logs, sin ejecución arbitraria, validación de payloads.

## Mapa de integración
| AEE componente | Integración real repo | Estado fase 1 |
|---|---|---|
| Atomic Core | `packages/aee` + tablas `aee_*` + `/api/admin/aee/*` + sección Admin | base funcional local |
| Memory Engine | futuro: eventos/audit + snapshots/versionado; reutilizar `audit_log` donde aplique | contrato/stub |
| Learning Engine | futuro: consume métricas/evaluaciones; sin aprendizaje autónomo real aquí | stub |
| Research Engine | futuro: ingesta/indexación controlada; sin crawling/publicación | stub |
| Optimization Engine | futuro: propuestas + policy gate; sin mutación automática de prod | stub |
| Training Engine | adapter a `@axyron/gpu-bridge` jobs/experiments/checkpoints; **sin entrenamiento real** | boundary declarada |
| Experiment Engine | coordina con `training_experiments/jobs` o AEE experiments; no duplicar control GPU | boundary declarada |
| Evaluation Engine | futuro: eval datasets/metrics/gates; sin benchmarks inventados | stub |
| Evolution Engine | futuro: versiones/candidatos/promoción; requiere policy+quality+compatibility gates | stub |
| Recovery Engine | integra señales GPU Bridge recovery/reconnect; sin acción infra real | stub |
| Control Panel | sección en `apps/web/src/pages/Admin.tsx` (APIs reales) | base |

## Modelo de datos aditivo (dev SQLite, FASE 1)
Tablas prefijo `aee_` para evitar colisiones:
- `aee_core_state`: singleton lógico de estado/coordinación (`id`, `mode`, `status`, `version`, `policy_profile`, `last_decision_at`, `meta_json`, timestamps).
- `aee_engine_runs`: ejecuciones/acciones coordinadas por Atomic Core (`engine`, `action`, `status`, `input_json`, `output_json`, `error`, `requested_by`, `policy_result`, `linked_gpu_bridge_job_id?`, timestamps).
- `aee_policy_decisions`: decisiones de gates (`subject_type/id`, `gate`, `result`, `reason`, `immutable`, `meta_json`, timestamps).
- `aee_events`: trazabilidad append-only de eventos AEE (`kind`, `severity`, `actor`, `entity_type/id`, `payload_json`, `created_at`).

No se alteran tablas GPU Bridge/comerciales existentes salvo adiciones seguras ya previstas por migrador. PostgreSQL/locking distribuido **no implementado/validado**.

## Atomic Core (FASE 1, comportamiento)
- Mantiene estado de coordinación (`mode`: `disabled|advisory|guarded`, default **disabled/guarded local**).
- Registra runs/eventos/decisiones con auditoría.
- Evalúa **policy gates** deterministas locales (immutable policy): `safety`, `integrity`, `budget`, `compatibility`, `quality`, `approval_required`. En dev: gates de acciones reales sensibles devuelven `blocked`/`approval_required` (ej. `real_training`, `real_deploy`, `real_publish`, `gpu_cost`).
- No ejecuta side effects reales de infraestructura/modelo. Acciones son registradas como `planned|blocked|simulated_local|completed_local` según gate.

## API admin (FASE 1, aditiva)
- `GET /api/admin/aee/summary` — estado, contadores, motores registrados (base), últimas runs/eventos/decisiones.
- `POST /api/admin/aee/core/state` — actualizar modo/perfil (admin, validado; no habilita acciones reales).
- `POST /api/admin/aee/core/actions` — solicitar acción coordinada; pasa policy gates; registra run/decision/evento; **no ejecuta entrenamiento/deploy/publish real**.

## UI admin (FASE 1)
Sección en panel admin existente: resumen AEE, estado, motores, últimas runs/decisiones, formulario de acción coordinada. Etiquetas explícitas: **LOCAL/NO VALIDADO REAL**, sin datos inventados.

## Gates de promoción autónoma (diseño, no automatización real)
Promoción automática futura solo si todos aplican: policy immutable, safety, quality mínima verificable, compatibility, integrity (hash/version lineage), budget aprobado, y ausencia de banderas de bloqueo. FASE 1 solo modela/evalúa gates; **no promueve ni publica**.

## Criterios de aceptación FASE 1
- Código funcional + typecheck/tests/build web pasan localmente.
- DB aditiva migra en SQLite dev.
- API admin AEE responde con datos reales del estado local (no inventados).
- UI admin muestra sección AEE conectada a API.
- Sin duplicación de GPU Bridge; sin inferencia/entrenamiento/deploy/publicación real.
- Secret scan del diff sin credenciales. Commit/push solo si validaciones pasan. Status reportado honestamente.
