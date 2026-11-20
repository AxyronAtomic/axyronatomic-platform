> **REGISTRO HISTÓRICO:** esta ficha describe la estructura inicial del 2026-11-09. La arquitectura vigente de plataforma está en `../ARCHITECTURE.md` y el progreso en `PROJECT_PROGRESS.md`. El runtime y la documentación específica del modelo nativo se mantienen en el repositorio privado separado `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.

# FASE 1 — Arquitectura y estructura (implementación inicial)

**Fecha:** 2026-11-09  
**Alcance:** estructura modular local (sin despliegue, sin costes, sin modificar Axyron-Atomic/servicios VPS).

## Stack elegido (desarrollo local, candidatos para despliegue futuro)
- **Monorepo npm workspaces** (`apps/*`, `packages/*`), Node 22.
- **TypeScript** estricto (`tsconfig.base.json`).
- **API:** Hono (`apps/api`) — portable a Cloudflare Workers (candidato) y ejecutable localmente con `@hono/node-server`. Inferencia: endpoint `/api/inference/status` devuelve estado **pendiente/honesto** (sin simulación).
- **Web:** Vite + React (`apps/web`) — candidato para Cloudflare Pages; UI inicial con identidad AXYRON ATOMIC y rutas previstas.
- **Shared:** constantes/tipos (`packages/shared`).
- **Pruebas:** `node:test` + `tsx` (unit/smoke por workspace). Typecheck: `tsc --noEmit`.

## Estructura
```
apps/api          # API HTTP (dev local), futura base Workers
apps/web          # UI (Vite/React)
packages/shared   # contratos/constantes compartidas
docs/             # auditorías/fases
```

## Pendiente (fases siguientes)
DB/migraciones (Neon candidato), auth real, ledger de créditos, QvaPay (docs oficiales, modo pruebas), orquestador GPU, integración privada AXYRON ATOMIC 2 (requiere acceso técnico verificado), admin, seguridad completa, CI/deploy (solo autorizados).
