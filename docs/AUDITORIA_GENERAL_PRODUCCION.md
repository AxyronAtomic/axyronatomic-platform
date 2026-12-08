# Auditoría general de producción — AXYRON ATOMIC Platform

**Fecha de auditoría:** 2026-12-08  
**Rama:** `main`  
**Commit auditado:** `fd226189` (documentación)  
**Código desplegado en producción:** `e578e5ef`  
**Repositorio:** `AxyronAtomic/axyronatomic-platform`  
**Alcance:** backend, frontend, base de datos, despliegue, seguridad, operación y las ocho carreras de AXYRON COMPUTE.

---

## 1. Veredicto ejecutivo

**La plataforma está desplegada y responde, pero NO está certificada al 100% para producción.**

| Pregunta | Respuesta |
|---|---|
| ¿Producción está online? | Sí. API, web y admin responden `200`. |
| ¿El código desplegado es el HEAD auditado? | El código funcional es `e578e5ef`; `fd226189` es un commit solo de documentación y Railway lo marcó `SKIPPED`. |
| ¿CI está en verde? | El workflow `ci` está en `SUCCESS`; el workflow `security` está en **FAILURE** por Gitleaks. |
| ¿Se puede declarar producción 100%? | **No.** Hay gates de seguridad, E2E, observabilidad, restore, legal/licencias y ejecución real pendientes. |
| ¿Compute está operativo? | **No.** Las flags de ejecución, cuotas y créditos están apagadas; los endpoints de ejecución responden `503` fail-closed. |
| ¿El frontend de usuario Compute existe? | **No.** Solo existe administración de Compute de solo lectura. |

### Avance estimado de auditoría

Las cifras son estimaciones de implementación y certificación, no promedios históricos. “Implementado” significa que existe código verificable; “certificable” significa que existen pruebas y evidencia de producción suficientes.

| Área | Implementado | Certificable para producción | Lectura |
|---|---:|---:|---|
| Backend comercial (auth, billing, chat premium, admin, AEE, GPU Bridge) | 78% | 55% | Amplio y probado, pero con validaciones externas y E2E pendientes. |
| Frontend comercial (landing, auth, dashboard, chat, billing, admin) | 70% | 40% | Funciona, pero convive con dos frontends y no tiene portal Compute. |
| AXYRON COMPUTE (carreras 1–8) | 50% | 10% | Backend de control y ledger existen; ejecución real y UI de usuario faltan. |
| Seguridad y operación | 60% | 30% | Health, RBAC y auditoría existen; Gitleaks rojo, observabilidad y restore sin certificar. |
| **Global plataforma** | **65%** | **34%** | **No certificable como 100% todavía.** |

> No se debe confundir “desplegado” con “certificado”. Railway tiene servicios online, pero un despliegue exitoso no demuestra pagos reales, inferencia real, restore, seguridad adversarial ni aceptación legal.

---

## 2. Evidencia ejecutada en esta auditoría

### 2.1 CI y pruebas

- GitHub Actions `ci`, run `48060600816`, commit `fd226189`: **SUCCESS**.
- El workflow `ci` ejecuta:
  - instalación con `npm ci`;
  - guard de imports edge;
  - typecheck de todos los workspaces;
  - tests de todos los workspaces;
  - build de todos los workspaces;
  - dry-run de Cloudflare Workers;
  - integración PostgreSQL aislada.
- Suite local de `@axyron/api`: **216 tests, 214 pass, 0 fail, 2 skipped**. Los 2 skipped son los tests PostgreSQL environment-gated ya conocidos.
- Typecheck de `@axyron/db`, `@axyron/api` y `@axyron/web`: **3/3 OK**.
- Build web: **PASS**.

### 2.2 Seguridad

- GitHub Actions `security`, run `48060600679`, commit `fd226189`: **FAILURE**.
- El job de dependencias y SBOM terminó en **SUCCESS**.
- El job de Gitleaks terminó en **FAILURE** con **31 hallazgos**:
  - 25 `generic-api-key`;
  - 1 `jwt`;
  - 5 `private-key`.
- Los hallazgos están concentrados en tests, documentación, `data/domain` y `evidence/gpu-training-prep`.
- **No se ha determinado todavía si son fixtures de prueba o secretos reales.** Hasta completar el triaje, el gate de seguridad está **ROJO**.
- No se deben imprimir valores; el reporte de CI es redactado. Cualquier secreto real debe rotarse, no solo ignorarse.

### 2.3 Despliegue y salud

- API, web y admin desplegados desde `e578e5ef` con estado `SUCCESS` en Railway.
- `GET https://api.axyronatomic.com/api/system/live`: **200**.
- `GET https://api.axyronatomic.com/api/system/ready`: **200**.
- `https://axyronatomic.com`: **200**.
- `https://admin.axyronatomic.com/admin`: **200**.
- `GET /api/admin/compute/summary`: **200** con `credits.enabled=false`, `maxRewardAmount=1000000`, cuentas/recompensas/ledger en cero.
- `GET /api/compute/credits`: **503 `compute_credits_disabled`**.
- `GET /api/admin/compute/rewards`: **503 `compute_credits_disabled`**.
- `POST /api/admin/compute/rewards`: **503 `compute_credits_disabled`**.
- No aparece `postgres_migration_failed` en la ventana de arranque revisada.

### 2.4 Base de datos

- 67 migraciones PostgreSQL en `packages/db/migrations/sql`.
- 57 migraciones espejo SQLite en `packages/db/src/migrator.ts`.
- Migraciones `0061`, `0062`, `0063` y `0064` validadas en PostgreSQL real con `ROLLBACK`.
- Existen prefijos numéricos repetidos (`0030`, `0033`, `0034`) con nombres distintos; no son IDs duplicados, pero deben revisarse para evitar ambigüedad operativa.
- La paridad PostgreSQL/SQLite no es 1:1; hay migraciones PostgreSQL que no tienen espejo SQLite explícito. Esto es deuda técnica y riesgo de deriva.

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

**Estado: la brecha más grande del producto.**

| Backend | Frontend | Producción |
|---|---|---|
| `PARCIAL BAJO` | `FALTA` | `NO` |

**Listo**
- `packages/ai-model-engine` con contratos para `free_shared`, `byok` y `premium`.
- Validación de modos de acceso y referencias opacas de credencial.
- Cifrado AES-256-GCM para secretos BYOK en `model-engine-credentials.ts`.
- Motor transaccional de cuotas en `model-engine-quotas.ts`.
- Chat premium actual con NanoGPT, reservas, ledger comercial y jobs durables.

**Parcial**
- El motor de cuotas y credenciales BYOK no está conectado a endpoints HTTP.
- `GET /api/chat/models` solo devuelve catálogo NanoGPT premium.
- El chat no tiene selector Free/BYOK/Premium.
- No hay rutas BYOK para guardar, listar, rotar o revocar credenciales.
- No hay router de inferencia Free/BYOK.
- No hay fallback silencioso, correcto, pero tampoco hay flujo alternativo.

**Falta**
- Endpoints BYOK con cifrado, auditoría y aislamiento por usuario.
- Endpoints de credenciales de proveedor y verificación.
- Router de inferencia por modo.
- Chat con selección de modo y mensajes de estado reales.
- Portal de usuario Compute: catálogo, cuota, jobs, resultados y créditos.
- Portal de contribuidor: nodo, agente, hardware, trabajos y recompensas.
- Integración con planes y entitlements sin duplicar suscripciones.
- E2E de Free/BYOK/Premium.

**Conclusión:** sin Carrera 7 no hay producto Compute para el usuario. Es la prioridad funcional más visible.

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
- Gitleaks está rojo.
- No hay revisión legal/IP.

**Falta**
- Cerrar Gitleaks con triaje y allowlist justificada o rotación.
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
| R03 Security Hardening | `PARCIAL` | Gitleaks rojo y pruebas adversariales pendientes. |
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
| R25 Dependencies / Supply Chain | `PARCIAL ALTO` | npm audit/SBOM verdes; Gitleaks rojo. |
| R26 Legal / IP | `BLOQUEADO` | Revisión humana/legal. |
| R27 Documentation | `PARCIAL` | Documentos contradictorios y duplicados. |
| R28 Release Hardening | `PARCIAL` | Faltan pruebas de release y restore. |
| R29 Final Production Gate | `FALTA` | Depende de R01–R28. |

---

## 7. Hallazgos críticos

### Crítico

1. **Gitleaks en FAILURE.** 31 hallazgos sin triaje. No se puede certificar seguridad ni producción mientras el workflow esté rojo.
2. **No hay inferencia real certificada.** NanoGPT existe, pero no hay evidencia de ejecución real de proveedor, coste, latencia y liquidación.
3. **No hay ejecución Compute real.** El scheduler, artefactos y worker existen, pero no hay un job ejecutado de extremo a extremo.
4. **No hay portal Compute de usuario.** El producto no se puede usar desde el frontend.
5. **No hay restore/rollback certificado.** Un incidente de base de datos no tiene evidencia de recuperación.

### Alto

6. **Dos frontends y dos admins.** Legacy y React conviven; aumenta el riesgo de divergencia y bugs.
7. **No hay E2E de navegador.** Los flujos críticos no están probados como usuario real.
8. **No hay observabilidad central.** Health/ready no sustituyen métricas, alertas y SLOs.
9. **No hay pruebas de carga.** No se conoce el límite de la API, DB, colas ni frontend.
10. **No hay revisión legal/IP.** Licencias de modelos, términos de nodos y privacidad siguen abiertas.
11. **Paridad PostgreSQL/SQLite incompleta.** 67 migraciones PG frente a 57 SQLite.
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

**No se ha eliminado ningún archivo en esta auditoría.** Esta sección es el plan de limpieza; se ejecutará solo con autorización.

### 8.1 Candidatos a eliminar del árbol de trabajo

Git conserva el historial, por lo que eliminar del árbol no destruye la evidencia histórica. Aun así, primero se consolida el contenido en este documento.

| Archivo | Motivo | Acción propuesta |
|---|---|---|
| `AUDITORIA_P0_ESTATICA_AEE.md` | Auditoría histórica superada. | Eliminar tras consolidar. |
| `docs/PRODUCTION_STATUS.md` | Estado del 2026-11-30, obsoleto. | Eliminar tras consolidar. |
| `docs/PRODUCTION_100_MASTER.md` | Matriz R01–R29 útil, pero duplicada. | Consolidar en este MD y en un gate único; eliminar. |
| `docs/PRODUCTION_GATES.md` | Solapa con la matriz anterior. | Consolidar; eliminar. |
| `docs/PRODUCTION_MASTER_PLAN.md` | Plan histórico duplicado. | Consolidar; eliminar. |
| `docs/PHASE_READINESS.md` | Estado de fases desactualizado. | Consolidar; eliminar. |
| `docs/PROJECT_PROGRESS.md` | Bitácora cronológica extensa; no es tablero vigente. | Reemplazar por estado actual y archivar/eliminar. |
| `docs/compute/CAREER_2_PROGRESS.md` | Progreso histórico de carrera. | Consolidar y eliminar del árbol. |
| `docs/compute/CAREER_3_PROGRESS.md` | Progreso histórico de carrera. | Consolidar y eliminar del árbol. |
| `docs/compute/CAREER_4_PROGRESS.md` | Progreso histórico de carrera. | Consolidar y eliminar del árbol. |
| `docs/compute/CAREER_5_PROGRESS.md` | Progreso histórico de carrera. | Consolidar y eliminar del árbol. |
| `docs/compute/CAREER_6_PROGRESS.md` | Progreso histórico de carrera. | Consolidar y eliminar del árbol. |
| `apps/web/DEPLOY.md` | Describe Nginx y `app.axyronatomic.com`, no el despliegue Railway actual. | Reemplazar por guía Railway; eliminar. |
| `apps/web/landing.html` | No está en `build.rollupOptions.input`; duplica la landing. | Verificar que no se sirve; eliminar. |
| `apps/api/src/routes/aee.ts` | No montado ni importado; código muerto. | Eliminar tras verificar referencias. |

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

---

## 9. Plan para llegar a 100%

### Fase 0 — Cerrar seguridad y limpiar documentación

1. Triar los 31 hallazgos de Gitleaks.
2. Rotar cualquier secreto real; justificar fixtures con allowlist estricta.
3. Poner `security` en verde.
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

1. **Fase 0:** cerrar Gitleaks, consolidar documentación y eliminar los archivos históricos aprobados.
2. **Carrera 7:** crear los endpoints BYOK, el router Free/BYOK/Premium, el portal Compute de usuario y el portal de contribuidor.
3. **Carreras 2 y 4:** conectar el agente y habilitar ejecución real.
4. **Carreras 5 y 6:** activar cuotas y créditos con política aprobada.
5. **Carrera 8:** E2E, observabilidad, restore, performance y certificación final.

**Orden recomendado:** Fase 0 → Carrera 7 → Carreras 2/4 → Carreras 5/6 → Carrera 8.

Si prefieres una secuencia estrictamente 1→8, también es posible, pero el producto Compute seguirá sin ser visible para el usuario hasta la Carrera 7.

**Pregunta de autorización:** ¿empiezo por la Fase 0 (seguridad + limpieza + consolidación documental) y después Carrera 7, o quieres que siga la secuencia 1→8?
