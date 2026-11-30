# Estado de producción (auditoría 2026-11-30)

## Plataforma web y API

- Railway informa los servicios `@axyron/web`, `@axyron/admin`, `@axyron/api`, `@axyron/inference-agent` y Postgres como `online`, sin notificaciones críticas o advertencias en la última lectura.
- Los despliegues de web y admin del commit `ad07b003` figuran como `SUCCESS`.
- El commit `4868607e` del inference-agent también figura como `SUCCESS`.
- El API no necesitó un nuevo despliegue para ese commit porque el cambio solo afectó al worker.
- No se realizó una prueba de navegador ni una inferencia real completa durante esta auditoría. El estado `online` de Railway no demuestra por sí solo que el worker esté autenticado ni que una inferencia llegue al usuario.

## Bloqueo actual: credencial del inference-agent

Los logs de producción del 2026-11-30 muestran respuestas `401 worker_token_expired` en:
- `POST /api/gpu-bridge/worker/heartbeat`
- `POST /api/gpu-bridge/worker/inference/poll`
- `POST /api/gpu-bridge/worker/runtime/preflight`

El inference-agent tiene configuradas las variables requeridas por nombre:
- `GPU_BRIDGE_BASE_URL`
- `GPU_BRIDGE_WORKER_SESSION_ID`
- `GPU_BRIDGE_WORKER_TOKEN` (secreto)
- `INFERENCE_RUNTIME_URL`
- `AXYRON_RUNTIME_BEARER_TOKEN`

Railway devolvió los nombres de variables, pero ocultó sus valores; no se leyó ni se expuso ningún secreto.

### Mitigación desplegada

El commit `4868607e576cb3b6067870c1a24a72655c72cbd2` modifica `workers/inference-agent/src/index.ts` para detener el ciclo del agente ante errores de autenticación permanentes (`worker_token_expired`, `worker_unauthorized`, `worker_revoked`) en lugar de reintentar indefinidamente. Railway registró el despliegue como `SUCCESS`.

Esta mitigación reduce los reintentos inútiles; **no renueva la credencial ni restaura la inferencia**.

### Recuperación operativa requerida

1. Iniciar sesión como administrador en `https://admin.axyronatomic.com`.
2. Abrir **GPU Bridge** y localizar el worker cuyo ID coincide con `GPU_BRIDGE_WORKER_SESSION_ID` configurado en Railway.
3. Pulsar **Rotar token**. Esta acción invalida el token anterior y las autorizaciones de trabajos activas.
4. Copiar inmediatamente el valor de `workerTokenOnce` mostrado una sola vez en el panel. No compartirlo por chat, no guardarlo en Git y almacenarlo solo en un gestor seguro.
5. En Railway, abrir el servicio `@axyron/inference-agent` → **Variables** y reemplazar únicamente `GPU_BRIDGE_WORKER_TOKEN` por el token nuevo. Mantener el mismo `GPU_BRIDGE_WORKER_SESSION_ID` y `GPU_BRIDGE_BASE_URL`.
6. Aplicar los cambios y esperar a que el servicio vuelva a desplegarse.
7. Verificar en logs que el worker inicia sin errores de autenticación y que heartbeat y polling reciben respuestas satisfactorias. Reautorizar los trabajos que lo necesiten, porque la rotación revoca las autorizaciones activas.
8. Aceptar la recuperación solo después de completar una inferencia real de extremo a extremo.

La rotación del endpoint usa una vigencia predeterminada de 24 horas. Sigue pendiente diseñar y validar una política de renovación operativa antes de depender de este worker continuamente.

## Seguridad y límites de verificación

- No se desactivó la autenticación ni se modificaron credenciales a ciegas.
- No se ejecutaron pruebas manuales ni se modificaron datos de producción.
- El estado DNS/certificado de los dominios se verificó en una auditoría anterior; esta actualización no equivale a una nueva prueba HTTP de todos los dominios.
- Los logs recientes del API mostraron 4xx, principalmente asociados al token expirado, y no 5xx en la lectura de métricas. No interpretar esos 4xx como éxito funcional.

## Pendiente

- Rotar `GPU_BRIDGE_WORKER_TOKEN` y reiniciar el servicio desde el panel de Railway.
- Confirmar heartbeat, polling y una inferencia real end-to-end.
- Diseñar renovación segura de credenciales antes de que venza el próximo token.
- Completar validaciones de navegador, checkout, pagos y flujos de usuario antes de declarar producción completamente integrada.
