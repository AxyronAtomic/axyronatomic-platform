# Estado de producción (auditoría 2026-11-30)

## Plataforma web y API

- Railway informa los servicios `@axyron/web`, `@axyron/admin`, `@axyron/api`, `@axyron/inference-agent` y Postgres como `online`, sin notificaciones críticas o advertencias en la última lectura.
- Los despliegues de web y admin del commit `ad07b003` figuran como `SUCCESS`.
- El commit `4868607e` del inference-agent también figura como `SUCCESS`.
- El API no necesitó un nuevo despliegue para ese commit porque el cambio solo afectó al worker.
- No se realizó una prueba de navegador ni una inferencia real completa durante esta auditoría. El estado `online` de Railway no demuestra por sí solo que el worker esté autenticado ni que una inferencia llegue al usuario.

## Inference-agent: credencial recuperada, inferencia pendiente

- El 2026-11-30 se escribió la variable `GPU_BRIDGE_WORKER_TOKEN` directamente en el servicio Railway `@axyron/inference-agent`, entorno `production`. El valor secreto no se guarda en Git ni en esta documentación.
- Railway inició el despliegue `578aee3e-9351-4aa8-938b-f18bbb8e010c` para el commit `672a8ff710b68aac5c2affc65e129b1d35cd7f40`; el estado consultado terminó en `SUCCESS`.
- El nuevo arranque registró el mismo `workerSessionId` configurado, y `POST /api/gpu-bridge/worker/runtime/preflight` devolvió `200`.
- El preflight informó gateway privado alcanzable, clave de API GPU configurada, función desplegada y secreto HF enlazado. La función registrada fue `6bc1ce42-3190-4b56-a86d-43101d7fa9b0`.
- Los logs HTTP del API registraron respuestas `200` repetidas en heartbeat y polling entre las 16:20:24 y las 16:22:55 UTC. Esto confirma autenticación y comunicación del worker durante esa ventana.
- El diagnóstico del SDK no expuso listado de ejecuciones (`run_list_not_exposed_by_sdk`) y no reportó ejecuciones GPU recientes en el preflight.
- **No se ha confirmado una generación real de texto, su devolución a una conversación del usuario ni la liquidación de créditos.** No declarar la inferencia end-to-end como completada.
- La credencial se compartió accidentalmente en una conversación. Tratarla como expuesta y planificar una nueva rotación segura después de terminar la validación funcional; nunca copiarla a Git o a documentación.

Siguiente paso: ejecutar una solicitud real desde una sesión autenticada de la plataforma, con un usuario de prueba autorizado y créditos suficientes; verificar job, salida persistida, mensaje del asistente y liquidación del ledger. No crear cargos de producción ni activar una prueba GPU pagada sin autorización explícita.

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
