# AXYRON ATOMIC — Plataforma

Repositorio de plataforma de AXYRON ATOMIC (SaaS, API, AEE compartido, persistencia, GPU Bridge, seguridad y operaciones). El modelo nativo vive en el repositorio privado `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.

## Estado actual

- **Rama:** `master`
- **Avance global estimado:** **52%** de implementación de plataforma (promedio simple de los dominios cuantificados en `docs/PROJECT_PROGRESS.md`; no certifica producción).
- **Ramas:** `main` y `master` están actualmente idénticas.
- **Validación local registrada (2026-11-21):** `npm run typecheck` PASS, `npm run test` PASS, `npm run build` PASS.
- **CI remoto del HEAD actual:** no verificado; GitHub no reporta estados/runs asociados en la revisión actual.
- **Hardening reciente:** producción ahora falla cerrada si no existe object storage S3-compatible durable configurado.
- **Producción:** no declarada. Faltan gates externos: staging/prod, PostgreSQL productivo validado, QvaPay real, inferencia privada real, observabilidad/restore/rollback certificados.
- **Progreso:** ver [docs/PROJECT_PROGRESS.md](./docs/PROJECT_PROGRESS.md). Porcentajes son estimaciones de implementación, no certificación.

## Estructura

| Ruta | Rol |
|---|---|
| `apps/api` | API Hono/Node, auth, admin, jobs, pagos, inferencia, AEE |
| `apps/web` | Web SaaS (Vite/React) |
| `packages/aee` | Motores AEE y orquestación compartida |
| `packages/aee-contracts` | Contratos AEE |
| `packages/atomic-layers` | Capas atómicas |
| `packages/db` | SQLite/PostgreSQL, migraciones, ledger |
| `packages/gpu-bridge` | Contratos/control plane GPU |
| `packages/gpu-orchestrator` | Orquestación GPU |
| `packages/payments` | Pagos/QvaPay |
| `packages/shared` | Tipos/utilidades compartidas |

## Desarrollo local

```bash
npm ci
npm run typecheck
npm run test
npm run build
npm run dev:api
npm run dev:web
```

SQLite es el default local. PostgreSQL requiere `DB_DRIVER=postgres` y `DATABASE_URL`/`TEST_DATABASE_URL` aislada; ver [docs/DEV_LAUNCH.md](./docs/DEV_LAUNCH.md).

## Decisiones vinculantes

- Trabajo en repo oficial, rama `master`.
- Modelo nativo propio, inicialización aleatoria; no usar pesos externos como sustituto.
- GPU primer entrenamiento: solo GPU.ai. Sin tope acumulado fijo de gasto; verificar fondos/cargos en vivo antes de provisionar.
- Entrenamiento, evaluación y publicación: autorizaciones separadas y explícitas.
- Hugging Face canónico privado: `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.
- No almacenar secretos en Git/logs. No declarar producción sin evidencia.

## Documentación

- [Roadmap](./ROADMAP.md)
- [Arquitectura](./ARCHITECTURE.md)
- [Progreso](./docs/PROJECT_PROGRESS.md)
- [Gates de producción](./docs/PRODUCTION_GATES.md)
- [Plan maestro](./docs/PRODUCTION_MASTER_PLAN.md)
- [Seguridad](./SECURITY.md)
- [Despliegue](./DEPLOYMENT.md)
- [API](./API.md)
- [Base de datos](./DATABASE.md)
- [Costes](./COSTS.md)
- [Índice docs](./docs/README.md)


### Object storage de producción

La API usa un provider explícito para object storage. En producción exige S3-compatible durable y, durante el arranque, verifica de forma read-only que el endpoint/bucket sea accesible. El endpoint `/api/ready` también incluye este estado para impedir que una instancia sin almacenamiento operativo se considere lista.


### PostgreSQL backup verification

El procedimiento operativo de backup/restore genera checksum SHA-256 y valida la legibilidad del dump con `pg_restore --list` antes de ejecutar un restore aislado. La certificación de RPO/RTO y backups productivos gestionados sigue pendiente.
