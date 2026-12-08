# ADR-009 — AXYRON COMPUTE: infraestructura distribuida de inferencia

- **Estado:** Accepted as target architecture; implementation in progress (3A/3B/4A)
- **Fecha:** 2026-12-05
- **Ámbito:** AXYRON ATOMIC Platform monorepo
- **Rama de referencia:** `main`
- **Producción:** este ADR no autoriza despliegues, cambios de infraestructura ni gasto de cómputo.

> Corte 3A/4A (2026-12-06): existen credenciales de worker, heartbeat/capacidades, read model administrativo y Model Registry fail-closed. Corte 3B (2026-12-06): existe cola `compute_jobs`, scheduler con leases/fencing, polling de worker, resultado/fallo, cancelación y reaper de leases expirados. Corte 4B (2026-12-07): existen manifiestos de artefacto verificados; el scheduler no asigna jobs sin un manifiesto verificado que coincida con el hash y tamaño del modelo, y el worker recibe ese manifiesto al reclamar. No existen firma criptográfica de artefactos, descarga/verificación en el agente, ejecución de modelos, distribución automática, cuotas Free conectadas ni frontend de usuario Compute. Ver `docs/compute/CAREER_3_PROGRESS.md` y `docs/compute/CAREER_4_PROGRESS.md`.
>
> Corte 6 (2026-12-07): existe el libro interno de **Compute Credits** (`compute_credit_accounts`, `compute_credit_rewards` y `compute_credit_ledger`) separado del ledger comercial; las recompensas solo se crean para jobs `succeeded`, el destinatario se fuerza al `owner_user_id` del nodo asignado (no lo elige el caller), con estados `pending`/`credited`/`rejected`/`reversed`, idempotencia por job y por asiento (`reward:<id>:credit`, `reward:<id>:reversal`), endpoints administrativos y endpoint de usuario limitado a su propia cuenta, bajo la flag fail-closed `AXYRON_COMPUTE_CREDITS_ENABLED=false`. Verificado: typecheck 3/3, prueba dirigida 7/7, suite API 214/216 con 0 fallos, migración `0064` en PostgreSQL real con `ROLLBACK`, CI GitHub Actions `48057550734` en verde y despliegue Railway en API/web/admin `SUCCESS`. Producción mantiene `AXYRON_COMPUTE_CREDITS_ENABLED=false`. Pendiente: activación comercial. Ver `docs/compute/CAREER_6_PROGRESS.md`.

## Contexto y objetivo

AXYRON ATOMIC necesita una ruta de inferencia compartida que pueda aprovechar nodos voluntarios y servidores autorizados para ofrecer capacidad Free sin convertir OpenRouter, NanoGPT u otro proveedor externo en dependencia obligatoria. El sistema también debe admitir BYOK y conservar el flujo Premium existente.

La auditoría del repositorio encontró componentes reutilizables de GPU Bridge (identidad de worker, sesiones, heartbeats, autorización, polling/reporting y controles de jobs), pero la persistencia de inference workers está acoplada a proveedores existentes, especialmente `gpu.ai`. El worker desplegado no equivale a un agente comunitario instalable para Windows/Linux, y el runtime nativo AXYRON existente no es un runtime genérico para modelos de terceros.

Por tanto, GPU Bridge es una base parcial de transporte/identidad, no una implementación ya disponible de una red comunitaria.

## Decisiones

### 1. Integración y dominios de facturación

AXYRON COMPUTE vivirá dentro del monorepo y del dominio de identidad, planes, administración y observabilidad de AXYRON ATOMIC. No se creará una plataforma paralela.

Los modos de acceso permanecen explícitos y aislados:

| Modo | Ejecución | Contabilidad |
|---|---|---|
| Free compartido | Nodos AXYRON, de usuarios voluntarios o comunitarios autorizados | Cuotas Free; sin débito del wallet comercial |
| BYOK | Credencial del propio usuario hacia el proveedor elegido y verificado | El usuario paga al proveedor; no se debita inferencia del wallet AXYRON |
| Premium | Flujo NanoGPT actual | Ledger comercial y reservas/liquidaciones actuales, sin duplicación |

Nunca se hará fallback silencioso entre Free, BYOK y Premium. Si no existe capacidad Free, se informa el estado y se ofrece espera o BYOK configurado. No se ejecuta un proveedor pagado automáticamente.

El plan Free sigue sin dar acceso a AXYRON-Cyber-Core. Los entitlements actuales de Cyber-Core no se modifican.

### 2. Tipos de nodos y consentimiento

Se distinguen tres clases:
- **COMMUNITY NODE:** operador externo que acepta los términos y controles de participación.
- **USER NODE:** usuario AXYRON que ofrece voluntariamente recursos de su propio equipo.
- **AXYRON NODE:** servidor propiedad de AXYRON o expresamente autorizado.

Cada instalación requiere consentimiento explícito, identidad de dispositivo revocable y asociación verificable a un operador. El usuario puede activar, pausar, limitar, programar, desconectar y desinstalar el agente. No se permite control oculto ni ejecución de comandos arbitrarios.

### 3. Node Agent

El agente será un cliente instalable para Windows y Linux, con diseño portable y actualizaciones firmadas. Debe:
- perfilar GPU, VRAM, CPU, RAM, sistema operativo, drivers y runtimes compatibles;
- mostrar y aplicar límites locales de uso, temperatura, horarios, energía y red;
- autenticarse con credenciales de dispositivo revocables;
- recibir únicamente trabajos autorizados y tipados;
- ejecutar el runtime/modelo aprobado en un entorno aislado;
- enviar heartbeat, métricas, estado y resultado firmado;
- soportar pausa, cancelación, desconexión y revocación.

El Controller no enviará shell commands, scripts arbitrarios ni binarios sin firma. El agente valida localmente la política y el manifiesto del trabajo antes de ejecutarlo.

### 4. Compute Controller, Scheduler y cola

Se introduce una cola lógica y persistencia independientes, denominadas provisionalmente `compute_jobs`, sin reutilizar `gpu_jobs` ni alterar su settlement actual.

El Scheduler seleccionará nodos según:
- clase de confianza y consentimiento vigente;
- modelo y versión presentes/cargables;
- VRAM, RAM, runtime, acelerador y compatibilidad;
- capacidad disponible, carga, temperatura y límites locales;
- latencia observada, rendimiento y fiabilidad;
- prioridad permitida por el plan y política de cuota.

El ciclo de trabajo contempla queued, assigned, accepted, running, succeeded, failed, cancelled, expired y outcome_unknown, con lease/fencing token, expiración, idempotencia, cancelación, timeout y reintentos acotados. Un resultado incierto no genera una segunda ejecución facturable sin reconciliación.

La primera versión ejecutará el modelo completo en un único nodo. Model sharding y ejecución multi-nodo quedan fuera del primer alcance.

### 5. Model Registry y runtimes

Cada modelo registrado tendrá como mínimo: ID, proveedor/origen, versión, hash SHA-256, tamaño, licencia, evidencia de permiso comercial, estado de revisión, capacidades, contexto/salida, formato, runtime y requisitos de hardware.

Solo se distribuirán modelos con licencia y términos revisados para el uso previsto. El estado del modelo será explícito (pending_review, approved, disabled, revoked). No se deducirá permiso comercial a partir de que un peso sea descargable.

Se evaluarán llama.cpp y vLLM por combinación de hardware/modelo; no se declara un runtime universal. El runtime nativo de AXYRON se mantiene separado hasta que exista un adaptador validado.

### 6. Cuotas Free y medición

Las cuotas tendrán ventanas diarias y mensuales UTC; se aplica el límite que se agote primero. Las políticas serán configurables por plan y modelo, con límites de requests/tokens ponderados por consumo real estimado, concurrencia, rate limit y topes globales.

Toda solicitud requiere reserva atómica antes de asignar el job. El settlement usa mediciones verificadas; fallos definitivos liberan la reserva; resultados inciertos permanecen reservados hasta reconciliación. Las cuotas no se fijarán con cifras arbitrarias antes de medir capacidad, coste operativo y rendimiento real.

El motor de cuotas de AI Model Engine ya existente debe adaptarse/reutilizarse donde sea correcto; no se crearán contadores paralelos sin justificación. Su estado actual es una base de servicio aún no conectada a inferencia Free. El ledger comercial NanoGPT queda fuera de este dominio.

### 7. Compute Credits y recompensas

Se define un libro separado, **AXYRON COMPUTE CREDITS**, inicialmente interno, no transferible y no convertible en dinero. Estados de recompensa: pending, credited, rejected y reversed, con motivo auditable e idempotencia.

La recompensa depende de capacidad útil y trabajos completados/verificados: modelo, hardware, tokens, duración, rendimiento, calidad, disponibilidad útil y fiabilidad. El uptime aislado no genera recompensa. Se aplicarán límites, detección de colusión, duplicados, resultados falsos y abuso de cuentas.

Los créditos solo se gastarán en servicios AXYRON elegibles y no alterarán los créditos comerciales existentes.

### 8. Confianza, privacidad y verificación de resultados

TLS protege el transporte, pero no impide que el operador de un nodo comunitario lea prompts y contexto en claro durante la inferencia. Por defecto, los trabajos con secretos, credenciales, datos personales o contenido sensible no se enrutarán a nodos comunitarios no confiables. La interfaz debe informar claramente del nivel de confianza y requerir consentimiento cuando corresponda.

La firma del nodo acredita el origen del resultado, no su corrección. La confianza combinará identidad, historial, health checks, canary tests, muestreo, validación estructural y ejecuciones redundantes selectivas. Las tareas de alto impacto o resultados inconsistentes deben rechazarse o elevarse a nodos de mayor confianza.

Se requieren revocación rápida, rate limits, replay protection, auditoría, aislamiento de runtime, límites de recursos, validación de hashes, actualizaciones firmadas y detección de anomalías.

### 9. Administración e integración de producto

Se ampliará el panel administrativo existente con datos reales de nodos, capacidad, jobs, modelos, licencias, cuotas, recompensas, anomalías, confianza y auditoría. Las acciones administrativas tendrán permisos y registro actor/acción/objetivo/motivo.

El frontend existente incorporará:
- usuario: catálogo, modo, cuota diaria/mensual, uso y disponibilidad;
- contribuidor: registro, estado del agente, hardware, controles, trabajos y recompensas;
- administrador: red, capacidad, trabajos, modelos, cuotas, recompensas y seguridad.

No se crearán paneles que muestren métricas simuladas. Se preservará el diseño existente.

## Límites y decisiones de no-regresión

- No modificar la implementación ni los entitlements de AXYRON-Cyber-Core.
- No cambiar el flujo NanoGPT, su reserva/liquidación, reconciliación o ledger comercial.
- No reutilizar `gpu_jobs` para trabajos comunitarios ni convertir el ledger comercial en ledger de recompensas.
- No desplegar GPU pagadas, crear capacidad de pago ni activar fallback comercial automático.
- No desplegar producción, ejecutar migraciones productivas ni cambiar Railway sin autorización separada.
- No ejecutar GitHub Actions/CI como parte de este ADR sin autorización separada.
- No alterar ni eliminar componentes existentes durante la fase de diseño.

## Secuencia de implementación (ocho carreras)

1. Auditoría y arquitectura detallada.
2. Node Agent Windows/Linux, consentimiento y perfilado.
3. Compute Controller, registro de nodos y Scheduler.
4. Model Registry, runtimes e inferencia distribuida.
5. Cuotas Free, reservas, settlement y reconciliación.
6. Compute Credits, recompensas y antifraude.
7. Integración con planes, AI Gateway, chat y frontend.
8. Administración, seguridad, observabilidad y preparación de producción.

Cada carrera exige código funcional, migraciones PostgreSQL/SQLite cuando proceda, conexión backend/frontend, documentación, criterios de aceptación y evidencia. No se declara terminada por scaffolding o documentación.

## Criterios de aceptación globales

- Un nodo solo ejecuta trabajos con consentimiento, identidad y política válidos.
- El Scheduler solo asigna modelos aprobados a hardware compatible.
- Un job no puede liquidarse dos veces ni duplicar consumo/recompensa.
- Las cuotas Free son atómicas entre réplicas y tienen ventanas UTC diarias/mensuales.
- La pérdida de un nodo no produce cobros duplicados ni pérdida silenciosa de reservas.
- Ninguna solicitud Free deriva automáticamente a un proveedor pagado.
- BYOK usa exclusivamente credenciales del propietario autenticado.
- NanoGPT premium y su ledger conservan su comportamiento actual.
- Los prompts sensibles no se envían a nodos comunitarios sin garantías y consentimiento explícitos.
- La administración muestra únicamente telemetría obtenida de fuentes reales.

## Estado de implementación

Este documento define arquitectura y límites. No significa que Compute Controller, Scheduler, Node Agent, Model Registry, runtime distribuido, Compute Credits, APIs, UI ni cuotas Free estén implementados. La auditoría encontró componentes GPU Bridge reutilizables, pero no una red comunitaria operativa. Las pruebas, builds, typechecks y validaciones de producción quedan pendientes.

**Compute Credits (corte Carrera 6, 2026-12-07).** Implementados a nivel de código y migración dual: libro interno separado del comercial, recompensas solo para jobs `succeeded` con destinatario forzado al propietario del nodo, estados con motivo auditable, idempotencia por job y por asiento, límite de 1.000.000 unidades internas, reversión sin saldo negativo, endpoints admin (`/api/admin/compute/rewards`) y de usuario (`/api/compute/credits`), y flag fail-closed `AXYRON_COMPUTE_CREDITS_ENABLED=false`. Verificado localmente con typecheck de `@axyron/db`/`@axyron/api`/`@axyron/web` y la prueba `apps/api/src/compute-node-runtime.test.ts` 7/7. Siguen pendientes: suite API completa, validación PostgreSQL real, despliegue y activación comercial. No hay recompensa automática por uptime, gasto de créditos, conversión a dinero ni cambios al ledger comercial. Ver `docs/compute/CAREER_6_PROGRESS.md`.
