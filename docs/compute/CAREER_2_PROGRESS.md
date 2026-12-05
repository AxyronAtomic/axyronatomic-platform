# Carrera 2 — Compute Node Agent

**Estado: implementación parcial; no apto para contribución remota ni producción.**

## Entregado en este corte

- Workspace independiente @axyron/compute-node-agent, Node.js 20+, sin dependencias nuevas.
- Perfil local de SO, arquitectura, CPU, memoria y detección GPU oportunista para NVIDIA, AMD ROCm, Windows WMI y macOS System Profiler.
- Política local con consentimiento explícito, desactivada por defecto; revocación local que deshabilita la contribución.
- Persistencia atómica de política, archivo temporal exclusivo con nombre aleatorio, lectura sin seguir enlaces simbólicos cuando el SO lo soporta, límite de tamaño y permisos POSIX restrictivos.
- Validación estricta de claves permitidas en política, consentimiento, agenda y ventanas; se rechazan campos inesperados.
- Instaladores per-user iniciales para Windows PowerShell y Linux; no elevan privilegios, instalan servicios, alteran PATH ni descargan binarios.
- Diagnóstico Linux ampliado: disponibilidad de namespaces, bubblewrap, jerarquía cgroup v2, controladores visibles, límites cgroup y candidato de escritura en el cgroup actual. El diagnóstico no crea ni modifica cgroups y no declara delegación confirmada.
- El chequeo de bubblewrap ahora falla cerrado ante cualquier error o timeout; un binario que no responde correctamente no se cuenta como disponible.
- Contrato local declarativo de trabajo: IDs, nonce, expiración, runtime allowlist y presupuestos acotados; rechaza comandos, rutas, variables de entorno y campos arbitrarios.
- Pruebas automatizadas añadidas para el contrato de supervisor, validación de políticas y cálculo de límites cgroup; no ejecutadas.
- Gestor Linux cgroup v2: preflight de directorio delegado explícito, propiedad del usuario, rechazo de symlinks/raíz global/permisos inseguros, comprobación de controladores cpu/memory/pids disponibles y habilitados, provisión de cgroups hijos vacíos con `cpu.max`, `memory.max` y `pids.max`, comprobación del propietario del grupo, lectura posterior de cada límite para confirmar que el kernel aplicó exactamente `cpu.max`, `memory.max` y `pids.max`, y seguimiento de grupos creados por la instancia actual del gestor; inspección y eliminación solo de esos grupos y solo si están vacíos. Tras reiniciar, no reclama ni elimina grupos antiguos basándose únicamente en el nombre. No adjunta procesos ni modifica `cgroup.subtree_control` del padre.
- Verificador de releases runtime firmados: manifiesto canónico Ed25519 con dominio separado, fingerprint DER/SPKI independiente, versión/tamaño/hash y vigencia acotada; verificación conjunta del manifiesto y del binario local desde una ruta configurada localmente, nunca desde un job. Consume el trust anchor local y mantiene `launchAllowed: false`. No cubre dependencias del runtime ni protección anti-rollback frente al mismo usuario/root; Windows sigue bloqueado. Pruebas añadidas, no ejecutadas.
- Almacén local de trust anchor runtime: provisionamiento explícito de una clave Ed25519 con fingerprint DER/SPKI obtenido y confirmado fuera de banda, registro JSON canónico, límites de tamaño, creación exclusiva sin sobrescritura, directorio/archivo POSIX con owner y permisos restrictivos y validación en cada lectura. CLI `trust-init`, `trust-status` y `runtime-trust-check` conectan la verificación runtime al ancla local, sin aceptar claves desde jobs/manifiestos. Se conserva compatibilidad de lectura con el registro inicial v1; los cambios posteriores usan registro v2. No protege contra compromiso del mismo usuario/root/administrador ni rollback local; Windows falla cerrado hasta verificación ACL nativa. Pruebas añadidas, no ejecutadas.
- Rotación y revocación de trust anchor: transiciones JSON canónicas firmadas por la clave Ed25519 actualmente fijada; rotación exige fingerprint nuevo confirmado, generación estrictamente incremental, vigencia máxima de siete días, lock exclusivo, relectura bajo lock, escritura temporal/fsync/rename atómico y revocación local fail-closed. No protege frente a compromiso de la clave privada actual ni rollback del archivo por el mismo usuario/root; no hay TPM, revocación global ni ACL nativas Windows. Pruebas añadidas, no ejecutadas.
- Verificador local del binario runtime: valida una política local estricta para `llama.cpp`/`vllm`, ruta absoluta canónica, archivo regular ejecutable, permisos POSIX no escribibles por grupo/otros, propietario opcional, tamaño acotado, hash SHA-256 por descriptor abierto y estabilidad de metadatos durante la lectura. Rechaza Windows hasta disponer de verificador nativo Authenticode/ACL. Devuelve `runtime_binary_verified_not_executable`; no lanza procesos ni está conectado al supervisor. El canal que aprovisiona la política, la prevención de sustitución posterior, dependencias del runtime y la protección TOCTOU del futuro executor siguen pendientes. Pruebas añadidas, no ejecutadas.
- Verificador local de artefactos de modelo: manifiesto JSON acotado que debe coincidir byte a byte con su codificación canónica (rechaza claves duplicadas y codificaciones alternativas), esquema exacto, firma Ed25519 sobre JSON canónico, expiración, runtime allowlist, licencia marcada como aprobada por la autoridad firmante, nombre de archivo sin traversal, tamaño acotado, apertura sin seguir symlink final, SHA-256 por descriptor abierto y comprobación de metadatos antes/después de lectura. Exige además un fingerprint SHA-256 independiente de la clave pública DER/SPKI del registro y lo compara en tiempo constante; sin ese pin, rechaza el manifiesto. La firma incluye un contexto fijo de dominio `AXYRON-COMPUTE-MODEL-MANIFEST-V1` para evitar reutilización de firmas entre protocolos. Devuelve `artifact_verified_not_executable` y mantiene `launchAllowed: false`. No está conectado al Controller ni a una clave pública fijada por instalador; no demuestra almacenamiento inmutable ni verifica el binario runtime. Pruebas añadidas, no ejecutadas.
- Diario local append-only para envelopes validados: persistencia fsync, cadena SHA-256, lock exclusivo entre procesos, detección de job IDs/nonces repetidos y rechazo de journal truncado/modificado. Las escrituras se serializan dentro del proceso y la validación de transición/replay ocurre antes de persistir cada evento; el cierre espera las escrituras pendientes. Si falla una escritura iniciada, fsync o aplicación posterior del estado, la instancia queda envenenada y rechaza nuevas operaciones hasta reabrir y verificar el journal. No permite transiciones a `running`, no ejecuta trabajos y no sustituye una cola remota ni un ancla criptográfica externa. Se añadió `job-state-check` para verificar el journal y reconstruir el índice de replay. Test de concurrencia añadido, no ejecutado.
- Agregador de readiness end-to-end: `runtime-check` combina admisión local, diagnóstico de aislamiento, preflight de un cgroup v2 explícitamente delegado y estado del trust anchor; devuelve comprobaciones y bloqueos concretos. Aun cuando todos los diagnósticos pasen, mantiene `launchAllowed: false` por ausencia de autenticación de jobs del Controller, allowlist del Model Registry, vinculación job-runtime, perfil sandbox auditado, supervisor/start gate, throttling GPU, enforcement de ancho de banda y watchdog térmico. No crea procesos/cgroups ni ejecuta runtimes. Tests añadidos, no ejecutados.

## No entregado / bloqueos deliberados

- No hay enrolamiento con Controller, certificados de dispositivo ni revocación remota: requiere endpoints y registro de Carrera 3.
- No hay heartbeat, polling, recepción de trabajos ni transporte de resultados.
- El supervisor solo valida envelopes; no tiene cola durable, replay store, model allowlist, runtime executor ni aplicación real de presupuestos a procesos. El gestor cgroup puede configurar límites de CPU/RAM/PIDs en grupos vacíos, pero todavía no mueve ni supervisa procesos.
- No hay runtime sandboxed ni aislamiento de procesos.
- El trust anchor runtime admite bootstrap manual POSIX y rotación/revocación local mediante transiciones firmadas por la clave actualmente fijada. No protege frente al mismo usuario/root, rollback local o compromiso de la clave privada; no existe revocación global ni bootstrap remoto. Sigue sin estar conectado al Model Registry/Controller. La verificación no impide sustituir el binario después del hash ni elimina la ventana TOCTOU del futuro executor.
- El gestor cgroup solo opera bajo `AXYRON_COMPUTE_CGROUP_ROOT`, un directorio delegado explícito y propiedad del usuario; no toca `/sys/fs/cgroup` global, no sigue rutas simbólicas, no modifica controladores del padre y no adjunta procesos. La inspección y limpieza se limitan a grupos creados por la instancia actual, para evitar eliminar cgroups ajenos; los grupos huérfanos tras reinicio requieren recuperación manual. El preflight comprueba condiciones necesarias, pero no demuestra que todas las operaciones de kernel vayan a funcionar hasta ejecutar una provisión controlada en un host Linux delegado.
- La agenda y telemetría GPU se evalúan en una compuerta local de admisión. No hay throttling GPU, watchdog térmico continuo ni control de ancho de banda; la compuerta mantiene todo lanzamiento bloqueado.
- En Windows, el archivo hereda las ACL del directorio de perfil; esta entrega no establece ACL explícitas ni debe interpretarse como endurecimiento de permisos de Windows.
- No se implementan servicios Windows, daemon Linux/macOS, auto-update ni instalador firmado.
- No se afirma soporte GPU universal; la detección depende de utilidades y controladores locales.
- No se conecta ni modifica el worker GPU.ai existente.

## Criterios de aceptación

| ID | Requisito | Evidencia | Estado |
|---|---|---|---|
| C2-01 | Workspace aislado del worker GPU.ai | package.json | Aprobado por inspección |
| C2-02 | Perfil local multiplataforma | src/hardware-profile.mjs | Parcial; no probado en Windows/macOS |
| C2-03 | Consentimiento opt-in y revocación | src/local-policy.mjs, src/cli.mjs | Aprobado por inspección; tests no ejecutados |
| C2-04 | Preferencias locales validadas | src/local-policy.mjs | Parcial; enforcement pendiente |
| C2-05 | Instalación per-user Windows/Linux | install.ps1, install.sh | Añadidos; no ejecutados en SO destino |
| C2-06 | Cliente conectado al Controller | Sin endpoints Controller | Bloqueado por Carrera 3 |
| C2-07 | Diagnóstico de aislamiento y compuerta fail-closed | src/runtime-readiness.mjs, runtime-check | Parcial; no ejecuta ni aísla procesos |
| C2-08 | Enforcement real de GPU/temperatura/ancho de banda | Sin runtime supervisor | Pendiente |
| C2-09 | Contrato de trabajo local estricto y no ejecutable | src/supervisor-contract.mjs | Añadido; tests no ejecutados; no es cola ni executor |
| C2-10 | Diagnóstico de prerrequisitos Linux | src/runtime-readiness.mjs | Añadido; solo lectura, no demuestra aislamiento |
| C2-11 | Gestor cgroup v2 con límites CPU/RAM/PIDs | src/cgroup-resource-manager.mjs | Implementado como gestor de grupos vacíos; requiere host delegado y validación operativa; no conecta procesos |
| C2-12 | Verificación firmada de artefactos de modelo | src/artifact-verifier.mjs | Añadida; tests no ejecutados; Model Registry aún no integrado |
| C2-13 | Fingerprint independiente de clave de registro | src/artifact-verifier.mjs | Verificación obligatoria añadida; bootstrap protegido y rotación aún pendientes |
| C2-14 | JSON canónico sin claves duplicadas | src/artifact-verifier.mjs | Rechazo de JSON no canónico; pruebas añadidas, no ejecutadas |
| C2-15 | Verificación local del binario runtime | src/runtime-binary-verifier.mjs | Añadida para POSIX; política/bootstrap y executor no integrados; Windows bloqueado; tests no ejecutados |
| C2-16 | Verificación de release runtime firmado | src/runtime-trust-verifier.mjs | Manifiesto Ed25519 + fingerprint independiente y hash local añadidos; consume el trust anchor local con lifecycle de claves; executor pendiente; tests no ejecutados |
| C2-17 | Provisionamiento local de trust anchor runtime | src/runtime-trust-store.mjs, src/cli.mjs | Bootstrap POSIX manual con confirmación de fingerprint y permisos; no cubre mismo usuario/root, rollback local ni Windows; tests no ejecutados |
| C2-18 | Rotación y revocación firmada de trust anchor | src/runtime-trust-store.mjs, src/cli.mjs | Transiciones firmadas por clave actual, generación incremental y lock local; sin TPM/rollback protection ni revocación global; tests no ejecutados |
| C2-19 | Readiness de ejecución fail-closed | src/execution-readiness.mjs, src/cli.mjs | Agrega admisión, aislamiento, cgroup delegado y trust anchor; siempre bloquea lanzamiento por gates faltantes; tests no ejecutados |

No se aumenta el progreso global ni se marca Carrera 2 como terminada con este corte.
