# Testing

## Comandos

```bash
npm ci
npm run typecheck
npm run test
npm run build
```

## Cobertura actual

- **API**: rutas, auth, AEE, GPU Bridge, inferencia, webhooks, límites y configuración.
- **Web**: smoke/build con Vite/TypeScript.
- **Packages**: tests unitarios en `aee`, `aee-contracts`, `atomic-layers`, `db`, `gpu-bridge`, `gpu-orchestrator`, `payments`, `shared`.
- **Integración PostgreSQL aislada**: `POSTGRES_TEST_ADMIN_URL=postgresql://… node scripts/run-postgres-integration-tests.mjs --only=all` ejecuta suites DB/API/GPU contra bases temporales por archivo. Validación local 2026-11-26: PASS `277/277`. Sigue pendiente ejecución en PostgreSQL staging/prod autorizado y evidencia de CI remota.
- **Seguridad de dependencias**: `npm audit --audit-level=high` — 0 vulnerabilidades en la validación local 2026-11-26.

## CI

`.github/workflows/ci.yml` ejecuta typecheck, tests, build, guard de imports Edge y dry-run de Wrangler. `.github/workflows/security.yml` ejecuta Gitleaks, npm audit high/critical y SBOM.

## Pendiente

- Validación E2E con servicios externos autorizados (QvaPay real, PostgreSQL staging/prod, almacenamiento real).
- Pruebas de carga, pentest y drills de restore en entorno autorizado.
- Validación de inferencia con endpoint/modelo privado real; el modelo nativo se prueba en su repo privado.
