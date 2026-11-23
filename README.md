# AXYRON ATOMIC — Plataforma

Repositorio oficial de la plataforma SaaS: web, API, AEE compartido, persistencia, GPU Bridge, seguridad, pagos y operaciones.

El modelo nativo y sus activos específicos se mantienen exclusivamente en el repositorio privado **AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE**. Este repositorio conserva únicamente contratos y componentes compartidos de integración.

## Estado actual

- **Ramas oficiales:** `main` y `master`; deben permanecer idénticas.
- **Producción:** NO CERTIFICADA. La implementación parcial no equivale a disponibilidad productiva.
- **CI remoto:** no afirmar PASS sin un workflow run asociado al HEAD vigente.
- **Progreso:** consultar [docs/PROJECT_PROGRESS.md](./docs/PROJECT_PROGRESS.md). Las estimaciones no son certificaciones.
- **Prioridad activa:** validar el ciclo durable de inferencia (claim, recovery, reclaim, fencing, cancelación y ledger) en SQLite y PostgreSQL.

## Límites de repositorio

| Área | Ubicación |
|---|---|
| Web SaaS | `apps/web` |
| API y servicios | `apps/api` |
| AEE compartido | `packages/aee`, `packages/aee-contracts` |
| Persistencia y ledger | `packages/db` |
| GPU Bridge | `packages/gpu-bridge`, `packages/gpu-orchestrator` |
| Pagos y utilidades | `packages/payments`, `packages/shared` |
| Runtime, corpus, tokenizer, entrenamiento y checkpoints nativos | Repositorio privado del modelo |

## Desarrollo local

```bash
npm ci
npm run typecheck
npm run test
npm run build
npm run dev:api
npm run dev:web
```

PostgreSQL requiere configuración aislada/autorizada. SQLite se mantiene para desarrollo y pruebas; no sustituye validación PostgreSQL.

## Decisiones vigentes

- No incluir secretos, pesos, corpus, tokenizer ni checkpoints del modelo en este repositorio.
- GPU.ai es el único proveedor autorizado para el primer entrenamiento nativo. No existe un tope acumulado fijo de gasto; antes de provisionar deben verificarse fondos disponibles y todos los cargos.
- Entrenamiento, evaluación y publicación requieren autorizaciones independientes.
- No crear recursos de pago ni desplegar sin autorización específica.
- No declarar producción sin evidencia de todos los gates aplicables.
- Preservar historial Git; las limpiezas documentales no reescriben commits ni hacen force-push.

## Documentación principal

- [Índice documental](./docs/README.md)
- [Arquitectura](./ARCHITECTURE.md)
- [Roadmap vigente](./ROADMAP.md)
- [Estado y progreso](./docs/PROJECT_PROGRESS.md)
- [Gates de producción](./docs/PRODUCTION_GATES.md)
- [Plan maestro](./docs/PRODUCTION_MASTER_PLAN.md)
- [API](./API.md) · [Base de datos](./DATABASE.md) · [Testing](./TESTING.md)
- [Despliegue](./DEPLOYMENT.md) · [Seguridad](./SECURITY.md)
