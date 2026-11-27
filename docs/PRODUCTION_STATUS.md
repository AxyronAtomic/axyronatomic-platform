# Estado de producción (auditoría 2026-11-27)

## Verificado
- `https://axyronatomic.com/` 200; `https://api.axyronatomic.com/api/system/live` 200.
- CORS: la API devuelve `access-control-allow-origin: https://axyronatomic.com`; el bundle web apunta a `api.axyronatomic.com` (VITE_API_BASE en build).
- Servicios: Postgres, @axyron/api, @axyron/web en SUCCESS. Puertos: web 4173, API 8080. No se tocaron datos, volumen ni bucket.

## Bloqueado: @axyron/inference-agent (CRASHED)
Causa (logs): `Error: missing_gpu_bridge_base_url` — el worker exige variables que no existen en el servicio.
Variables requeridas (valores del propietario; no inventar):
- `GPU_BRIDGE_BASE_URL`
- `GPU_BRIDGE_WORKER_SESSION_ID`
- `GPU_BRIDGE_WORKER_TOKEN` (secreto)
- opcionales: `INFERENCE_RUNTIME_URL` (def. http://127.0.0.1:8090), `POLL_INTERVAL_MS`
Además requiere el runtime (workers/inference-runtime) y GPU.ai autorizado (ver OWNER_ACTION_REQUIRED.md). Hasta entonces el fallo es esperado y no afecta a web/API.

## Pendiente / no existente en el código
- No hay formulario de contacto ni endpoint; Resend se usa solo en `apps/api/src/lib/email.ts` (verificación/reset). No se enviaron correos de prueba. Falta decidir destinatario interno y textos legales/políticas (SimplePage ya no inventa contenido).
- i18n: el proyecto es solo español; no se añadió inglés.
- Páginas /chat, /credits, /account, /billing, /admin requieren sesión; marcadas noindex.

## Despliegue y rollback
- Deploy: merge a `main` → Railway construye @axyron/web (`vite preview`, 4173). Smoke: `curl -I https://axyronatomic.com/ /robots.txt /sitemap.xml` y `/api/system/live`.
- Rollback: en Railway, servicio @axyron/web → Deployments → Rollback al deployment previo (3ae1ef2d), o `git revert` del merge.
