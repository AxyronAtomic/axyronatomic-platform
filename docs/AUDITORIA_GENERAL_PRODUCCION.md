# Auditoría general de producción — AXYRON ATOMIC Platform

**Fecha de auditoría:** 2026-12-08
**Última actualización:** 2026-12-11 (Carrera 7 validada también contra PostgreSQL; CI/security verdes hasta `d0519cd4`; ver §2.5)
**Rama:** `main`
**Commit auditado (HEAD con CI verde):** `d0519cd4` (tests PostgreSQL BYOK); evidencia funcional de Carrera 7 desde `90ab6c70` hasta `d0519cd4`
**Código funcional en producción:** API `68646463`; web/admin `69ce5488` (Railway `SUCCESS`). Los commits posteriores son tests/documentación y no cambian el comportamiento funcional.
**Repositorio:** `AxyronAtomic/axyronatomic-platform`
**Alcance:** backend, frontend, base de datos, despliegue, seguridad, operación y las ocho carreras de AXYRON COMPUTE.

---

## 1. Veredicto ejecutivo

**La plataforma está desplegada y responde, pero NO está certificada al 100% para producción.**

| Pregunta | Respuesta |
|---|---|
| ¿Producción está online? | Sí, según la última evidencia disponible; la reverificación DNS en este entorno falló (`curl` devuelve `000`). |
| ¿El código desplegado es el HEAD auditado? | No exactamente. Producción sirve el código funcional de API `68646463` y web/admin `69ce5488`; los commits posteriores son tests/documentación y no cambian el runtime. El código de Carrera 7 está desplegado, pero con flags apagadas. |
| ¿CI está en verde? | Sí en el HEAD relevante: `ci` y `security` pasaron en `eb1973b5` (runs `48815251340` y `48815251683`); `ci` pasó en `d0519cd4` (run `48825548347`) con los 7 tests PostgreSQL. El `security` de `d0519cd4` (run `48825548764`) también terminó en **SUCCESS**. `ci` de `68646463` falló por el test AEE multiproceso, corregido en `eb1973b5`. |
| ¿Se puede declarar producción 100%? | **No.** Hay gates de seguridad adversarial, E2E, observabilidad, restore, legal/licencias e inferencia real pendientes. |
| ¿Compute está operativo? | **No.** Las flags de ejecución, cuotas y créditos están apagadas; los endpoints de ejecución responden `503` fail-closed. |
| ¿Carrera 7 está implementada? | **Parcial, no operativa.** Router, store cifrado, keyring, endpoints BYOK, OpenAPI y portal Compute están desplegados en producción (`68646463`/`69ce5488`), pero las flags están apagadas y faltan adaptador real, modelo Free elegible, integración en `chat.ts` y E2E. |
| ¿El frontend de usuario Compute existe? | **Implementado y desplegado.** `/app/compute` y `/app/compute/jobs/:id` están en `11a88beb` y el bundle web se desplegó en `69ce5488` (Railway `SUCCESS`); no hay E2E ni verificación en navegador real, y sin flags/adaptador las operaciones siguen fail-closed. |

### Avance estimado de auditoría

Las cifras son estimaciones de implementación y certificación, no promedios históricos. “Implementado” significa que existe código verificable; “certificable” significa que existen pruebas y evidencia de producción suficientes.

| Área | Implementado | Certificable para producción | Lectura |
|---|---:|---:|---|
| Backend comercial (auth, billing, chat premium, admin, AEE, GPU Bridge) | 78% | 55% | Amplio y probado, pero con validaciones externas y E2E pendientes. |
| Frontend comercial (landing, auth, dashboard, chat, billing, admin, portal Compute) | 72% | 42% | Funciona; el portal Compute ya está desplegado, pero convive con dos frontends y carece de E2E. |
| AXYRON COMPUTE (carreras 1–8) | 55% | 12% | Backend de control, ledger, BYOK cifrado, endpoints, OpenAPI y UI existen; ejecución real, adaptador de proveedor, Free elegible y E2E faltan. |
| Seguridad y operación | 62% | 32% | Health, RBAC, auditoría y Gitleaks verde en `eb1973b5`; observabilidad/restore y pruebas adversariales siguen sin certificar. |
| **Global plataforma** | **66%** | **35%** | **No certificable como 100% todavía.** |

> No se debe confundir “desplegado” con “certificado”. Railway tiene servicios online, pero un despliegue exitoso no demuestra pagos reales, inferencia real, restore, seguridad adversarial ni aceptación legal.

---

## 2. Evidencia ejecutada en esta auditoría

### 2.1 CI y pruebas

- GitHub Actions `ci`, run `48060600816`, commit `fd226189`: **SUCCESS**.
- Runs `ci` posteriores (consultados el 2026-12-10):
  - `cc6af01e` (run `48125933606`): **FAILURE** en el job `test`.
  - `d5f974a3` (run `48414372037`): **SUCCESS**.
  - `90ab6c70` (run `48424808763`): **SUCCESS**.
  - `f11000c8` (run `48425393184`): **SUCCESS**.
  - `80673966` (run `48461448717`): **FAILURE** en el job `test`.
  - `e93ae432` (run `48467778378`): **SUCCESS** tras rerun; el fallo original se debió a la ruta fija `/data/local/tmp/opencode` en un test, corregida con `os.tmpdir()`.
- El fallo de `80673966` y `68646463` fue el mismo test AEE multiproceso, no un fallo de producto. Se reprodujo en CI y se corrigió en `eb1973b5`: el test ahora espera el estado durable `completed` en vez de depender del snapshot de stdout de cada worker.
- `eb1973b5` (run `48815251340`): **SUCCESS**; `security` (run `48815251683`): **SUCCESS**.
- `d0519cd4` (run `48825548347`): **SUCCESS**; añade 7 tests PostgreSQL de BYOK y los 7 pasaron (`ok 217`–`ok 223`, `# fail 0`). El `security` de `d0519cd4` (run `48825548764`) también terminó en **SUCCESS**.
- `security` de `68646463` (run `48803826234`): **SUCCESS**.
- Commits previos ya empujados y verificados: `2a91a65e` seguridad, `ada3ab02` keyring, `81386862` OpenAPI, `11a88beb` frontend Compute; API typecheck OK, store+flags+OpenAPI `24/24`, rutas BYOK+OpenAPI `14/14`, web `19/19` y build OK.
- El workflow `ci` ejecuta:
  - instalación con `npm ci`;
  - guard de imports edge;
  - typecheck de todos los workspaces;
  - tests de todos los workspaces;
  - build de todos los workspaces;
  - dry-run de Cloudflare Workers;
  - integración PostgreSQL aislada.
- Suite de `@axyron/api` en CI (`d0519cd4`): incluye los 7 tests PostgreSQL nuevos, todos en verde. No se declara un total local porque el runner de Android no es representativo del runner de CI.
- Typecheck de `@axyron/db`, `@axyron/api` y `@axyron/web`: **3/3 OK**.
- Build web: **PASS**.

### 2.2 Seguridad

- El triaje de los **31 hallazgos** de Gitleaks del run `48060600679` (`fd226189`) se completó en `cc6af01e`:
  - `.gitleaksignore` tenía **38 entradas** en ese momento.
  - El run `security` `48125933236` sobre `cc6af01e` terminó en **SUCCESS**.
- **El gate no quedó estable.** El workflow volvió a fallar después en el paso `Enforce secret scan result`:
  - `f11000c8` (run `48425393295`): **FAILURE**.
  - `80673966` (run `48461448677`): **FAILURE**.
  - `e93ae432` (run `48467778425`): **FAILURE**; el job de dependencias/SBOM sí terminó en `SUCCESS`.
- Los **7 hallazgos nuevos** del run `e93ae432` se descargaron del artefacto `gitleaks-redacted-report` y se triaron:
  - 6 son fixtures `sk-test-*` en `apps/api/src/lib/model-engine-credentials-store.test.ts`.
  - 1 es un falso positivo sin secreto en `packages/ai-model-engine/src/router.test.ts:390` (`idempotencyKey` de test).
  - No se encontró ningún secreto real; no se imprimen valores completos.
- El triaje se registró en `2a91a65e`: `.gitleaksignore` pasó de **38 a 45 entradas** y se añadieron comentarios `// gitleaks:allow` a los fixtures del test del store. Verificación: `grep -vcE '^\s*(#|$)' .gitleaksignore` = **45**.
- **Confirmado:** `security` `48803826234` sobre `68646463` y `48815251683` sobre `eb1973b5` terminaron en **SUCCESS**. El allowlist de 45 entradas cubre el HEAD y no se encontró ningún secreto real. El gate R03 pasa de rojo a **verde con vigilancia**: cualquier fixture nuevo debe triarse antes de fusionar. El `security` de `d0519cd4` (run `48825548764`) también terminó en **SUCCESS**.

### 2.3 Despliegue y salud

- Railway: API desplegada desde `68646463` (`SUCCESS`); web y admin desde `69ce5488` (`SUCCESS`); `eb1973b5` y `d0519cd4` son cambios de test que Railway marcó `SKIPPED`. Los commits de documentación posteriores no cambian el runtime funcional. El código de Carrera 7 está desplegado, pero no activado.
- Variables de API: `AXYRON_MODEL_ENGINE_ENABLED`, `AXYRON_MODEL_ENGINE_BYOK_ENABLED`, `AXYRON_MODEL_ENGINE_FREE_ENABLED` y `MODEL_ENGINE_BYOK_PROVIDERS` no están definidas; las flags de Compute figuran selladas y no se pudieron leer. Por defecto, el motor y Compute siguen apagados.
- `GET https://api.axyronatomic.com/api/system/live`: **200** (última comprobación previa).
- `GET https://api.axyronatomic.com/api/system/ready`: **200** (última comprobación previa).
- `https://axyronatomic.com`: **200** (última comprobación previa).
- `https://admin.axyronatomic.com/admin`: **200** (última comprobación previa).
- `GET /api/admin/compute/summary`: **200** con `credits.enabled=false`, `maxRewardAmount=1000000`, cuentas/recompensas/ledger en cero.
- `GET /api/compute/credits`: **503 `compute_credits_disabled`**.
- `GET /api/admin/compute/rewards`: **503 `compute_credits_disabled`**.
- `POST /api/admin/compute/rewards`: **503 `compute_credits_disabled`**.
- No aparece `postgres_migration_failed` en la ventana de arranque revisada.
- La comprobación HTTP no pudo repetirse en este entorno porque el DNS no resuelve los dominios (`curl` devuelve `000`); se conserva la última evidencia disponible y se declara **no reverificada** en esta pasada.

### 2.4 Base de datos

- 69 archivos de migración PostgreSQL en `packages/db/migrations/sql` (conteo directo).
- Espejo SQLite actualizado con `0065_model_engine_credential_security` y `0066_model_engine_requests`; la verificación local reportó **59 aplicadas = 59 declaradas**.
- `0061`, `0062`, `0063` y `0064` validadas en PostgreSQL real con `ROLLBACK`; `0065`/`0066` se aplicaron y validaron contra PostgreSQL 16 en CI (`d0519cd4`): **7/7 tests PostgreSQL**, incluidas constraints e índices.
- Existen prefijos numéricos repetidos (`0030`, `0033`, `0034`) con nombres distintos; no son IDs duplicados, pero deben revisarse para evitar ambigüedad operativa.
- La paridad PostgreSQL/SQLite no es 1:1; hay migraciones PostgreSQL que no tienen espejo SQLite explícito. Esto es deuda técnica y riesgo de deriva.

### 2.5 Evidencia verificada de Carrera 7 (2026-12-11)

| Componente | Evidencia ejecutada | Commit | Límite |
|---|---|---|---|
| Router Free/BYOK/Premium | `14/14` tests; typecheck OK | `90ab6c70` | Router puro; no ejecuta inferencia |
| Migraciones `0065`/`0066` | SQLite `59/59`; PostgreSQL 16 `7/7` en CI | `d5f974a3`, `d0519cd4` | Sin smoke dedicado en producción |
| Store cifrado + auditoría + flags | `22/22` tests (store + flags); typecheck OK | `f11000c8` | Sin adaptador de proveedor |
| Keyring multi-versión | Casos de keyring dentro de los `22/22`; typecheck OK | `ada3ab02` | Falta job de re-cifrado masivo |
| Endpoints BYOK | `12/12` tests HTTP; typecheck OK | `80673966`, `e93ae432` | Validate sigue `503` |
| OpenAPI BYOK | `2/2` tests; typecheck OK | `81386862` | Solo documenta contrato |
| Portal Compute de usuario | Web typecheck OK; `19/19` tests; build OK; desplegado | `11a88beb`, `69ce5488` | Sin E2E ni navegador real |
| Triaje Gitleaks | `.gitleaksignore` `45` entradas; 7 fixtures verificados | `2a91a65e` | `security` verde en `68646463`, `eb1973b5` y `d0519cd4` |
| Integración PostgreSQL BYOK | `7/7` tests (`ok 217`–`ok 223`), `# fail 0` | `d0519cd4` | Store directo, sin rutas HTTP |

**Lectura:** Carrera 7 tiene ya una cadena verificable de router, cifrado, endpoints, contrato y UI. El código está desplegado en producción (`68646463`/`69ce5488`), pero las flags siguen apagadas: no hay adaptador BYOK real, no hay modelo Free elegible, `chat.ts` no integra los modos y no hay E2E. Por eso sigue siendo **parcial y no operativa**.

---

## 3. Estado por carrera (1–8)

### Carrera 1 — Auditoría y arquitectura

**Estado: documentación sólida; certificación de arquitectura pendiente.**

| Backend | Frontend | Producción |
|---|---|---|
| `LISTO` como arquitectura documentada | `N/A` | `PARCIAL` |

**Listo**
- ADR-009 con límites de integración, modos Free/BYOK/Premium, tipos de nodo, scheduler, ledger separado y criterios de aceptación.
- `docs/architecture/AXYRON_COMPUTE_DATA_MODEL.md`.
- `docs/architecture/AXYRON_COMPUTE_SECURITY.md`.
- Separación explícita de `compute_jobs` frente a `gpu_jobs`.
- Separación del ledger comercial frente a Compute Credits.

**Parcial**
- El threat model es descriptivo; no hay pruebas adversariales asociadas.
- No hay contrato OpenAPI/JSON Schema único para todos los endpoints Compute.
- No hay decisión final sobre licencias de modelos, capacidad GPU ni coste operativo.

**Falta**
- Revisión legal de licencias de modelos y términos de nodos comunitarios.
- Aceptación formal de arquitectura por el propietario.
- Matriz de capacidad/coste real.

**Conclusión:** Carrera 1 no bloquea el despliegue, pero tampoco certifica producción.

---

### Carrera 2 — Node Agent Windows/Linux, consentimiento y perfilado

**Estado: prototipo local avanzado; agente no conectado al Controller y no ejecutable.**

| Backend | Frontend | Producción |
|---|---|---|
| `PARCIAL` (API de enrolamiento y credenciales) | `FALTA` (sin portal de contribuidor) | `NO` |

**Listo**
- Workspace `@axyron/compute-node-agent`.
- Perfilado de SO, CPU, RAM y GPU para NVIDIA/AMD/macOS.
- Política local opt-in, revocación y validación estricta.
- Persistencia local atómica.
- Diagnóstico Linux de namespaces, bubblewrap y cgroup v2.
- Contrato local de trabajo, journal append-only y verificación de replay.
- Primitivas de trust anchor Ed25519, rotación y revocación local.
- Verificación de artefactos de modelo y binario runtime.
- Prototipo de start gate nativo Linux y bridge Node.js.

**Parcial**
- El agente no consume los endpoints del Controller.
- No recibe trabajos ni reporta resultados.
- El sandbox no está completo: no hay namespaces/seccomp, supervisor de ejecución, control térmico, throttling GPU ni aislamiento de red.
- Windows no tiene ACL/DPAPI nativas verificadas.
- El launcher Linux no está instalado por paquete firmado ni probado en host delegado.

**Falta**
- Enrolamiento real agente ↔ Controller.
- Descarga y verificación de artefactos en el agente.
- Ejecución de runtime aislada.
- Instalador firmado Windows/Linux.
- Pruebas reales en Windows, Linux y macOS.
- Portal de contribuidor para activar, pausar, limitar y revocar el nodo.

**Conclusión:** no se puede invitar a usuarios a contribuir nodos. La Carrera 2 sigue bloqueada por seguridad y ejecución.

---

### Carrera 3 — Compute Controller y Scheduler

**Estado: backend de control implementado y probado; ejecución real deshabilitada.**

| Backend | Frontend | Producción |
|---|---|---|
| `PARCIAL ALTO` | `PARCIAL` (solo admin lectura) | `NO` |

**Listo**
- Migraciones `0058_compute_enrollment`, `0059_compute_node_runtime` y `0061_compute_jobs`.
- Credenciales de worker con token hash, expiración, rotación y revocación.
- Heartbeat, capacidades y estado online.
- Cola `compute_jobs` con estados, lease/fencing, scheduler `SKIP LOCKED`, reaper y cancelación administrativa.
- Endpoints de worker: status, capabilities, heartbeat, poll, heartbeat de job, result y fail.
- Endpoints admin: summary, nodes, node detail, jobs, job detail, enqueue y cancel.
- Pruebas de scheduler, leases y fencing en `compute-node-runtime.test.ts`.

**Parcial**
- El scheduler no tiene nodos reales ni ejecución de modelos.
- El worker no está conectado al agente instalable.
- No hay cancelación por el usuario; solo administrativa.
- No hay reaper específico para reservas de cuota huérfanas.
- Las flags `AXYRON_COMPUTE_*` están apagadas.

**Falta**
- Ejecución real de un job de principio a fin.
- Integración con el agente de Carrera 2.
- Capacidad real, métricas de rendimiento y reconciliación de resultados inciertos.
- UI de usuario para enviar y seguir jobs.

**Conclusión:** el Controller existe, pero no hay inferencia distribuida operativa.

---

### Carrera 4 — Model Registry, artefactos e inferencia distribuida

**Estado: registro y compuerta de artefactos implementados; inferencia real no existe.**

| Backend | Frontend | Producción |
|---|---|---|
| `PARCIAL ALTO` | `PARCIAL` (solo admin) | `NO` |

**Listo**
- Migraciones `0060_compute_model_registry` y `0062_compute_artifacts`.
- Registro de modelos con licencia, hash SHA-256, tamaño, contexto, VRAM, runtime y estado.
- Aprobación fail-closed: sin licencia verificada, hash, tamaño, contexto, VRAM y runtime no se aprueba.
- Cambios materiales devuelven el modelo a `pending_review`.
- Catálogo de usuario solo con modelos aprobados y licencia verificada.
- Manifiestos de artefacto con verificación administrativa y compuerta del scheduler.
- El scheduler no asigna jobs sin manifiesto verificado cuyo SHA-256 y tamaño coincidan.

**Parcial**
- No hay descarga ni distribución de artefactos.
- No hay firma criptográfica de artefactos en el flujo real.
- No hay verificación de hash en el agente.
- No hay runtime aislado ni ejecución de llama.cpp/vLLM.
- No hay catálogo de modelos Compute en el frontend de usuario.

**Falta**
- Descarga/distribución de artefactos.
- Runtime real y aislamiento.
- Revisión legal de licencias.
- Pruebas de inferencia con modelos aprobados.
- UI de catálogo Compute para el usuario.

**Conclusión:** el registro es una compuerta seria, pero no hay inferencia distribuida.

---

### Carrera 5 — Cuotas Free diarias y mensuales

**Estado: implementada y probada; apagada en producción.**

| Backend | Frontend | Producción |
|---|---|---|
| `LISTO` (código verificado) | `FALTA` | `NO ACTIVA` |

**Listo**
- Migración `0063_compute_free_quota`.
- Buckets por usuario y ventana UTC, reservas por job y relación reserva–bucket.
- Reserva atómica en la misma transacción que crea el job.
- Liberación en fallo terminal, cancelación o expiración.
- Liquidación solo en `succeeded`.
- Idempotencia sin doble consumo.
- Endpoints `POST /api/compute/jobs`, `GET /api/compute/jobs/quota`, `GET /api/compute/jobs/:id`.
- Límites configurables solo por entorno; sin valores inventados.
- Flags `AXYRON_COMPUTE_USER_JOBS_ENABLED=false` y `AXYRON_COMPUTE_FREE_QUOTA_ENABLED=false`.

**Parcial**
- No hay UI de cuota ni de envío de jobs.
- No hay política comercial de límites aprobada.
- No hay ejecución real que consuma la cuota.

**Falta**
- Definir límites diarios/mensuales.
- Portal de usuario con cuota, uso y estado.
- Pruebas E2E con jobs reales.
- Activación controlada.

**Conclusión:** la lógica está lista para revisión; no está lista para usuarios.

---

### Carrera 6 — Compute Credits, recompensas y antifraude

**Estado: implementada, verificada y desplegada; apagada en producción.**

| Backend | Frontend | Producción |
|---|---|---|
| `LISTO` (código verificado) | `PARCIAL` (solo admin lectura) | `NO ACTIVA` |

**Listo**
- Migración `0064_compute_credits`.
- Tablas `compute_credit_accounts`, `compute_credit_rewards` y `compute_credit_ledger`, separadas del ledger comercial.
- Recompensa solo para jobs `succeeded`.
- Destinatario forzado al `owner_user_id` del nodo asignado; el caller no elige receptor.
- Estados `pending`, `credited`, `rejected`, `reversed` con motivo.
- Idempotencia por job y por asiento (`reward:<id>:credit`, `reward:<id>:reversal`).
- Límite de 1.000.000 unidades internas.
- Reversión sin saldo negativo.
- Endpoints admin con `admin:read`/`admin:write` y auditoría.
- Endpoint de usuario `GET /api/compute/credits` limitado a la propia cuenta.
- Flag `AXYRON_COMPUTE_CREDITS_ENABLED=false`.
- Resumen admin con cuentas, recompensas y ledger.

**Parcial**
- No hay gasto de créditos.
- No hay recompensa automática.
- No hay detección de colusión/antifraude más allá de la revisión administrativa.
- No hay UI de usuario para ver o gastar créditos.
- El panel admin solo muestra estado agregado; no hay flujo completo de aprobación en React.

**Falta**
- Política de recompensa y límites por modelo/hardware/calidad.
- Antifraude y detección de duplicados/colusión.
- Gasto de créditos en servicios elegibles.
- UI de usuario y flujo administrativo completo.
- Activación comercial.

**Conclusión:** el ledger está bien diseñado y verificado, pero no es un sistema de recompensas operativo.

---

### Carrera 7 — Integración con planes, AI Gateway, chat y frontend

**Estado: cadena técnica implementada y probada; producto todavía no operativo.**

| Backend | Frontend | Producción |
|---|---|---|
| `PARCIAL` | `PARCIAL` (implementado y desplegado) | `NO` (código desplegado, producto apagado) |

**Listo**
- `packages/ai-model-engine` con contratos para `free_shared`, `byok` y `premium`.
- Router puro `resolveModelRoute` fail-closed, sin fallback entre modos; `14/14` tests.
- Cifrado AES-256-GCM con AAD y keyring multi-versión (`MODEL_ENGINE_CREDENTIALS_KEYS`); `22/22` tests de flags + store.
- Store de credenciales con idempotencia, rotación, revocación, crypto-shred y auditoría saneada; `16/16` tests del store.
- Endpoints BYOK `/api/model-engine/providers` y `/api/model-engine/credentials` (listar, crear, validar, rotar, revocar); `12/12` tests HTTP.
- Contrato OpenAPI de las 5 rutas BYOK y schema de metadata sin secretos; `2/2` tests.
- Portal Compute de usuario: catálogo, cuota, envío de trabajos, detalle y timeline; web `19/19` tests y build OK.
- Chat premium actual con NanoGPT, reservas, ledger comercial y jobs durables, sin cambios.

**Parcial**
- Los endpoints BYOK existen, pero la allowlist `MODEL_ENGINE_BYOK_PROVIDERS` está vacía por defecto y no hay adaptador de proveedor verificado; `validate` devuelve `503 credential_validation_unavailable`.
- El motor de cuotas Free existe, pero el catálogo no tiene un modelo Free elegible y la inferencia Free/BYOK no está conectada a `chat.ts`.
- El frontend Compute está desplegado (`11a88beb`→web `69ce5488`), pero no hay E2E ni validación en navegador real; sin flags/adaptador las operaciones siguen fail-closed.
- El keyring permite descifrar filas antiguas, pero no hay job de re-cifrado masivo ni rotación operativa programada.
- Las mutaciones del store se validaron contra PostgreSQL 16 en CI (`d0519cd4`, `7/7` tests); no se ejecutaron contra la PostgreSQL de producción.
- `0066_model_engine_requests` existe en esquema, pero ningún código la usa todavía.

**Falta**
- Adaptador BYOK real con validación de credencial y ejecución de inferencia.
- Modelo Free elegible con evidencia de coste, capacidad y licencia.
- Integración del router en `chat.ts` detrás de flags, sin tocar la rama Premium.
- Activación controlada en staging/producción con flags, adaptador real y evidencia de extremo a extremo (el código ya está desplegado).
- Historial de trabajos, cancelación por usuario y entrega de resultados para el portal.
- Portal de contribuidor: nodo, agente, hardware, trabajos y recompensas.
- Integración con planes y entitlements sin duplicar suscripciones.
- E2E de Free/BYOK/Premium y pruebas adversariales.
- Revisión legal de licencias de modelos y términos de nodos comunitarios.

**Conclusión:** Carrera 7 ya no es solo diseño: hay una cadena verificable de router, cifrado, endpoints, contrato OpenAPI y UI. Pero sin adaptador real, Free elegible, integración en chat y activación operativa, **no hay producto Compute operativo**.

---

### Carrera 8 — Administración, seguridad, observabilidad y producción

**Estado: buena base administrativa; certificación de producción pendiente.**

| Backend | Frontend | Producción |
|---|---|---|
| `PARCIAL ALTO` | `PARCIAL ALTO` (admin) | `NO CERTIFICADA` |

**Listo**
- Panel admin React canónico en `apps/web/src/pages/Admin.tsx`.
- Panel legacy de producción en `admin.axyronatomic.com/admin`.
- RBAC con `admin:read`/`admin:write`, auditoría administrativa y razones.
- Resumen admin de Compute, nodos, modelos, jobs, cuotas y créditos.
- Health/ready, request IDs, logs estructurados y rate limits.
- CI con typecheck, tests, build, edge guard, dry-run de Workers e integración PostgreSQL.
- Security workflow con npm audit, SBOM y Gitleaks.
- Migraciones automáticas al arranque con fallo `postgres_migration_failed`.

**Parcial**
- Dos paneles admin coexisten (React y legacy) con distinto mantenimiento.
- Observabilidad central, alertas, SLOs y dashboards no están certificados.
- No hay prueba de restore/rollback productivo.
- No hay E2E de usuario/admin contra servicios reales.
- No hay pruebas de carga ni rendimiento medido.
- Gitleaks está verde; faltan pruebas adversariales.
- No hay revisión legal/IP.

**Falta**
- Mantener Gitleaks verde y ejecutar pruebas adversariales.
- Restore drill con RPO/RTO medidos.
- Observabilidad con alertas y dashboards.
- E2E real y pruebas adversariales.
- Performance y capacidad.
- Legal, licencias y términos.
- Certificación final.

**Conclusión:** la base es profesional, pero no hay certificado de producción.

---

## 4. Backend: inventario y separación

### 4.1 Listo / parcial / falta por dominio

| Dominio | Listo | Parcial | Falta |
|---|---|---|---|
| Auth e identidad | Registro, login, logout, sesiones, reset, verificación, OAuth, perfil, notificaciones y actividad | Entrega real de email y E2E de OAuth | Pruebas adversariales y aceptación de producción |
| Billing y pagos | Planes, facturas, créditos, QvaPay, crypto, webhooks, ledger y conciliación | Conciliación real de proveedor y evidencia de comercio | Contrato/aceptación legal y E2E real |
| Chat e inferencia | Chat durable, historial, jobs, reservas, settlement, NanoGPT adapter, cancelación y sync | Ejecución real de proveedor y E2E | Free/BYOK, router por modo y UI |
| Admin | RBAC, auditoría, usuarios, créditos, facturas, GPU, AEE, Compute, sistema | Verificación adversarial y consistencia React/legacy | Certificación de operación |
| AEE | Contratos, gobernanza, orquestación, workers, persistencia | Aceptación end-to-end de motores y workers | Runtime/scheduler durable completo |
| GPU Bridge | Identidad, sesiones, heartbeat, claim, lease, fencing, recovery | Aceptación de worker GPU.ai externo | Ejecución real autorizada |
| AXYRON COMPUTE | Enrolamiento, nodos, credenciales, modelos, artefactos, jobs, cuotas, créditos | Ejecución real, agente, distribución y UI | Activación y certificación |
| Observabilidad | Health/ready, request IDs, logs | Alertas, métricas, SLOs y dashboards | Certificación operativa |
| Object storage | Adaptador S3, checksum, transferencias | Reconciliación real de proveedor | Evidencia de producción |

### 4.2 Rutas y módulos

- 27 módulos de rutas en `apps/api/src/routes`.
- 243 definiciones de endpoints aproximadamente.
- `apps/api/src/routes/aee.ts` no está montado en `app.ts` y no tiene referencias de importación; es un candidato claro a código muerto.
- `apps/api/src/routes/railway-cloud.ts` se monta en `/api/admin/cloud` y `/api/cloud`; verificar si la ruta pública es intencional.
- `apps/api/src/routes/compute-*.ts` está correctamente separado por dominio.
- El chat actual está acoplado a NanoGPT; no hay router Free/BYOK.

### 4.3 Deuda técnica backend

- No hay contrato OpenAPI generado desde las rutas; `API.md` puede desviarse.
- Hay lógica dual PostgreSQL/SQLite extensa; la paridad no es 1:1.
- Hay migraciones con prefijos repetidos.
- Hay módulos con documentación histórica que ya no refleja el estado real.
- No hay pruebas de carga, caos, restore ni concurrencia de producción.
- La seguridad de Compute todavía no tiene ejecución real que probar.

---

## 5. Frontend: inventario y separación

### 5.1 Vistas existentes

| Vista | Estado | Conectada a API real | Observación |
|---|---|---|---|
| `index.html` legacy | `LISTO` | Parcial | Landing pública servida en producción. |
| `landing.html` | `OBSOLETO PROBABLE` | No | No está en el `input` de Vite; duplica la landing. |
| `pricing.html` legacy | `LISTO` | Sí | Catálogo público. |
| `documentacion.html` legacy | `LISTO` | N/A | Documentación estática. |
| `login.html` / `registro.html` legacy | `LISTO` | Sí | Auth legacy. |
| `dashboard.html` + `dash.js` | `PARCIAL` | Sí | Dashboard legacy; convive con React. |
| React `apps/web/src` | `PARCIAL ALTO` | Sí | App React con páginas propias. |
| `platform-react.html` | `PARCIAL` | Sí | Entrada React adicional; posible duplicación. |
| `admin.html` + `admin.js` legacy | `LISTO` | Sí | Panel que sirve `admin.axyronatomic.com/admin`. |
| React `Admin.tsx` | `PARCIAL ALTO` | Sí | Panel canónico con Compute, pero no es el que sirve producción admin. |
| `ChatPage.tsx` | `LISTO` para premium | Sí | No tiene selector Free/BYOK. |
| `Credits.tsx` | `LISTO` para créditos comerciales | Sí | No muestra Compute Credits. |
| `Billing.tsx` | `LISTO` | Sí | QvaPay/crypto. |
| `Account.tsx` | `LISTO` | Sí | Sesiones, perfil, Core. |
| `Support.tsx` | `LISTO` | Sí | Soporte. |
| `Pricing.tsx` / `Home.tsx` React | `PARCIAL` | Sí | Duplican parte de las páginas legacy. |

### 5.2 Listo para producción

- Landing, pricing y documentación públicas.
- Login/registro y recuperación.
- Chat premium con historial y jobs.
- Créditos comerciales.
- Facturación y suscripciones.
- Cuenta, sesiones y soporte.
- Panel admin legacy con datos reales.
- Panel admin React con lectura de Compute.

### 5.3 Parcial

- La web tiene dos arquitecturas: páginas estáticas legacy y React.
- El admin tiene dos implementaciones: `admin.js` y `Admin.tsx`.
- La accesibilidad y el responsive no están certificados con auditoría.
- No hay E2E de navegador.
- No hay presupuesto de rendimiento ni Core Web Vitals medidos.
- No hay sistema de diseño único.
- No hay estados de carga/error homogéneos entre legacy y React.

### 5.4 Falta

- Portal de usuario Compute.
- Portal de contribuidor.
- Selector Free/BYOK/Premium en chat.
- Gestión de credenciales BYOK.
- Catálogo Compute.
- Cuota diaria/mensual.
- Jobs Compute y resultados.
- Compute Credits de usuario.
- Cancelación de job por usuario.
- Onboarding de nodo.
- Estado del agente y controles locales.
- Recompensas y ledger de contribuidor.
- E2E, accesibilidad y rendimiento.

---

## 6. Gates de producción

Resumen de los gates R01–R29 de `docs/PRODUCTION_100_MASTER.md`, actualizado con la evidencia de esta auditoría.

| Gate | Estado | Bloqueo principal |
|---|---|---|
| R01 Backend + PostgreSQL | `PARCIAL ALTO` | Integración PG en CI verde; falta certificación de producción. |
| R02 Auth + Identity | `PARCIAL` | Email/sesión real y adversarial pendientes. |
| R03 Security Hardening | `PARCIAL` | Gitleaks verde en `eb1973b5`; pruebas adversariales pendientes. |
| R04 Credit Ledger | `PARCIAL ALTO` | Ledger probado; falta evidencia de proveedor real. |
| R05 Real Inference | `PARCIAL` | NanoGPT adapter existe; ejecución real no certificada. |
| R06 GPU Bridge | `PARCIAL ALTO` | Ciclo probado; worker externo no aceptado. |
| R07 Billing / QvaPay | `PARCIAL ALTO` | Webhook probado; conciliación real pendiente. |
| R08 Annual Plans | `PARCIAL ALTO` | Lógica probada; scheduler real pendiente. |
| R09 Trust Wallet Crypto | `PARCIAL ALTO` | Verificación probada; RPC/on-chain real pendiente. |
| R10 Object Storage | `PARCIAL ALTO` | Adaptador probado; proveedor real pendiente. |
| R11 AEE | `PARCIAL` | Aceptación end-to-end pendiente. |
| R12 Public Frontend | `PARCIAL` | E2E, accesibilidad y performance pendientes. |
| R13 User Platform | `PARCIAL` | E2E completo pendiente. |
| R14 Chat | `PARCIAL` | Proveedor real y modos pendientes. |
| R15 Admin | `PARCIAL ALTO` | Doble panel y aceptación pendientes. |
| R16 Admin Security | `PARCIAL` | Verificación adversarial pendiente. |
| R17 Observability | `PARCIAL` | Alertas, SLOs y dashboards pendientes. |
| R18 Backup / Restore | `PARCIAL` | Restore drill no ejecutado. |
| R19 Deployment | `PARCIAL ALTO` | Railway online; smoke completo pendiente. |
| R20 DNS / OAuth / Domains | `PARCIAL ALTO` | Callbacks reales pendientes. |
| R21 Email / Resend | `PARCIAL` | Entrega real y SPF/DKIM/DMARC pendientes. |
| R22 Performance | `FALTA` | Sin benchmarks. |
| R23 E2E | `PARCIAL` | Infraestructura existe; suite real pendiente. |
| R24 Security Testing | `FALTA` | Sin pruebas adversariales ejecutadas. |
| R25 Dependencies / Supply Chain | `PARCIAL ALTO` | npm audit, SBOM y Gitleaks verdes; falta certificación de cadena de suministro. |
| R26 Legal / IP | `BLOQUEADO` | Revisión humana/legal. |
| R27 Documentation | `PARCIAL` | Documentos contradictorios y duplicados. |
| R28 Release Hardening | `PARCIAL` | Faltan pruebas de release y restore. |
| R29 Final Production Gate | `FALTA` | Depende de R01–R28. |

---

## 7. Hallazgos críticos

### Crítico

1. **Seguridad aún no certificada.** Gitleaks está verde en `eb1973b5`, pero no hay pruebas adversariales ni pentest; el gate R24 sigue en `FALTA`.
2. **No hay inferencia real certificada.** NanoGPT existe, pero no hay evidencia de ejecución real de proveedor, coste, latencia y liquidación.
3. **No hay ejecución Compute real.** El scheduler, artefactos y worker existen, pero no hay un job ejecutado de extremo a extremo.
4. **El portal Compute existe, pero el producto no es operativo.** Está desplegado en web, pero las flags siguen apagadas y faltan adaptador real, Free elegible y E2E.
5. **No hay restore/rollback certificado.** Un incidente de base de datos no tiene evidencia de recuperación.

### Alto

6. **Dos frontends y dos admins.** Legacy y React conviven; aumenta el riesgo de divergencia y bugs.
7. **No hay E2E de navegador.** Los flujos críticos no están probados como usuario real.
8. **No hay observabilidad central.** Health/ready no sustituyen métricas, alertas y SLOs.
9. **No hay pruebas de carga.** No se conoce el límite de la API, DB, colas ni frontend.
10. **No hay revisión legal/IP.** Licencias de modelos, términos de nodos y privacidad siguen abiertas.
11. **Paridad PostgreSQL/SQLite incompleta.** 69 migraciones PG frente a 59 SQLite.
12. **Deuda de documentación.** Varios documentos se contradicen y otros están obsoletos.

### Medio

13. `apps/api/src/routes/aee.ts` no está montado y no tiene referencias; código muerto.
14. Prefijos de migración repetidos (`0030`, `0033`, `0034`).
15. `apps/web/landing.html` no está en el build de Vite; probable duplicado obsoleto.
16. `apps/web/DEPLOY.md` describe un despliegue Nginx antiguo, no Railway.
17. `platform-react.html` y las páginas legacy duplican entradas.
18. El panel admin React no es el que sirve `admin.axyronatomic.com/admin`; el legacy es el real.
19. No hay cancelación de job Compute por el usuario.
20. No hay reaper específico de reservas de cuota huérfanas.

---

## 8. Archivos históricos y obsoletos

**No se ha eliminado ningún archivo en esta auditoría.** Esta sección es el plan de limpieza; se ejecutará solo con autorización. La validación del plan está en 8.4 y las migraciones obligatorias en 8.5; **8.1 no debe ejecutarse sin ellas**.

### 8.1 Candidatos a eliminar del árbol de trabajo

Git conserva el historial, por lo que eliminar del árbol no destruye la evidencia histórica. Aun así, primero se consolida el contenido en este documento.

| Archivo | Motivo | Acción propuesta |
|---|---|---|
| `AUDITORIA_P0_ESTATICA_AEE.md` | Auditoría histórica; conserva hallazgos abiertos F2/F3/F5/F6/F7. | Migrar hallazgos y backlog; eliminar después. |
| `docs/PRODUCTION_STATUS.md` | Estado histórico del 2026-11-30; contiene acciones de seguridad abiertas. | Migrar rotación de token y bloqueos CORE; eliminar después. |
| `docs/PRODUCTION_100_MASTER.md` | Matriz R01–R29 útil; pendiente de consolidar (la auditoría solo resume estado y bloqueo). | Consolidar criterios, grafo y verified facts; eliminar después. |
| `docs/PRODUCTION_GATES.md` | Matriz G0–G20 no consolidada; solapa parcialmente con R01–R29. | Consolidar matriz G0–G20; eliminar solo tras actualizar enlaces. |
| `docs/PRODUCTION_MASTER_PLAN.md` | Plan histórico; pendiente de consolidar. | Consolidar decisiones y líneas de producto; eliminar tras actualizar enlaces. |
| `docs/PHASE_READINESS.md` | Estado de fases histórico (2026-11-24); sustituido por esta auditoría. | Archivar/eliminar tras decidir si aporta valor histórico. |
| `docs/PROJECT_PROGRESS.md` | Contiene el tablero vigente (Estado ejecutivo y avance por dominio, líneas 315–351) y bitácora extensa; pendiente de reemplazo. Se autodeclara tablero vigente en la línea 321. | Publicar tablero sustituto y actualizar enlaces; archivar/eliminar después. |
| `docs/compute/CAREER_2_PROGRESS.md` | Progreso histórico; referenciado por `CHANGELOG.md`. | Consolidar y actualizar enlaces; eliminar después. |
| `docs/compute/CAREER_3_PROGRESS.md` | Progreso histórico; referenciado por `ADR-009` y `CHANGELOG.md`. | Consolidar y actualizar enlaces; eliminar después. |
| `docs/compute/CAREER_4_PROGRESS.md` | Progreso histórico; referenciado por `ADR-009` y `CHANGELOG.md`. | Consolidar y actualizar enlaces; eliminar después. |
| `docs/compute/CAREER_5_PROGRESS.md` | Progreso histórico; resumido en la sección 3. | Consolidar y eliminar del árbol. |
| `docs/compute/CAREER_6_PROGRESS.md` | Progreso histórico; referenciado por `ADR-009`. | Consolidar y actualizar enlaces; eliminar después. |
| `apps/web/DEPLOY.md` | Describe Nginx y `app.axyronatomic.com`; contiene instrucciones APK/Capacitor y notas de proxy no cubiertas por `DEPLOYMENT.md`. | Migrar secciones 4–5; reemplazar por guía Railway; eliminar después. |
| `apps/web/landing.html` | No está en `build.rollupOptions.input` ni en `dist`; variante histórica de la landing, no se sirve. | Verificado: eliminar sin migración. |
| `apps/api/src/routes/aee.ts` | No montado ni importado; contiene guard explícito `410 legacy_aee_route_disabled`. | No borrar sin decisión de seguridad. |

### 8.2 Candidatos a consolidar, no borrar todavía

| Archivo / grupo | Motivo | Acción |
|---|---|---|
| `README.md`, `ARCHITECTURE.md`, `docs/ARCHITECTURE.md`, `API.md` | Posible duplicación y desviación. | Consolidar en una arquitectura y una API canónicas. |
| `docs/aee/*` | Documentación AEE extensa; parte histórica. | Revisar y conservar solo lo vigente. |
| `docs/gpu-training-prep/*` | Evidencia de entrenamiento, no app. | Archivar fuera del repo o mantener como evidencia. |
| `data/domain/*`, `evidence/*` | Corpus y evidencia grandes. | No borrar sin decisión del propietario; archivar. |
| `apps/web/platform-react.html` | Entrada React adicional. | Verificar si se usa; consolidar con `index.html` o React. |
| `apps/web/dashboard.html`, `dash.js`, `dash-data.js`, `dashboard.css` | Dashboard legacy activo. | Mantener hasta reemplazo React. |
| `apps/web/admin.html`, `admin.js`, `admin-data.js`, `admin.css` | Admin legacy que sirve producción. | Mantener hasta migración al admin React. |
| `workers/gpuai-gateway`, `workers/inference-runtime` | Servicios Python; verificar si Railway los usa. | No borrar sin inventario de servicios. |
| `apps/web/dist` | Build output. | No está trackeado; limpiar localmente. |

### 8.3 No borrar

- `CHANGELOG.md`.
- `docs/architecture/ADR-001..009`.
- `docs/architecture/AXYRON_COMPUTE_DATA_MODEL.md`.
- `docs/architecture/AXYRON_COMPUTE_SECURITY.md`.
- `docs/compute/SECURE_NATIVE_BOOTSTRAP.md`.
- Migraciones SQL y espejo SQLite.
- `apps/api/src`, `packages/*/src`, `workers/*/src`.
- `apps/web/src`, `apps/web/admin.js`, `apps/web/admin.html`, `apps/web/admin-data.js`.
- `apps/web/index.html`, `login.html`, `registro.html`, `dashboard.html`, `pricing.html`, `documentacion.html`, `terminos.html`, `privacidad.html`.
- Evidencia de pruebas y reportes de CI que sigan siendo relevantes.

### 8.4 Plan de limpieza validado (2026-12-09)

La validación de esta sección corrige el plan original de 8.1. Ningún `git rm` queda autorizado por esta revisión: los borrados se ejecutan solo después de las migraciones de 8.5 y de actualizar los enlaces indicados.

**Borrables solo tras migrar contenido único (7):**

- `AUDITORIA_P0_ESTATICA_AEE.md` — sin enlaces entrantes; conserva hallazgos abiertos.
- `docs/PRODUCTION_STATUS.md` — sin enlaces entrantes; conserva acciones de seguridad abiertas.
- `docs/PRODUCTION_100_MASTER.md` — sin enlaces entrantes; la sección 6 lo cita como fuente, por lo que esa mención debe actualizarse.
- `docs/PHASE_READINESS.md` — sin enlaces entrantes; histórico.
- `docs/compute/CAREER_5_PROGRESS.md` — sin enlaces entrantes; resumido en la sección 3.
- `apps/web/DEPLOY.md` — sin enlaces entrantes; conserva contenido APK/proxy único.
- `apps/web/landing.html` — sin enlaces entrantes y no se emite en el build (`apps/web/vite.config.ts:136-149`; ausente de `apps/web/dist/`). No requiere migración.

**No se borran todavía (enlaces activos o contenido único):**

- `docs/PRODUCTION_GATES.md` — enlazado desde `README.md:55`, `docs/README.md:10`, `docs/ARCHITECTURE.md:9`, `CHANGELOG.md:120` y `docs/GPU_BRIDGE.md:20`; su matriz G0–G20 no está consolidada.
- `docs/PRODUCTION_MASTER_PLAN.md` — enlazado desde `README.md:56`, `docs/README.md:9` y `docs/ARCHITECTURE.md:8`.
- `docs/PROJECT_PROGRESS.md` — enlazado desde `README.md:12,54`, `docs/README.md:7`, `docs/ARCHITECTURE.md:7`, `ROADMAP.md:5,67` y `CHANGELOG.md:9,119`; además se declara tablero vigente en su línea 321.
- `docs/compute/CAREER_2_PROGRESS.md` — referenciado en `CHANGELOG.md:99`.
- `docs/compute/CAREER_3_PROGRESS.md` y `docs/compute/CAREER_4_PROGRESS.md` — referenciados en `CHANGELOG.md:71` y `docs/architecture/ADR-009-axyron-compute.md:9`.
- `docs/compute/CAREER_6_PROGRESS.md` — referenciado en `docs/architecture/ADR-009-axyron-compute.md:11,160`.

**Contradicción detectada:** `docs/architecture/ADR-009-axyron-compute.md` está en la lista de no borrar de 8.3 y, a la vez, referencia `CAREER_3`, `CAREER_4` y `CAREER_6`. No se deben borrar esas bitácoras sin actualizar antes ADR-009 (y `CHANGELOG.md` para `CAREER_2`).

**`apps/api/src/routes/aee.ts`:** no es código muerto accidental. No está montado ni importado, pero contiene el guard explícito `410 legacy_aee_route_disabled` (`apps/api/src/routes/aee.ts:5-13`). No borrar sin decisión de seguridad.

**Dependencia de seguridad:** `.gitleaksignore:3` contiene un fingerprint de `docs/PRODUCTION_GATES.md:17`. Aunque el archivo se borre del árbol, la entrada debe conservarse porque el escaneo histórico de Gitleaks sigue viendo el commit que lo introdujo.

### 8.5 Acciones de propietario antes de borrar

| Archivo | Contenido imprescindible a migrar |
|---|---|
| `docs/PRODUCTION_GATES.md` | Matriz G0–G20 (líneas 11–31), reglas de autorizaciones/GPU y destino HF (33–57). La auditoría usa R01–R29; ambas numeraciones no son equivalentes. |
| `docs/PRODUCTION_100_MASTER.md` | Criterios de aceptación R01–R29 (18–46), grafo de dependencias (48–67) y “Current verified facts” (69–103). La sección 6 solo resume estado y bloqueo. |
| `docs/PROJECT_PROGRESS.md` | Estado ejecutivo y avance por dominio (315–351), evidencia F2 (373), `requeue()` (581–583) y cortes Compute recientes al final del archivo. Publicar un tablero sustituto antes de retirar el actual. |
| `AUDITORIA_P0_ESTATICA_AEE.md` | Hallazgos abiertos F2 (25), F3 (26), F5 (27), F6 (28) y F7 (29); no aparecen en esta auditoría. |
| `docs/PRODUCTION_STATUS.md` | Rotación obligatoria de `GPU_BRIDGE_WORKER_TOKEN` (13, 32) y bloqueos CORE: `AXYRON_CORE_LICENSE_RELEASE_READY` ausente y clave pública no provisionada (54–57). Migrar como acciones, sin valores de secretos. |
| `apps/web/DEPLOY.md` | Build APK/Capacitor (sección 5) y condiciones de proxy/rate limit: `TRUST_PROXY_HEADERS`, PostgreSQL y orden de cabeceras (sección 4). `DEPLOYMENT.md` no las cubre. |
| `docs/compute/CAREER_2/3/4/6_PROGRESS.md` | Evidencia detallada de migraciones, endpoints, flags y conteos de pruebas usada por ADR-009 y `CHANGELOG.md`; migrar o actualizar los enlaces. |
| `docs/PHASE_READINESS.md` | Matriz G0–G20 de readiness (2026-11-24); archivar si se decide conservar valor histórico. |
| `apps/web/landing.html` | Sin migración: variante superada; `index.html` ya contiene el mismo widget AdsKeeper. |

Antes de ejecutar los `git rm` de la fase B, actualizar los enlaces exactos listados en 8.4 en el mismo commit.

---

## 9. Plan para llegar a 100%

### Fase 0 — Cerrar seguridad y limpiar documentación

1. ~~Triar los 31 hallazgos de Gitleaks.~~ **Hecho:** 31 hallazgos triados y allowlist de 45 entradas.
2. ~~Rotar cualquier secreto real; justificar fixtures con allowlist estricta.~~ **Hecho:** no se encontró ningún secreto real; los fixtures están justificados.
3. ~~Poner `security` en verde.~~ **Hecho:** runs `48125933236`, `48803826234` y `48815251683` en `SUCCESS`.
4. Consolidar documentación y eliminar históricos aprobados.
5. Dejar un único tablero de estado y un único gate de producción.

### Fase 1 — Carrera 7: producto Compute para el usuario

1. Endpoints BYOK: crear, listar, rotar y revocar credenciales.
2. Cifrado AES-256-GCM con `MODEL_ENGINE_CREDENTIALS_KEY`.
3. Router de inferencia Free/BYOK/Premium sin fallback silencioso.
4. Chat con selector de modo y estados reales.
5. Portal de usuario Compute: catálogo, cuota, jobs, resultados.
6. Portal de contribuidor: nodo, agente, hardware, trabajos, recompensas.
7. Compute Credits de usuario y cuota.
8. E2E de los tres modos.

### Fase 2 — Carreras 2 y 4: ejecución real

1. Conectar agente al Controller.
2. Enrolamiento real y credenciales de dispositivo.
3. Descarga y verificación de artefactos en el agente.
4. Runtime aislado y supervisor.
5. Pruebas en Linux y Windows.
6. Job real de extremo a extremo con modelo aprobado.

### Fase 3 — Carreras 5 y 6: activación controlada

1. Definir política de cuotas Free.
2. Definir política de recompensas y límites.
3. Antifraude y detección de colusión.
4. Gasto de Compute Credits.
5. Activación gradual con flags.
6. Evidencia de producción.

### Fase 4 — Carrera 8: certificación

1. E2E de usuario y admin.
2. Observabilidad central, alertas y SLOs.
3. Pruebas de carga y rendimiento.
4. Restore/rollback con RPO/RTO.
5. Pruebas adversariales.
6. Legal, licencias y términos.
7. Gate final R29.

---

## 10. Autorización solicitada

La auditoría y este documento están listos. **No se ha borrado ni modificado código de producción en esta fase.**

Para continuar necesito autorización explícita para:

1. **Fase 0 (seguridad cerrada):** consolidar documentación y eliminar los archivos históricos aprobados; Gitleaks ya está verde.
2. **Carrera 7 (cadena técnica desplegada):** adaptador BYOK real, modelo Free elegible, integración en `chat.ts`, activación con flags y portal de contribuidor.
3. **Carreras 2 y 4:** conectar el agente y habilitar ejecución real.
4. **Carreras 5 y 6:** activar cuotas y créditos con política aprobada.
5. **Carrera 8:** E2E, observabilidad, restore, performance y certificación final.

**Orden recomendado:** Fase 0 → Carrera 7 → Carreras 2/4 → Carreras 5/6 → Carrera 8.

Si prefieres una secuencia estrictamente 1→8, también es posible, pero el producto Compute no será operativo hasta completar la Carrera 7.

**Pendiente de autorización:** adaptador BYOK real, activación de flags/credenciales, integración en `chat.ts`, E2E y limpieza documental.
