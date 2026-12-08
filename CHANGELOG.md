# Estado de cambios vigente

Este archivo no mantiene una cronología de conversaciones, intentos o porcentajes. La historia completa y verificable de cambios está en Git.

## Corte 2026-11-23

- Documentación de proyecto consolidada alrededor de un único tablero vigente.
- Eliminadas referencias de estado obsoletas y contradicciones entre README, roadmap y progreso.
- El progreso por dominio se mantiene en \`docs/PROJECT_PROGRESS.md\`; el global queda pendiente de cálculo ponderado verificable.
- La documentación de plataforma mantiene separado el repositorio privado del modelo nativo.
- Se conserva la política vigente de GPU.ai y las autorizaciones independientes de entrenamiento, evaluación y publicación.
- La documentación técnica de inferencia refleja el fencing de claim token en las transacciones de settlement/release; la matriz end-to-end sigue pendiente de ejecución.

## Carrera 6 — Compute Credits (corte parcial, 2026-12-07)

- Se añadió la migración dual `0064_compute_credits` (PostgreSQL + espejo SQLite) con `compute_credit_accounts`, `compute_credit_rewards` y `compute_credit_ledger`. El ledger es independiente del comercial `credit_ledger`.
- Las recompensas solo se crean para jobs `succeeded`. El destinatario es siempre el `owner_user_id` del nodo asignado, resuelto en servidor; el caller no elige el receptor.
- Estados de recompensa `pending`, `credited`, `rejected`, `reversed`, con motivo obligatorio y auditoría administrativa existente.
- Idempotencia: una recompensa por job (`job_id` único), `idempotency_key` único, y asientos de ledger con claves deterministas `reward:<id>:credit` y `reward:<id>:reversal`; los reintentos no duplican saldo.
- Límite máximo de recompensa: 1.000.000 unidades internas. La reversión no permite saldo negativo (`WHERE balance >= amount`).
- Endpoints administrativos `POST/GET /api/admin/compute/rewards`, `GET /api/admin/compute/rewards/:id`, `POST /api/admin/compute/rewards/:id/credit`, `.../reject` y `.../reverse`, con `requireAdmin` y `auditAdminAccess`.
- Endpoint de usuario `GET /api/compute/credits`, autenticado y limitado a la propia cuenta.
- Flag fail-closed `AXYRON_COMPUTE_CREDITS_ENABLED=false` por defecto.
- El resumen admin (`GET /api/admin/compute/summary`) incluye `credits` con `enabled`, límite, cuentas, recompensas y ledger.
- Sin recompensa automática por uptime ni por job sin revisión administrativa; sin gasto de créditos ni conversión a dinero; el ledger comercial no se modifica.
- Verificación ejecutada: typecheck de `@axyron/db`, `@axyron/api` y `@axyron/web` 3/3 OK; prueba `apps/api/src/compute-node-runtime.test.ts` 7/7 pass; suite completa de API 216 tests, 214 pass, 0 fail, 2 skipped.
- Migración `0064` validada en PostgreSQL real dentro de una transacción con `ROLLBACK`: 3 tablas, 13 índices, constraints y rollback total. Script temporal y proxy TCP eliminados.
- Revisión de seguridad aplicada: vista de usuario sin IDs internos, mutaciones con `admin:write`, `idempotencyKey` vacío normalizado, fallback de carrera PostgreSQL, 413 para payload demasiado grande, distinción 404/503 y orden estable.
- Commit `e578e5ef` desplegado en Railway: API `4688130d-40a3-49d9-ac21-6728845a54b7`, web `7a9bfdbd-c79d-4610-a9cf-158717f68679` y admin `cb405270-7889-435b-b61c-b1ee80e0ff86`, todos `SUCCESS`. GitHub Actions `ci` run `48057550734`: SUCCESS.
- Producción verificada con `AXYRON_COMPUTE_CREDITS_ENABLED=false`: resumen 200 con `credits.enabled=false`; rewards, créditos de usuario y creación de recompensa responden 503 `compute_credits_disabled`; live/ready/web/admin 200.
- Pendiente: activación comercial y política de gasto de créditos.

## Carrera 5 — Cuotas Free diarias y mensuales (corte parcial, 2026-12-07)

- Se añadió la migración dual `0063_compute_free_quota` (PostgreSQL + espejo SQLite) con buckets por usuario/ventana, reservas por job y relación reserva–bucket.
- La cuota Free se reserva en la misma transacción que crea el job. Si la reserva falla, el job no se crea.
- Se aplican ventanas UTC diaria y mensual y se consume la que se agote primero.
- La reserva se libera en fallo terminal, cancelación o expiración; se liquida solo cuando el job termina `succeeded`.
- La idempotencia del enqueue no consume una segunda reserva.
- Los límites se leen solo de `AXYRON_COMPUTE_FREE_DAILY_JOBS` y `AXYRON_COMPUTE_FREE_MONTHLY_JOBS`. Si faltan o son inválidos, el enqueue falla cerrado; no hay cifras por defecto.
- Se añadieron `POST /api/compute/jobs`, `GET /api/compute/jobs/quota` y `GET /api/compute/jobs/:id` para usuarios autenticados, detrás de `AXYRON_COMPUTE_USER_JOBS_ENABLED` y `AXYRON_COMPUTE_FREE_QUOTA_ENABLED`.
- El plan se resuelve desde `subscriptions`; no se creó un segundo modelo de suscripción, facturación o créditos. Los planes no Free se rechazan explícitamente hasta definir la política comercial.
- El enqueue administrativo no consume cuotas Free.
- El resumen administrativo y los paneles Compute muestran el estado de las cuotas y conteos reales de reservas.
- Verificación ejecutada: typecheck de `@axyron/db`, `@axyron/api` y `@axyron/web` OK; build web OK; suite completa de API 213 pasan, 0 fallan, 2 omitidas; prueba nueva de cuotas Free OK; migración `0063` validada en PostgreSQL real dentro de una transacción con `ROLLBACK`. El proxy TCP temporal se eliminó. No hay frontend de usuario, Compute Credits, política de planes pagados ni ejecución real.
- Commit `ad6cc7db` desplegado en Railway: API `3fde0b0d-bdc9-4962-a909-6ab5d63ba6f6`, web `bfa34a8b-7b2f-41c5-aba8-1e0d2d847071` y admin `003a0919-826d-4055-b38f-bb8346e39c5d`, todos `SUCCESS`.
- `AXYRON_COMPUTE_USER_JOBS_ENABLED=false` y `AXYRON_COMPUTE_FREE_QUOTA_ENABLED=false` configuradas en producción. El resumen admin responde con cuota apagada; el enqueue de usuario responde `503 compute_jobs_disabled`; no hay `postgres_migration_failed` en la ventana de arranque.

## Carrera 4B — Manifiestos de artefacto y compuerta de scheduler (corte parcial, 2026-12-07)

- Se añadió la migración dual `0062_compute_artifacts` (PostgreSQL + espejo SQLite) con `compute_artifacts`.
- Un manifiesto registra modelo, SHA-256, tamaño, `storageKey`, estado, verificador, fecha, motivo de revocación y metadatos. El índice único `(model_id, artifact_sha256)` evita duplicados.
- Un manifiesto solo se registra si su SHA-256 coincide con el declarado por el modelo y su tamaño coincide cuando el modelo lo declara. La verificación y la revocación son actos administrativos auditados.
- Se añadieron `GET /api/admin/compute/artifacts`, `POST /api/admin/compute/models/:id/artifacts`, `POST /api/admin/compute/artifacts/:id/verify` y `POST /api/admin/compute/artifacts/:id/revoke`.
- Se añadió la flag fail-closed `AXYRON_COMPUTE_ARTIFACTS_ENABLED`, desactivada por defecto. El scheduler no asigna jobs si está apagada y, cuando está encendida, exige un manifiesto `verified` cuyo SHA-256 coincide con el modelo.
- El worker recibe `artifact: { id, sha256, sizeBytes, storageKey }` solo al reclamar el job. No se descarga ni se ejecuta el artefacto.
- El resumen administrativo y los paneles Compute muestran conteos de artefactos y el estado de la flag.
- Verificación ejecutada: typecheck de `@axyron/api` OK; 5/5 pruebas de Compute; migración `0062` validada en PostgreSQL real dentro de una transacción con `ROLLBACK` (tabla e índices confirmados) y en SQLite. El proxy TCP temporal se eliminó. No hay firma criptográfica, descarga, runtime aislado, ejecución real ni cuotas Free conectadas.

## Carrera 3A/4A — Compute Controller credentials and Model Registry (corte parcial, 2026-12-06)

- Se añadieron migraciones duales `0059_compute_node_runtime` y `0060_compute_model_registry` (PostgreSQL + espejo SQLite).
- Se añadieron credenciales de worker por nodo con hash SHA-256 en reposo, prefijo identificable, expiración configurable, rotación y revocación. El token en claro se entrega una sola vez y solo para nodos aprobados.
- La suspensión/revocación administrativa y la revocación del propietario invalidan credenciales activas. Un nodo suspendido o revocado no puede autenticarse aunque conserve un token antiguo.
- Se añadieron endpoints de worker para estado, heartbeat y capacidades reportadas. El heartbeat actualiza `last_heartbeat_at_ms` de forma transaccional y nunca habilita ejecución (`executionEnabled: false`).
- Se añadió read model administrativo real: resumen, listado de nodos y detalle con capacidades, heartbeats, credenciales y eventos. Las transiciones administrativas usan `auditAdminAccess`.
- Se añadió el Model Registry con estados `pending_review`/`approved`/`disabled`. La aprobación exige licencia verificada, evidencia, SHA-256, tamaño, contexto, VRAM mínima y runtime; un cambio material revoca la aprobación.
- El catálogo de usuario solo muestra modelos aprobados y con licencia verificada; no expone evidencia de licencia ni identificadores internos.
- Se añadieron flags fail-closed `AXYRON_COMPUTE_ENABLED`, `AXYRON_COMPUTE_WORKER_API_ENABLED` y `AXYRON_COMPUTE_MODEL_REGISTRY_ENABLED`, todas desactivadas por defecto.
- Verificación ejecutada en SQLite: typecheck de `@axyron/db` y `@axyron/api` OK; 4/4 pruebas nuevas y 4/4 pruebas de enrolamiento existentes. PostgreSQL no se ejecutó en este entorno. No hay scheduler, cola, ejecución de modelos, distribución de artefactos, cuotas Free conectadas, frontend Compute ni despliegue.
- Ver `docs/compute/CAREER_3_PROGRESS.md` y `docs/compute/CAREER_4_PROGRESS.md`.

## Carrera 8A — Observabilidad administrativa de Compute (corte 2026-12-06)

- Se añadió al panel administrativo canónico `apps/web/src/pages/Admin.tsx` una sección **Compute Network** de solo lectura.
- Se añadió la misma sección al panel legacy que sirve producción en `admin.axyronatomic.com/admin` (`apps/web/admin.js` + `apps/web/admin-data.js`), para que la observabilidad esté disponible sin migrar el panel completo en este corte.
- Ambas secciones consumen datos reales de `/api/admin/compute/summary`, `/nodes`, `/models` y `/jobs?limit=50`.
- Muestran nodos online/total, modelos aprobados/total, jobs en cola/total, leases activos, credenciales activas, estado fail-closed de jobs, nodos con runtime/VRAM/heartbeat, catálogo de modelos y jobs con intentos, nodo asignado y error.
- No crean una segunda aplicación, no modifican datos, no encolan jobs y no activan ejecución de modelos.
- Verificación ejecutada: typecheck de `apps/web` OK, sintaxis de `admin.js`/`admin-data.js` OK y build de producción de `@axyron/web` OK; el bundle `admin-*.js` contiene la vista y el endpoint `compute/summary`.

## Carrera 3B — Compute jobs, scheduler, leases and fencing (corte 2026-12-06)

- Se añadió la migración dual `0061_compute_jobs` (PostgreSQL + espejo SQLite) con `compute_jobs` y `compute_job_events`.
- Se añadió una cola de trabajos con estados `queued`, `leased`, `running`, `succeeded`, `failed`, `cancelled`, `expired` y `outcome_unknown`, prioridad, idempotencia por usuario, intentos y presupuesto de reintentos.
- El scheduler solo asigna modelos `approved` con licencia verificada a nodos `approved`, online, con runtime compatible y VRAM suficiente. En PostgreSQL usa `FOR UPDATE SKIP LOCKED`; en SQLite usa transacción inmediata.
- Cada asignación crea un lease con token aleatorio (hash SHA-256 en reposo) y un `fencing_token` monotónico que invalida resultados de leases anteriores.
- El worker puede hacer polling, renovar lease, reportar resultado o fallo. El resultado es idempotente por fencing token; un lease expirado se reencola de forma acotada o termina en `expired`.
- La cancelación administrativa impide que un worker complete un job cancelado.
- Se añadieron endpoints administrativos de jobs (`GET /jobs`, `GET /jobs/:id`, `POST /jobs`, `POST /jobs/:id/cancel`) y el resumen muestra conteos reales de jobs.
- El listado y detalle administrativos no exponen prompt ni resultado; solo metadatos, tiempos, intentos y errores. El worker recibe el `request` únicamente al reclamar el job.
- Se añadió la flag fail-closed `AXYRON_COMPUTE_JOBS_ENABLED`, desactivada por defecto, y `AXYRON_COMPUTE_LEASE_TTL_SECONDS=120`.
- Verificación ejecutada en SQLite: typecheck de `@axyron/db` y `@axyron/api` OK; 5/5 pruebas de Compute (incluida la nueva de scheduler/leases/fencing) y 4/4 pruebas de enrolamiento existentes. La migración `0061` se validó contra PostgreSQL real dentro de una transacción con `ROLLBACK`. No hay ejecución real de runtime, distribución de artefactos, cuotas Free conectadas ni frontend Compute.

## Carrera 2 — AXYRON Compute Node Agent (corte parcial, 2026-12-05)

- Se añadió el workspace local de perfilado y política opt-in en \`workers/compute-node-agent\`.
- El agente permanece desactivado por defecto; la activación requiere consentimiento explícito y puede deshabilitarse/revocarse localmente.
- Se añadieron pruebas de política y perfilado, no ejecutadas, e instaladores per-user iniciales para Windows y Linux. El cliente aún no se conecta al Controller ni ejecuta trabajos; ver \`docs/compute/CAREER_2_PROGRESS.md\`.
- Sin cambios al worker GPU.ai, GPU Bridge, ledger comercial, backend, base de datos o frontend.
- Se endureció la persistencia local: validación estructural, tamaño máximo, protección contra symlink cuando está soportada, escritura temporal exclusiva/aleatoria y permisos POSIX.
- Se añadió \`runtime-check\` como diagnóstico fail-closed de agenda, telemetría y prerrequisitos de aislamiento. No ejecuta trabajos y mantiene los lanzamientos bloqueados; el throttling GPU, watchdog térmico, bandwidth enforcement y sandbox executor siguen pendientes.
- Se añadió un contrato declarativo local para validar envelopes de inferencia con IDs, nonce, expiración, runtimes permitidos y presupuestos acotados. Rechaza campos ejecutables/arbitrarios y nunca lanza procesos; no sustituye la cola durable, protección anti-replay, Model Registry ni executor.
- Se corrigió la separación de controladores cgroup v2 y se endureció la validación de claves de la política local para rechazar campos desconocidos.
- Se añadieron pruebas del contrato supervisor; no ejecutadas. No se modificó infraestructura ni se desplegó manualmente.
- Se amplió el diagnóstico Linux para revisar namespaces visibles, jerarquía y controladores cgroup v2, archivos de límites y permisos candidatos del cgroup actual. El diagnóstico es de solo lectura; no demuestra delegación ni crea cgroups.
- La comprobación de bubblewrap ahora trata timeout, error y salida no cero como no disponible, en vez de inferir disponibilidad a partir de cualquier error.
- Se añadió un gestor cgroup v2 Linux que exige una raíz delegada explícita y propiedad del usuario, valida controladores cpu/memory/pids, aplica límites a cgroups hijos vacíos, verifica propietario, comprueba por lectura posterior que los límites de CPU/RAM/PIDs coinciden con lo solicitado y solo inspecciona/elimina grupos creados por la instancia actual del gestor y no poblados; evita tratar un nombre con prefijo conocido como prueba de propiedad. No adjunta procesos ni ejecuta inferencia; pruebas añadidas pero no ejecutadas.
- Se añadió `cgroup-check` de solo lectura para inspeccionar la raíz delegada configurada. No se modificó la jerarquía cgroup del host ni se ejecutó provisión real.
- El verificador de manifiestos ahora exige JSON canónico byte a byte, rechazando claves duplicadas y codificaciones alternativas antes de validar la firma.
- Se añadió un verificador local de manifiestos de modelo firmados con Ed25519 y artefactos SHA-256, con validación estricta de licencia declarada, runtime, expiración, tamaño, nombre seguro y estabilidad del archivo durante la lectura. La clave pública requiere un fingerprint SHA-256 DER/SPKI independiente, comparado en tiempo constante; la firma usa separación de dominio específica del manifiesto; aún falta el bootstrap protegido y la rotación de claves. No está conectado a una clave pública fijada ni autoriza ejecución; pruebas añadidas, no ejecutadas.
- Se añadió un diario local de trabajos validados con lock exclusivo, persistencia fsync, cadena SHA-256 y protección de replay por nonce/job ID. Se serializan escrituras concurrentes dentro del proceso y se validan duplicados/transiciones antes de persistir. Si falla una escritura ya iniciada o su fsync, la instancia se bloquea para evitar anexar datos detrás de un registro parcial o incierto. La API no puede marcar trabajos como running ni ejecutarlos; la cadena detecta alteraciones, pero no resiste a un administrador local que reescriba todo el archivo. `job-state-check` verifica el journal. Se añadió prueba de concurrencia, no ejecutada.

## Fuente de verdad

- Código y migraciones para comportamiento implementado.
- Tests y CI asociados al commit para resultados de validación.
- ADRs para decisiones arquitectónicas.
- \`docs/PROJECT_PROGRESS.md\` para estado actual.
- \`docs/PRODUCTION_GATES.md\` para aceptación y producción.

No interpretar esta nota como prueba de tests ejecutados ni de despliegue productivo.

- Se añadió verificación local fail-closed de binarios runtime `llama.cpp`/`vllm` mediante política local y SHA-256 fijado fuera de los envelopes. Comprueba ruta canónica, archivo ejecutable, permisos POSIX, propietario opcional, tamaño y estabilidad durante el hash. No ejecuta binarios; Windows queda bloqueado hasta un verificador nativo Authenticode/ACL. Política/bootstrap, protección TOCTOU del executor e integración con Controller siguen pendientes; pruebas añadidas pero no ejecutadas.

- Se añadió verificación de releases runtime firmados: manifiesto JSON canónico Ed25519 con separación de dominio, fingerprint DER/SPKI independiente, versión, tamaño, hash y vigencia acotados. La comprobación conjunta valida el binario local desde una ruta configurada localmente; nunca obtiene rutas desde jobs/manifiestos y mantiene `launchAllowed: false`. No implementa bootstrap autenticado, almacenamiento protegido/rotación de claves, verificación de dependencias ni ejecución. Windows sigue bloqueado; pruebas añadidas, no ejecutadas.

- Se incorporó un almacén local de trust anchor runtime en POSIX: aprovisionamiento explícito de clave Ed25519 con fingerprint DER/SPKI confirmado fuera de banda, creación exclusiva sin sobrescritura, permisos/ownership restrictivos y validación del registro canónico en cada lectura. Se añadieron comandos `trust-init`, `trust-status` y `runtime-trust-check`, que enlazan la verificación de manifiestos/binarios al ancla local sin aceptar claves de trabajos remotos. No protege frente a compromiso del mismo usuario/root/administrador, no implementa rotación/revocación ni bootstrap remoto; Windows queda bloqueado hasta verificación ACL nativa. Tests añadidos, no ejecutados.

- AXYRON Compute Node Agent: se añadieron rotación y revocación local del trust anchor runtime mediante transiciones canónicas firmadas por la clave Ed25519 actualmente fijada. La rotación exige fingerprint nuevo confirmado, generación incremental y ventana de vigencia máxima de siete días; las escrituras usan lock exclusivo, relectura bajo lock, archivo temporal, fsync y rename atómico. La revocación deja el agente en estado fail-closed. No hay protección TPM/anti-rollback frente al mismo usuario/root ni revocación global; Windows sigue bloqueado por falta de ACL nativas. Tests añadidos, no ejecutados.

- AXYRON Compute Node Agent: `runtime-check` ahora agrega admisión local, aislamiento, preflight cgroup v2 delegado y estado del trust anchor en un informe de readiness con bloqueos explícitos. El resultado nunca autoriza ejecución: siguen pendientes Controller job auth, Model Registry allowlist, binding job-runtime, sandbox auditado, supervisor/start gate, throttling GPU, enforcement de ancho de banda y watchdog térmico. No crea procesos, cgroups ni ejecuta runtimes. Tests añadidos, no ejecutados.


- AXYRON Compute Node Agent: se añadió una primitiva Linux para adjuntar a un cgroup un hijo directo que ya está detenido. Verifica identidad /proc (PID/starttime, PPID, UID y estado), membresía posterior y que el proceso siga detenido. No crea ni reanuda procesos; resumeAllowed permanece en false. Se documentó que aún no sustituye al start gate nativo, sandbox ni supervisor de ciclo de vida. Tests añadidos, no ejecutados.

- AXYRON Compute Node Agent: se añadió un helper nativo Linux `native/linux-start-gate.c` y Makefile endurecido. Crea un hijo inerte con `fork`, configura `PR_SET_PDEATHSIG`, lo detiene con `SIGSTOP`, verifica el estado con `waitpid` y comunica PID/PPID para el acoplamiento posterior a cgroups. No acepta argumentos, no contiene `exec`, no ofrece liberación y solo aborta/recolecta el hijo. El helper no es un sandbox ni ejecutor. Fuente y receta añadidas; no compiladas ni ejecutadas.

- AXYRON Compute Node Agent: se añadió `src/native-start-gate-bridge.mjs` para coordinar un helper Linux ya iniciado con el gestor cgroup. Valida el registro PID/PPID, provisiona y verifica límites, adjunta el hijo detenido, ordena abortar/recolectar, confirma que el cgroup quedó vacío y elimina solo el grupo vacío de la instancia. No acepta rutas/comandos, no reanuda procesos y no ejecuta workloads. El bootstrap confiable del helper y la validación operativa en host Linux delegado siguen pendientes; no se ejecutaron pruebas.

- AXYRON Compute Node Agent: se cerró una condición de carrera en el start gate nativo. El PID del padre ahora se captura antes de `fork` y se compara después de configurar `PR_SET_PDEATHSIG`, de modo que un hijo que detecte la desaparición del padre durante esa ventana termina antes de quedar detenido. El puente Node envía un byte de aborto explícito y fuerza el cierre del helper si falla el canal o expira la espera; el hijo conserva `PDEATHSIG` como limpieza de último recurso.

- El puente del start gate Linux ahora verifica después del aborto que el proceso hijo original ya no existe, comparando PID y `starttime` de `/proc` para distinguir la reutilización legítima del PID. Si el proceso original sigue presente o la evidencia no puede leerse, falla cerrado. Se añadieron pruebas unitarias, no ejecutadas; no se habilitó ejecución de workloads.

- Se corrigió la validación decimal del `starttime` capturado por el puente nativo y se añadió un caso de prueba para valores malformados (tests no ejecutados). El helper Linux ahora usa `read(2)` con reintento correcto ante `EINTR`; EOF, entrada o error continúan terminando en aborto. El helper no fue compilado ni ejecutado.

- El `Makefile` del helper Linux separa los flags obligatorios de hardening de `CFLAGS` y `LDFLAGS` del entorno, evitando que overrides ordinarios eliminen silenciosamente stack protector, FORTIFY, PIE, no-common y RELRO/NOW. No se compiló el helper.

- AXYRON Compute Node Agent: se añadió un prototipo Linux de bootstrap descriptor-bound. El launcher fija el directorio de instalación al compilar, abre helper con `openat2` sin symlinks, copia desde el descriptor abierto a un memfd, calcula SHA-256 contra un digest embebido en el build, sella el memfd, valida ELF nativo y ejecuta ese descriptor mediante `execveat(AT_EMPTY_PATH)`; además cierra descriptores heredados no estándar. No se ejecuta la ruta original después del hash. Requiere paquete/launcher autenticado por un canal independiente, no implementado; el target no instala ni firma binarios. No compilado ni probado, no habilita workloads ni constituye una raíz de confianza de producción.

- AXYRON Compute Node Agent: el prototipo Linux ahora rechaza instalaciones per-user y exige que el launcher en ejecución, cada componente del directorio de instalación y el helper sean root-owned y no escribibles por grupo/otros. El launcher recorre el path sin symlinks, solicita memfd ejecutable y sellos de ejecución, usa permisos de memfd ejecutables, fija el directorio de trabajo y falla cerrado si faltan esas capacidades del kernel. La confianza sigue dependiendo de un proceso de instalación/paquete del sistema autenticado; no hay verificación de firma de paquete dentro del launcher. No compilado ni probado.

- AXYRON Compute Node Agent: el bootstrap Linux ahora valida también el directorio padre del propio launcher a partir de `/proc/self/exe`, recorriendo cada componente con `openat2` y exigiendo propiedad root y ausencia de escritura por grupo/otros. Esto es defensa en profundidad; la autenticidad inicial sigue dependiendo de un paquete o proceso de instalación del sistema confiable. No compilado ni probado.

- AXYRON Compute Node Agent: el launcher Linux comprueba `uid_map` y `gid_map` y rechaza user namespaces rootless donde UID/GID 0 no se mapea a ID host 0, evitando confiar únicamente en propietarios `root` virtuales de un namespace sin privilegios host. No compilado ni probado.

- AXYRON Compute Node Agent: el bootstrap Linux valida ELF64 little-endian, OSABI Linux/none, ABI version, arquitectura objetivo, tipo ELF, tamaño de cabecera y límites de la tabla de program headers antes de ejecutar el memfd verificado. No compilado ni probado.

- AXYRON Compute Node Agent: se añadió staging de paquete Debian mediante `make package-deb`, con CLI, helper abort-only y bootstrap bajo `/usr/lib/axyron-compute-node-agent`, ownership root en el archivo del paquete y entrypoint CLI. El paquete generado es unsigned y no se considera un release confiable; firma de repositorio APT, procedencia y pruebas de instalación siguen pendientes. No se ejecutó el target.

- AXYRON Compute Node Agent: el empaquetado Debian ahora compila un bootstrap separado con el directorio `/usr/lib/axyron-compute-node-agent` fijado en el binario y crea el directorio de salida del paquete. Evita incluir accidentalmente un launcher de desarrollo con otra ruta embebida. No se ejecutó el empaquetado.

- AXYRON Compute Node Agent: se añadió `packaging/debian/publish-apt-repository.sh` para generar un snapshot APT local con `Packages`, `Release`, `Release.gpg`, `InRelease`, verificación GPG y exportación de clave pública. Exige fingerprint completo de clave primaria configurado por el operador y no realiza uploads ni publicación. No ejecutado; la clave debe distribuirse por canal autenticado independiente.

- AXYRON Compute Node Agent: el generador de repositorio APT agrega `Valid-Until` de siete días y `Acquire-By-Hash: yes` al Release firmado. Los traps INT/TERM ahora finalizan el proceso y permiten que EXIT limpie el staging temporal. Los clientes deben mantener `Check-Valid-Until` habilitado y configurar confianza con `signed-by`. No ejecutado.

- AXYRON Compute Node Agent: el control Debian declara la dependencia runtime `libssl3 | libssl3t64` necesaria para el bootstrap nativo enlazado con libcrypto. Debe validarse en cada distribución objetivo; no se ejecutó el empaquetado.

- Se añadió `packaging/debian/configure-apt-client.sh` para configurar una fuente APT HTTPS con keyring dedicado y `signed-by`, verificando el fingerprint primario completo contra un valor obtenido independientemente. No importa claves desde la red, no ejecuta `apt update` ni instala/actualiza paquetes. Se eliminó un intento inicial de pinning global del paquete por ser demasiado amplio; no se modifica la política APT del host. Script no ejecutado ni validado en Debian real.
- Se corrigió el orden del Release APT: `Valid-Until` y `Acquire-By-Hash` se insertan antes de los bloques MD5/SHA, de modo que forman parte de los metadatos firmados y no quedan anexados después de los checksums. La inserción falla si no reconoce un bloque de checksum. Solo inspección estática; falta validar con `apt-ftparchive` y APT reales.
- El cliente APT ahora valida que los destinos preexistentes sean archivos regulares propiedad de root y conserva backups para restaurar el keyring y la fuente si falla una de las sustituciones. Si el rollback también falla, preserva los backups e informa sus rutas. La recuperación es best-effort y no protege frente a pérdida de energía entre ambas sustituciones; falta fault injection y validación Debian real.
- Se corrigió el rollback del cliente APT para que no empiece hasta que los backups de ambos destinos estén completos; así un error al preparar el segundo backup no puede reemplazar un archivo válido por un backup vacío. También se corrigieron escapes de shell en el formato de la fuente y sus continuaciones de línea. Solo inspección estática; no se ejecutó Bash ni fault injection.
- El cliente APT rechaza archivos de clave que contengan más de una clave primaria; así evita importar claves adicionales que no fueron comparadas con el fingerprint confirmado. No se ha ejecutado el parser ni una instalación APT real.
- Se añadió `packaging/debian/disable-apt-client.sh` para desactivar de forma reversible la fuente APT gestionada: valida que la configuración coincida exactamente y renombra el `.list` a `.list.disabled`, conservando keyring y paquete. No ejecuta APT ni desinstala el agente. Script no ejecutado en Debian/Ubuntu.
- Se añadió `packaging/debian/axyron-compute-package-version.sh`: simula por defecto una transacción APT de versión exacta y solo instala/actualiza/degrada con `--apply` explícito, `--no-remove` y verificación posterior de versión. El rollback cubre únicamente archivos del paquete, no migraciones ni efectos externos. No ejecutado en Debian/Ubuntu.
- El paquete Debian ahora genera `DEBIAN/md5sums`; se añadió `verify-installed-package.sh` para comprobar estado dpkg, digests locales, rutas, ownership y permisos críticos sin reparar ni ejecutar servicios. MD5 solo detecta cambios frente al metadata local; no autentica al publicador ni resiste root comprometido. No ejecutado en Debian/Ubuntu.
- Se corrigió el parser de versión instalada en `axyron-compute-package-version.sh` para usar separadores tab/newline reales de `dpkg-query`.


- Se añadió inspección read-only para recuperación de transacciones Debian interrumpidas: estado dpkg, auditoría del sistema y simulación de dependencias; no ejecuta reparación automática. Sin pruebas ni ejecución Debian real.

- El actualizador Debian ahora falla cerrado ante estado dpkg incompleto y rechaza simulaciones que incluyan acciones sobre paquetes distintos del agente. Sin pruebas ni ejecución en Debian/Ubuntu.

- Se reforzó la persistencia de la política del contribuidor: validación POSIX de directorio/owner/permisos, rechazo de hardlinks y fsync del directorio después del rename atómico. La verificación de DACL nativa Windows sigue pendiente. Sin pruebas ejecutadas.

- Compute Node Agent: endurecimiento del diario local de trabajos con validación de directorio canónico, rechazo de hardlinks, comprobación de identidad del journal y sincronización de entradas del directorio. La verificación ACL nativa Windows y las pruebas operativas siguen pendientes.

- Compute Node Agent: nuevo comando `job-state-inspect` para validar el journal local en modo estrictamente read-only, sin crear locks ni modificar estado. La recuperación de trust anchor sigue excluyendo restauraciones antiguas que puedan reintroducir claves revocadas.

- Compute Node Agent: el journal rechaza eventId duplicados durante reconstrucción e inspección read-only; se añadió cobertura de regresión para un journal manipulado con hash posterior recalculado. Prueba añadida, no ejecutada.

- Compute Node Agent: añadidas regresiones para el inspector read-only: directorio ausente sin creación de estado y journal válido sin lock. No ejecutadas.


## Carrera 2 — Identidad local del dispositivo

- Se incorpora identidad Ed25519 local POSIX y firma de payloads canónicos con separación de dominio.
- La clave privada permanece en el host y no se expone por CLI; Windows y el enrolamiento remoto siguen bloqueados.
- Se añaden pruebas de regresión para persistencia, permisos y verificación de firma; pendientes de ejecución.


## Unreleased — AXYRON Compute enrollment protocol

- Added a short-lived, audience-bound Ed25519 device enrollment challenge/proof primitive and CLI command.
- Added server-side cryptographic verification helper and regression tests for challenge substitution, tampering, expiry and strict schemas.
- No Controller endpoint, persistent single-use nonce consumption, account binding, consent enforcement, remote heartbeat or job transport is included yet.

- AXYRON Compute: añadidas migraciones PostgreSQL/SQLite y API autenticada para emitir challenges Ed25519 de cinco minutos, consumirlos atómicamente, registrar nodos pendientes, exigir aceptación de consentimiento de cuenta, listar nodos propios y revocarlos. Se añadieron pruebas de API. No se emiten credenciales de worker ni se habilita ejecución; consentimiento local firmado, aprobación administrativa, heartbeat, rotación y transporte siguen pendientes.
