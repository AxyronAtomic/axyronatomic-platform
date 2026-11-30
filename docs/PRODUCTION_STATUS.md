# Estado de producción (auditoría 2026-11-30)

## Plataforma web y API

- Los servicios de producción están desplegados en Railway. Esta nota registra los despliegues consultados el 2026-11-30; no sustituye una comprobación continua de disponibilidad.
- La API desplegó con estado `SUCCESS` el commit `d2b3168b2cbd2bb2aa7bf8674d4df4b65ee106ae`, que incorpora el diagnóstico de solo lectura del ciclo de reservas/liquidaciones de inferencia.
- Web y admin desplegaron con estado `SUCCESS` el commit `0de95f58734e028e3d075b3aa5ac1259a5680b47`.
- El panel de créditos consulta ahora el ledger global y el endpoint `/admin/credits/inference-reconciliation`; presenta reservas, consumos, liberaciones, trabajos con incidencias y entradas huérfanas. Los diagnósticos son de solo lectura y no corrigen ni modifican movimientos.
- La verificación realizada fue de despliegues y logs de Railway. No se ejecutaron pruebas automatizadas, pruebas de navegador ni cambios manuales en datos de producción.

## Inference-agent: autenticación y polling recuperados; inferencia real pendiente

- El 2026-11-30 se actualizó `GPU_BRIDGE_WORKER_TOKEN` directamente en el servicio Railway `@axyron/inference-agent`, entorno `production`. El secreto no se guarda en Git ni en esta documentación.
- El despliegue `578aee3e-9351-4aa8-938b-f18bbb8e010c`, commit `672a8ff710b68aac5c2affc65e129b1d35cd7f40`, terminó en `SUCCESS`.
- El preflight de arranque devolvió `200`: gateway privado alcanzable, clave GPU configurada, función desplegada y secreto HF enlazado. La función registrada fue `6bc1ce42-3190-4b56-a86d-43101d7fa9b0`.
- Los logs HTTP de la API muestran respuestas `200` repetidas en `/api/gpu-bridge/worker/heartbeat` y `/api/gpu-bridge/worker/inference/poll` desde las 16:20:24 hasta al menos las 16:27:27 UTC del 2026-11-30. Esto verifica que el worker autenticó y mantuvo comunicación durante ese intervalo.
- El SDK no expuso el listado de ejecuciones (`run_list_not_exposed_by_sdk`) y el preflight no reportó ejecuciones GPU recientes.
- **No se ha confirmado una generación real de texto, su devolución a una conversación del usuario ni la liquidación de créditos.** No declarar la inferencia end-to-end como completada.
- La credencial se compartió accidentalmente en una conversación y debe tratarse como expuesta. Hay que rotarla de nuevo de forma segura y comprobar el nuevo heartbeat; nunca copiarla a Git, documentación o mensajes.

Siguiente paso funcional: realizar una solicitud desde una sesión autenticada de la plataforma, con un usuario de prueba autorizado y créditos suficientes; verificar el job, la salida persistida, el mensaje del asistente y el ledger. No crear cargos de producción ni activar una inferencia GPU pagada sin autorización explícita.

## Seguridad y límites de verificación

- No se desactivó la autenticación.
- La conciliación de créditos y trabajos es de solo lectura. No se reconstruye el orden histórico por `created_at` como prueba del orden de commit en PostgreSQL.
- La configuración de cabeceras, bloqueo de rutas sensibles y aislamiento de host admin se ha auditado estáticamente en el código; esta actualización no equivale a una prueba externa de cada cabecera/ruta.
- No se ha verificado un checkout real, pagos reales, navegador móvil ni una conversación completa de usuario.

## Pendiente

- Rotar la credencial expuesta del worker y confirmar que el nuevo valor funciona sin compartirlo en el chat.
- Ejecutar una inferencia real autenticada y comprobar respuesta, persistencia, reserva/consumo/liberación de créditos.
- Diseñar renovación segura de credenciales antes de su vencimiento.
- Validar checkout, pagos y flujos completos de usuario antes de declarar la plataforma integrada al 100%.

## Chat e inferencia en segundo plano (2026-11-30)

- El backend rechaza ahora la cancelación directa de trabajos del worker `gpu.ai` con HTTP 409 (`worker_cancellation_not_supported`). No existe todavía un protocolo que detenga la ejecución remota y confirme su parada; liberar créditos antes de esa confirmación podría devolver créditos mientras el cómputo sigue activo. La misma protección está aplicada en SQLite y PostgreSQL.
- El panel de chat actualiza automáticamente el historial mientras hay trabajos activos y vuelve a cargar los mensajes persistidos cuando un trabajo seguido alcanza un estado terminal. Al confirmar el éxito, muestra el mensaje del asistente guardado en la conversación en vez de serializar el objeto JSON del trabajo.
- Para trabajos del worker `gpu.ai`, la interfaz no ofrece el botón de cancelación; conserva la consulta de estado. La cancelación se reabrirá cuando exista una señal de cancelación autenticada y una confirmación del worker.
- Commits: API `2c45b073` y `11ae2b7c`; web `6154310b`.
- Railway confirmó `SUCCESS` para API `2c45b073` y web `6154310b`. La corrección adicional `11ae2b7c` está pendiente de confirmación de despliegue en API.
- No se ejecutó una inferencia real autenticada ni se validó el ciclo completo de créditos. Este cambio mejora la seguridad del flujo y la actualización del chat, pero no prueba el proveedor GPU ni el resultado end-to-end.

## AXYRON-CYBER-CORE: OAuth PKCE y licencias (2026-11-30)

- La API de producción desplegó con estado `SUCCESS` el commit `6b7ec07ec2fd2639f9d09fcd2ac69c816f4d87f1`.
- Se corrigió el intercambio PKCE: `POST /api/core/oauth/token` no exige una sesión previa, porque el cliente nativo todavía no dispone de un bearer token al canjear el código.
- La excepción se limita a ese método y ruta. El middleware de autenticación sigue protegiendo las demás rutas de Core; el código de autorización continúa ligado al redirect URI y al PKCE challenge, tiene caducidad y se consume una sola vez.
- El cliente recibe una sesión de 24 horas tras el canje. La emisión de una licencia firmada Ed25519 sigue requiriendo una suscripción activa, una instalación registrada y la clave privada de producción configurada.
- El frontend mantiene la aprobación explícita del usuario y reanuda la solicitud pendiente tras el acceso por correo o OAuth externo.
- La base de datos contiene migraciones para entitlements, instalaciones y códigos OAuth PKCE.
- La inspección de nombres de variables de Railway confirma que existen `AXYRON_CORE_LICENSE_PRIVATE_KEY` y `AXYRON_CORE_LICENSE_KEY_ID`, pero no está configurada `AXYRON_CORE_LICENSE_RELEASE_READY`. Por diseño, producción mantiene bloqueada la activación de nuevos entitlements mientras falte esa habilitación explícita. No se leyó ni expuso ningún valor secreto.
- El repositorio del cliente contiene un cargador de claves públicas fijadas (`core/licensing/keyring.py`), pero no se encontró un archivo de claves públicas de producción en el árbol inspeccionado. Antes de habilitar ventas/entitlements hay que provisionar de forma íntegra la clave pública que corresponda al `kid` activo, verificar su huella y probar la validación local de una licencia.
- **No se ha validado todavía un flujo real desde el ejecutable local hasta la API**, ni la emisión/verificación de una licencia en un dispositivo real. Tampoco se ha confirmado que la clave pública correspondiente esté integrada y fijada en todas las versiones del cliente.
- Próxima validación necesaria: ejecutar el flujo con una cuenta de prueba y una suscripción Core activa, sin compartir contraseñas ni tokens; comprobar registro de dispositivo, canje PKCE, emisión de lease, verificación Ed25519 en cliente y revocación.
