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
- **Integración PostgreSQL**: `tests/integration/*.integration.test.ts` requiere `TEST_DATABASE_URL` aislada.

## CI

`.github/workflows/ci.yml` ejecuta typecheck, tests, build, guard de imports Edge y dry-run de Wrangler. `.github/workflows/security.yml` ejecuta Gitleaks, npm audit high/critical y SBOM.

## Pendiente

- Validación E2E con servicios externos autorizados (QvaPay real, PostgreSQL staging/prod, almacenamiento real).
- Pruebas de carga, pentest y drills de restore en entorno autorizado.
- Validación de inferencia con endpoint/modelo privado real; el modelo nativo se prueba en su repo privado.
