# VPS Portability & Coupling Audit (Read-only) — 2026-11-16

**Estado:** `DOCUMENTADO (parcial)` — evidencia de inventario/código/config; no implica corrección ni migración ejecutada.

## 1. Acoplamientos de infraestructura (VPS actual)

### 1.1 Ejecución y procesos
- **API Node/Hono:** `axyron-atomic-api.service` (systemd, usuario `korzadi`, `WorkingDirectory=/home/korzadi/axyronatomic-platform/apps/api`, `ExecStart=node --import tsx src/node-server.ts`, `NODE_ENV=production`, `EnvironmentFile=-/etc/axyron-atomic/api.env`). `ReadWritePaths` incluye `/home/korzadi/.../apps/api/data`, `/home/korzadi/.../data`, `/var/lib/axyron-atomic`. Hardening parcial (NoNewPrivileges, ProtectSystem, etc.) pero acoplado a paths/host.
- **Base de datos:** PostgreSQL 16 cluster local (`postgresql@16-main.service`, puerto 5432, data dir `/var/lib/postgresql/16/main`). Bases: `axyron_test` (~46 MB, esquema AEE/app completo observado), `postgres`, templates. Migraciones/uso operativo real requieren validación separada.
- **Edge/proxy:** Nginx (`:80/:443`) con `proxy_pass` a `127.0.0.1:8787` (API) y `127.0.0.1:8070` en config endurecida; sitios adicionales en host (`ai`, `card.korzadi.com`, `korzadi`, `wallet.korzadi.com.conf`) → host compartido. Cloudflare Tunnel (`cloudflared.service`, 2026.11.0, puerto local 20241).
- **Sandbox/otros:** `axyron-sandbox-docker.service` (dockerd en 172.16.10.1:2376), timers healthcheck/pg-backup. Servicios colaterales no-Axyron activos (ollama 11434, code-server, php-fpm, bitcart, monarx 65529, etc.).
- **Puertos locales relevantes:** 22, 80/443, 5432, 8787 (node API), 5173 (node dev), 5050, 11434, 20241, 2376; varios procesos python locales.

### 1.2 Datos y almacenamiento
- `data/domain/` ~1.3G (snapshots 320M, staging 607M, approved* 145M+59M, corpus/reviews/vocab/backups menores) — persistente, no apto para Git; requiere inventario de hashes/manifiestos, clasificación y plan de migración/retención.
- `data/dev.sqlite` 940K, `data/test` 72K (no prod). `/var/backups/axyronatomic` 196K (restore no verificado en esta auditoría).
- `/etc/axyron-atomic/api.env` y `/var/lib/axyron-atomic` existen (contenido sensible no inspeccionado). `.env` raíz con claves por nombre relacionadas a pagos/flags (valores no registrados).
- No hay volúmenes Docker activos; `docker-compose.dev.yml` define Postgres dev local (54329, volumen nombrado) — no producción.

### 1.3 Riesgos de acoplamiento
- Paths absolutos/`/home/korzadi` y `127.0.0.1` en servicios, scripts y algunas validaciones/runtimes (ver sección 2) dificultan portabilidad.
- Dependencia implícita de systemd, Nginx, Cloudflare Tunnel, cluster PG local y filesystem host para datos/backups/secretos.
- Host multi-tenant de servicios incrementa riesgo de cambios colaterales y complica retiro aislado.

## 2. Hallazgos de portabilidad en código/config (evidencia)

### 2.1 Referencias localhost/paths (uso mixto: válido en dev/seguridad, revisar por entorno)
- `apps/api/src/node-server.ts:32`, `edge-app.ts`, `lib/production-config.ts` — localhost/127.0.0.1 permitidos en contextos controlados/HTTPS checks.
- `packages/gpu-bridge/src/{communication/protocol.ts,transport/http-worker-client.ts,storage/*}` — excepciones localhost/dev para HTTPS/sanitización (coherente con seguridad local, pero confirmar política por entorno).
- `packages/db/src/migrate-postgres.ts`, `scripts/run-postgres-integration-tests.mjs`, `tests/integration/*` — hosts locales/test permitidos (esperado para test/dev).
- **Acción:** no eliminar controles de seguridad; parametrizar por config/entorno y documentar contratos para runtime portable (Workers/edge/stateful externo) sin asumir host fijo.

### 2.2 Drift de providers / política GPU (no autorizado, requiere cleanup coherente)
**Política vigente corregida por el propietario (2026-11-18):** GPU.ai es el único proveedor GPU autorizado; el gasto está autorizado hasta los fondos realmente disponibles y no existe un límite acumulado fijo de USD 25; sin modelos/pesos third-party; sin entrenamiento/evaluación/publicación sin aprobación separada.

**Hallazgos (inventario, no opciones aprobadas):**
- `.env.example`: sección/comentarios `SPOT_API_KEY`/OnlineGPU.
- `infra/cloudflare/workers.env.example`: `MODAL_*`, `RUNPOD_*`.
- `packages/gpu-bridge/src/adapters/providers.ts`: exporta `onlinegpuAdapter` (además de `localAdapter`).
- `apps/api/src/lib/gpu.ts`, `apps/api/src/lib/gpu.test.ts`, `apps/api/src/app.ts`, `apps/api/src/openapi.ts` y múltiples tests/integración: referencias a `onlinegpu`/mensajería legacy.
- Docs/estado/evidencia históricos (`PROJECT_STATUS.md`, `API.md`, `CHANGELOG.md`, `GPU_PROVIDERS.md`, etc.) con menciones Modal/RunPod/OnlineGPU.

**Riesgo:** confusión operativa y potencial uso accidental de identificadores obsoletos. **Acción recomendada (ventana segura, con tests):** auditoría completa de referencias, unificación a `local` (dev/control) + contrato `gpu.ai` solo como destino futuro autorizado, actualización atómica de tipos/adapters/tests/examples/docs; no provisión/ejecución externa.

### 2.3 Runtime split API/Web
- API: Node server + entry Worker/edge (`apps/api/src/{node-server,worker,edge-app}.ts`, wrangler). No asumir que todo el backend corre en Workers (deps Node/estado).
- Web: Vite/React estático (`apps/web`, wrangler pages). Candidata a hosting estático; origen API debe ser configurable.

## 3. Clasificación preliminar de componentes

| Componente | Clase | Migración |
|---|---|---|
| Código fuente (`apps/`, `packages/`, `training/native/`, `scripts/`, `infra/` defs) | Versionado (Git) | Sincronizar; preservar WIP activo |
| Docs/evidencia versionada | Versionado | Sincronizar |
| `data/domain/*` (corpus/snapshots/approved/staging) | Datos persistentes | Backup+hash+restore verificado; storage portable cifrado |
| PostgreSQL (cluster/datos) | Datos persistentes + config servicio | Dump/export por DB, verificación integridad, restore aislado, secreto de conexión externo |
| `.env`, `/etc/axyron-atomic/api.env`, tokens/keys | Secretos/config | Nunca en Git; rotación/almacenamiento seguro; nombres inventariados |
| Nginx/cloudflared/systemd units instaladas | Config infraestructura host | Reemplazar por config portable (edge/CDN/managed proxy) o IaC, con paridad y autorización |
| `node_modules/`, caches, builds locales | Dependencias/temporales | Reproducibles; no migrar |
| Servicios colaterales (ollama/code-server/bitcart/php/monarx) | Fuera de alcance Axyron | No retirar; aislar plan si afectan retiro |

## 4. Dependencias externas / condiciones a verificar ($0 objetivo)
- **DB gestionada gratuita:** cuotas, pausas, conexiones, backups/export, extensiones, egress; alternativa local/on-demand si insuficiente.
- **Edge/Pages/Workers:** límites de requests/CPU/tiempo, compatibilidad Node, cold starts, sin overage automático.
- **Object storage:** límites GB/ops/egress, cifrado, export.
- **CI/CD (GitHub Actions):** minutos/storage/artifacts; deshabilitar jobs costosos ante riesgo.
- **DNS/dominio:** renovación y coste anual separados del cómputo mensual.
- **GPU.ai:** único proveedor; gasto autorizado hasta fondos realmente disponibles, sin tope acumulado fijo. El entrenamiento sigue bloqueado hasta su autorización independiente.
- **HF privado:** cuotas de storage/bandwidth; mantener checkpoints locales hasta verificación.

## 5. Próximos pasos (seguros, priorizados)
1. Inventariar PostgreSQL por DB/tablas/tamaños y método de export verificable (sin volcar datos sensibles); documentar checksums/manifiestos para `data/domain`.
2. Definir adaptadores/config por entorno (URLs, DB, storage, auth, flags) eliminando supuestos de host fijo sin romper seguridad.
3. Cleanup atómico de provider drift (tipos→adapters→API/tests→docs/ejemplos) con suite relevante en ventana segura.
4. Matriz de proveedores $0 con evidencia de cuotas/hard-stops y fallback local/cola.
5. Runbooks: backup/export, restore, verificación integridad, rollback, cutover y criterios de aceptación (autorización expresa antes de ejecutar migración/cutover/retiro).
