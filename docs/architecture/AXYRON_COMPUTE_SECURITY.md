# AXYRON COMPUTE — Modelo de seguridad y privacidad

**Estado:** requisitos de diseño; no constituye una certificación ni evidencia de controles implementados.

## Activos y amenazas

Activos principales: credenciales de dispositivo, identidad de usuarios, prompts/contexto, artefactos de modelos, resultados, cuotas, recompensas y claves administrativas.

Amenazas consideradas:
- nodo malicioso que falsifica hardware, uptime, tokens o resultados;
- operador comunitario que inspecciona prompts en memoria;
- credenciales robadas, replay, secuestro de sesión o nodo revocado;
- ejecución de modelo/artefacto manipulado o runtime comprometido;
- jobs duplicados, leases antiguos y liquidación repetida;
- abuso de recompensas, Sybil accounts, colusión y granjas de nodos;
- agotamiento de cuotas, GPU, memoria, ancho de banda o almacenamiento;
- acceso administrativo indebido y filtración por logs.

## Identidad y ciclo de vida del nodo

- Registro explícito vinculado a una cuenta o entidad operadora verificable.
- Claves de dispositivo generadas y almacenadas localmente; el servidor conserva material público o verificadores, no la clave privada.
- Tokens/sesiones de corta duración, rotación, expiración, revocación y separación por dispositivo.
- TLS obligatorio, protección contra replay, nonce/request ID y binding de sesión.
- Heartbeats no equivalen a autorización: cada asignación valida estado, consentimiento, versión de agente y política.
- Revocar un nodo invalida nuevas asignaciones y sesiones; los jobs activos se cancelan o reconcilian de forma segura.

## Agente y aislamiento de ejecución

- Lista permitida de operaciones/protocolos tipados; prohibidos shell remoto, ejecución arbitraria y descarga/ejecución sin firma.
- Verificación de firma del agente, manifiesto, runtime y hash SHA-256 del modelo antes de cargarlo.
- Sandbox con usuario sin privilegios, filesystem temporal restringido, límites CPU/RAM/VRAM, red saliente denegada por defecto y timeouts.
- El agente debe poder pausarse/desconectarse localmente incluso si el Controller no está disponible.
- Actualizaciones firmadas, versionadas, con rollback seguro y sin autoelevar privilegios.
- Límites de temperatura/energía/uso configurables en el equipo local; el servidor no debe poder excederlos.

## Privacidad de inferencia

**Riesgo fundamental:** TLS protege el tráfico en tránsito, pero el operador del nodo puede inspeccionar los prompts y el contexto una vez descifrados para ejecutar la inferencia. Una firma de nodo o un contrato legal no elimina esa capacidad técnica.

Política:
- No enviar secretos, credenciales, datos personales sensibles ni contenido confidencial a nodos comunitarios por defecto.
- Clasificar trabajos según sensibilidad y confianza mínima requerida.
- Informar al usuario qué clase de nodo ejecutará el trabajo y obtener consentimiento cuando el nivel de exposición sea mayor.
- Permitir restringir ejecución a nodos AXYRON/de confianza o usar BYOK/local cuando sea compatible.
- Minimizar payload, retención, logs y resultados persistidos; aplicar borrado/retención documentados.
- No registrar prompts completos ni respuestas sensibles en logs de aplicación, telemetría o auditoría.
- No afirmar que el cifrado en tránsito ofrece confidencialidad frente al operador del nodo.

## Integridad y validación de resultados

La firma demuestra quién reportó un resultado, no que el resultado sea correcto. La verificación debe combinar:
- validación de esquema, límites, tokens y correspondencia con el job;
- canary tests y comprobaciones de consistencia;
- muestreo de resultados y ejecuciones redundantes selectivas;
- comparación de hashes, versiones y parámetros de modelo/runtime;
- reputación basada en evidencia histórica y penalización ante fraude;
- estado outcome_unknown y reconciliación cuando se pierde la conexión.

No se debe recompensar automáticamente una respuesta solo porque el agente la firmó.

## Scheduler y protección económica

- Reservar cuota de usuario antes de ejecutar y mantener idempotencia de extremo a extremo.
- Aplicar límites globales, por cuenta, plan, modelo, nodo y ventana temporal.
- Limitar tamaño de prompt/salida, concurrencia, retries y duración.
- Fencing tokens impiden que intentos antiguos informen resultados válidos.
- Resultados inciertos no liberan cuota ni crean una ejecución duplicada hasta reconciliar.
- Recompensas basadas en trabajo útil validado, no uptime o telemetría autodeclarada.
- Separar cuotas Free, recompensas Compute y ledger comercial NanoGPT.

## Administración y auditoría

- RBAC existente y mínimo privilegio para aprobar modelos, suspender nodos, cambiar políticas y revisar anomalías.
- MFA/reauthentication para operaciones administrativas de alto impacto cuando la plataforma lo soporte.
- Auditar actor, acción, objeto, razón, timestamp y resumen redactado de cambios.
- Nunca incluir claves, tokens, prompts o secretos en metadatos de auditoría.
- Revocación de credenciales, suspensión de nodos y desactivación de modelos deben ser operaciones idempotentes y trazables.

## Criterios de seguridad antes de producción

1. Threat model revisado y pruebas de abuso/replay/revocación.
2. Aislamiento real del runtime comprobado en Windows y Linux.
3. Verificación de firmas y hashes con casos de manipulación.
4. Pruebas de concurrencia, leases, fencing, retries e idempotencia.
5. Revisión de privacidad y consentimiento con interfaz clara.
6. Evidencia de validación de resultados y antifraude.
7. Revisión de licencias de cada modelo y artefacto.
8. Pruebas de carga, límites térmicos y consumo de recursos.
9. Alertas, métricas reales, auditoría y procedimiento de respuesta a incidentes.
10. Revisión independiente antes de habilitar nodos comunitarios a usuarios reales.

Ninguno de estos criterios se considera aprobado solo por la publicación de este documento.
