# CHANGELOG

## 2026-11-09
- FASE 0 (parcial): auditoría de entorno VPS y separación de repositorios confirmada.
- Scaffold inicial: `.gitignore`, `.env.example`, documentación base y reporte FASE 0.
- Repositorio remoto privado creado/autorizado: `korzadi/axyronatomic-platform` (push confirmado).

## 2026-11-09 (FASE 1 inicial)
- Monorepo TypeScript (workspaces): `apps/api` (Hono), `apps/web` (Vite+React), `packages/shared`.
- API dev: `/api/health`, `/api/inference/status` (pendiente, sin simulación).
- UI inicial con rutas previstas y estado de integración honesto.
- Pruebas unit/smoke + typecheck en verde (local).
