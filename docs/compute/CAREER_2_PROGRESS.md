# Carrera 2 — Compute Node Agent

**Estado: implementación parcial; no apto para contribución remota ni producción.**

> Actualización Carrera 3A: el Controller ya expone credenciales de worker, heartbeat y reporte de capacidades. El agente todavía no consume esos endpoints ni recibe trabajos. Ver `CAREER_3_PROGRESS.md`.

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
- Primitiva Linux para adjuntar un hijo directo ya detenido a un cgroup creado por la instancia activa del gestor: valida PID, UID, PPID, estado detenido y starttime de `/proc`; exige que el cgroup esté vacío; escribe `cgroup.procs` y verifica membresía y que el mismo hijo siga detenido. No envía `SIGCONT`, no ejecuta binarios y devuelve `resumeAllowed: false`. Tests unitarios añadidos para parsers de identidad `/proc`, no ejecutados.
- Helper nativo Linux `native/linux-start-gate.c` con build recipe `Makefile`: hace `fork`, fija `PR_SET_PDEATHSIG`, detiene al hijo con `SIGSTOP`, verifica `waitpid(WUNTRACED)` y publica PID/PPID para que el agente pueda adjuntarlo al cgroup. No contiene ruta `exec`, no acepta argumentos y no tiene comando de liberación; EOF o cualquier entrada mata y recoge al hijo. Un `SIGCONT` inesperado hace que el hijo termine inmediatamente. No usa root/setuid. Fuente y build flags añadidos, pero no compilados ni ejecutados.
- Coordinador Node.js `src/native-start-gate-bridge.mjs`: consume un `ChildProcess` del helper ya iniciado (no acepta ruta/binario/command), valida estrictamente el registro PID/PPID, provisiona cgroup con límites y readback, adjunta el hijo detenido usando identidad `/proc`, envía el byte de aborto, espera salida/reaping del helper, confirma cgroup vacío y elimina solo el grupo vacío creado por la instancia. Ante fallo intenta abortar y deja intactos grupos poblados/inciertos. No reanuda procesos y `launchAllowed` sigue false. No implementa el bootstrap confiable que inicia el helper ni ejecución de jobs; integración añadida, no ejecutada en host Linux delegado.

## No entregado / bloqueos deliberados

- No hay enrolamiento con Controller, certificados de dispositivo ni revocación remota: requiere endpoints y registro de Carrera 3.
- No hay heartbeat, polling, recepción de trabajos ni transporte de resultados.
- El supervisor todavía no es un ejecutor: no tiene cola remota, autenticación Controller, allowlist integrada ni runtime executor. El helper nativo puede crear un hijo inerte detenido y el coordinador Node.js puede adjuntarlo a un cgroup, verificarlo y abortarlo/recolectarlo. No existe bootstrap confiable del helper, camino de liberación/ejecución, namespaces/seccomp, supervisión de jobs ni ciclo de vida de runtime. No debe interpretarse como sandbox completo.
- No hay runtime sandboxed ni aislamiento de procesos.
- El trust anchor runtime admite bootstrap manual POSIX y rotación/revocación local mediante transiciones firmadas por la clave actualmente fijada. No protege frente al mismo usuario/root, rollback local o compromiso de la clave privada; no existe revocación global ni bootstrap remoto. Sigue sin estar conectado al Model Registry/Controller. La verificación no impide sustituir el binario después del hash ni elimina la ventana TOCTOU del futuro executor.
- El gestor cgroup solo opera bajo `AXYRON_COMPUTE_CGROUP_ROOT`, un directorio delegado explícito y propiedad del usuario; no toca `/sys/fs/cgroup` global, no sigue rutas simbólicas ni modifica controladores del padre. `native/linux-start-gate.c` crea un hijo inerte detenido, y `linux-stopped-child-attach.mjs` puede adjuntarlo a un grupo de la instancia actual. El helper solo admite abortar; no contiene una operación de reanudación ni ejecuta un workload. La inspección y limpieza se limitan a grupos creados por la instancia actual, para evitar eliminar cgroups ajenos; los grupos huérfanos tras reinicio requieren recuperación manual. El preflight comprueba condiciones necesarias, pero no demuestra que todas las operaciones de kernel vayan a funcionar hasta ejecutar una provisión controlada en un host Linux delegado.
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
| C2-20 | Adjuntar hijo detenido a cgroup antes de reanudación | src/linux-stopped-child-attach.mjs | Primitiva Linux verifica identidad `/proc`, cgroup vacío, membresía y estado detenido; no crea/reanuda procesos ni habilita ejecución; tests añadidos, no ejecutados |
| C2-21 | Crear hijo Linux detenido mediante start gate nativo | native/linux-start-gate.c, Makefile | Helper C hace fork + SIGSTOP + waitpid verificado, emite PID/PPID y solo permite abortar; sin exec ni liberación. Fuente añadida; compilación/ejecución no realizadas |
| C2-22 | Coordinar start gate, cgroup y aborto seguro desde Node.js | src/native-start-gate-bridge.mjs | Valida PID/PPID, adjunta hijo detenido, aborta/recolecta y verifica cgroup vacío; no lanza ni reanuda workload. No ejecutado en host Linux delegado |

No se aumenta el progreso global ni se marca Carrera 2 como terminada con este corte.

| C2-23 | Verificar que el hijo nativo exacto fue recolectado tras abortar | `src/native-start-gate-bridge.mjs`, `native-start-gate-bridge.test.mjs` | Comparación PID/starttime en `/proc`; rechaza proceso original aún presente y estados no verificables. Tests añadidos, no ejecutados |

| C2-24 | Validar formato decimal del starttime en la verificación de recolección | `src/native-start-gate-bridge.mjs`, `native-start-gate-bridge.test.mjs` | Se corrige la expresión de validación y se añade prueba de rechazo de valor malformado; tests no ejecutados |
| C2-25 | Hacer resistente a EINTR la lectura del canal de aborto nativo | `native/linux-start-gate.c` | Sustituye `getchar()` por `read(2)` con reintento EINTR; EOF, byte o error abortan. No compilado ni ejecutado |

| C2-26 | Preservar hardening obligatorio del helper ante overrides de entorno | `Makefile` | Se separan flags obligatorios de `CFLAGS`/`LDFLAGS` configurables; no se compiló el helper |


| C2-27 | Definir raíz de confianza y handoff nativo sin TOCTOU | docs/compute/SECURE_NATIVE_BOOTSTRAP.md | Contrato de diseño añadido: canal de bootstrap independiente, ejecución descriptor-bound, controles por SO, pruebas negativas y gates de producción. No hay launcher implementado ni ejecución autorizada; no satisface todavía el criterio funcional. |


| C2-28 | Añadir handoff Linux ligado a descriptor verificado | native/linux-trusted-bootstrap.c, Makefile | Prototipo no ejecutado: digest del helper embebido en build, openat2 sin symlinks, copia a memfd, hash SHA-256, sellado, validación ELF y execveat sobre descriptor. Launcher aún no autenticado por paquete firmado; no instalado ni probado. No habilita jobs. |


| C2-29 | Endurecer la raíz de confianza del bootstrap Linux | native/linux-trusted-bootstrap.c, Makefile, README.md, SECURE_NATIVE_BOOTSTRAP.md | El launcher exige su propio binario, todos los componentes del path de instalación y el helper root-owned/no escribibles por grupo u otros; recorre componentes sin symlinks, solicita MFD_EXEC y F_SEAL_EXEC, usa memfd ejecutable sellado y fija cwd. Requiere instalación de sistema por administrador/paquete confiable. Sin compilación ni pruebas; no autentica por sí mismo una firma de paquete ni habilita workloads. |


| C2-30 | Validar la cadena de directorios del propio launcher | native/linux-trusted-bootstrap.c, README.md, SECURE_NATIVE_BOOTSTRAP.md | Se resuelve `/proc/self/exe`, valida el archivo ejecutable y recorre cada componente de su directorio padre con openat2, exigiendo root ownership y ausencia de escritura por grupo/otros. Es defensa en profundidad; la autenticidad inicial sigue dependiendo de instalación/paquete del sistema confiable. No compilado ni probado. |


| C2-31 | Rechazar user namespaces rootless en el bootstrap | native/linux-trusted-bootstrap.c, README.md, SECURE_NATIVE_BOOTSTRAP.md | Comprueba uid_map y gid_map; falla cerrado si namespace UID/GID 0 no corresponde al ID host 0. Reduce el riesgo de falsificación de owner root en user namespaces rootless. No compilado ni probado; no sustituye el aislamiento ni la confianza del paquete del sistema. |


| C2-32 | Validar ABI y tabla de segmentos ELF del helper | native/linux-trusted-bootstrap.c, README.md, SECURE_NATIVE_BOOTSTRAP.md | Comprueba ELF64 little-endian, OSABI Linux/none, ABI version, máquina objetivo, tipo ELF, tamaño de cabecera y límites/cantidad de program headers antes de execveat. No compilado ni probado. |


| C2-33 | Añadir staging de paquete Debian para Linux | Makefile, packaging/debian/control.in, packaging/debian/axyron-compute-node-agent, README.md | Target package-deb prepara CLI, helper abort-only y bootstrap bajo ruta de sistema con ownership root en el archivo .deb. El artefacto resultante es explícitamente unsigned; no se instala ni distribuye como release confiable. Target no ejecutado; sin verificación de build, firma APT ni pruebas de instalación. |


| C2-34 | Evitar bootstrap obsoleto con ruta de instalación incorrecta en paquetes Debian | Makefile, README.md | El target Debian compila un binario bootstrap separado con `/usr/lib/axyron-compute-node-agent` embebido, en lugar de reutilizar el bootstrap de desarrollo potencialmente compilado para `/usr/local`. Crea el directorio de salida. Cambio revisado estáticamente; target no ejecutado. |


| C2-35 | Preparar snapshot APT firmado sin publicar | packaging/debian/publish-apt-repository.sh, README.md | Script crea un repositorio local nuevo, valida paquete/arquitectura y fingerprint primario, genera Packages/Release, firma Release e InRelease con GPG, verifica ambas firmas y exporta la clave pública. No sube ni publica artefactos. Script no ejecutado; distribución independiente de la clave y validación Debian pendientes. |


| C2-36 | Limitar replay de metadatos APT y limpiar staging ante señales | publish-apt-repository.sh, README.md | El Release firmado incluye Valid-Until a siete días y Acquire-By-Hash. El publicador separa cleanup EXIT de traps INT/TERM para terminar antes de limpiar. El cliente debe mantener Check-Valid-Until habilitado y confiar en la clave mediante signed-by. Script no ejecutado ni validado con APT real. |


| C2-37 | Declarar dependencia runtime de OpenSSL para bootstrap Debian | packaging/debian/control.in, README.md | El paquete declara `libssl3 | libssl3t64` además de Node.js 20+, cubriendo los nombres habituales de OpenSSL 3 en Debian-family. Debe confirmarse contra las distribuciones objetivo al generar e instalar el paquete; no se ejecutó el empaquetado. |


| C2-38 | Configuración cliente APT con fingerprint independiente | `packaging/debian/configure-apt-client.sh`, `README.md` | Añade bootstrap local de confianza APT: exige HTTPS, clave ASCII-armored local, fingerprint primario completo verificado independientemente, keyring dedicado y fuente `signed-by`. No descarga claves, ejecuta `apt update`, instala paquetes ni habilita servicios. Código y documentación no ejecutados; integración Debian real pendiente. |

| C2-39 | Mantener metadatos de frescura APT en cabecera Release | `packaging/debian/publish-apt-repository.sh` | Corrige la inserción de `Valid-Until` y `Acquire-By-Hash`: se colocan antes de los bloques de checksums y quedan cubiertos por las firmas Release/InRelease. Se falla si no se detecta una sección de checksum. Inspección estática solamente; publicador y APT no ejecutados. |

| C2-40 | Hacer recuperable la actualización de confianza APT | `packaging/debian/configure-apt-client.sh`, `README.md` | El cliente valida destinos existentes como archivos regulares root-owned, guarda copias de los dos archivos y restaura ambos si falla el reemplazo; si falla la restauración conserva los backups e informa sus rutas. No es transacción atómica ante pérdida de energía. Código no ejecutado ni sometido a fault injection; instalación real sigue pendiente. |

| C2-41 | Evitar rollback destructivo si falla la preparación de backups | `packaging/debian/configure-apt-client.sh` | La restauración solo se activa después de copiar y verificar ambos archivos previos; un fallo al preparar backups no modifica los destinos. Se corrigen escapes de shell del `printf`/continuaciones. Inspección estática; no se ejecutó Bash ni fault injection. |

| C2-42 | Evitar importar claves APT adicionales no verificadas | `packaging/debian/configure-apt-client.sh` | El cliente exige que el archivo de clave contenga exactamente una clave primaria antes de comparar su fingerprint completo; evita confiar accidentalmente en otras claves incluidas en el mismo bundle. Parser inspeccionado estáticamente, no ejecutado. |

| C2-43 | Añadir desactivación reversible de la fuente APT | `packaging/debian/disable-apt-client.sh`, `README.md` | Comprueba propiedad root, tipo regular y coincidencia exacta de configuración; renombra solo el `.list` a `.list.disabled`, conservando keyring y paquete para recuperación. No ejecuta APT ni desinstala nada. Script no ejecutado en Debian/Ubuntu. |

| C2-44 | Transacción APT de versión exacta con simulación y rollback explícito | `packaging/debian/axyron-compute-package-version.sh`, `README.md` | Añade modo plan por defecto y modo `--apply` explícito; simula versión exacta, usa `--no-remove`, evita recomendaciones y solo permite downgrade con autorización explícita. Verifica versión instalada tras aplicar. Rollback limitado a archivos del paquete; no revierte estado/datos ni efectos externos. Script no ejecutado en Debian/Ubuntu. |

| C2-45 | Verificación local de paquete Debian instalado | `packaging/debian/verify-installed-package.sh`, `Makefile`, `README.md` | Añade manifiesto `DEBIAN/md5sums` en el paquete y verificación read-only del estado dpkg, digests registrados, rutas instaladas, ownership y permisos de archivos críticos. No repara, inicia servicios ni enrola nodos. No ejecutado en Debian/Ubuntu; MD5 no autentica al publicador ni resiste root comprometido. |


| C2-46 | Inspección de recuperación tras transacción Debian interrumpida | packaging/debian/inspect-package-recovery.sh, README.md | Añade diagnóstico de solo lectura del estado exacto dpkg, `dpkg --audit` y simulación `apt-get -s -f install`. No ejecuta configuración pendiente, reparación, reinstalación, downgrade, eliminación, servicios ni enrolamiento. Debe validarse y someterse a fault injection en Debian/Ubuntu; no ejecutado. |


| C2-47 | Restringir actualización/rollback Debian al paquete del agente | packaging/debian/axyron-compute-package-version.sh | El actualizador rechaza estados dpkg incompletos y analiza la simulación APT para bloquear cualquier acción Inst/Conf/Remv/Purg sobre paquetes distintos del agente. Así evita reparación o actualización colateral del sistema. Inspección estática; parser APT y comportamiento deben probarse en Debian/Ubuntu antes de uso. |

- Endurecimiento adicional de política local POSIX: comprueba owner/permisos y rechaza hardlinks en lectura; valida directorio y destino antes de reemplazo; sincroniza archivo y directorio después de rename para mejorar durabilidad ante caída. Windows aún no verifica DACL nativa y no se considera cubierto por esta garantía. Cambios inspeccionados estáticamente; no se ejecutaron pruebas.

| C2-48 | Endurecer filesystem del diario local de trabajos | `src/job-state-store.mjs` | Valida directorio canónico no simbólico y owner/permisos POSIX; rechaza hardlinks en lock y journal, compara inode antes/después de abrir el journal y sincroniza el directorio tras crear/eliminar lock. Windows sigue pendiente de verificación ACL nativa. Inspección estática; sin pruebas ni validación en filesystem real. |

| C2-49 | Añadir inspección read-only de recuperación del journal | `src/job-state-store.mjs`, `src/cli.mjs` | Nuevo comando `job-state-inspect`: verifica integridad, cadena hash, secuencia, replay e invariantes semánticas sin crear directorios, locks, journals ni índices. Distingue estado ausente de journal verificado; no restaura ni modifica datos. Código inspeccionado estáticamente; tests y validación de concurrencia no ejecutados. |

| C2-50 | Rechazar replay de identificadores de evento del journal | `src/job-state-store.mjs`, `job-state-store.test.mjs` | La reconstrucción del estado y el inspector read-only mantienen un conjunto de eventId y rechazan duplicados aunque el registro posterior tenga una cadena hash recalculada. Se añadió prueba de regresión para apertura e inspección; no ejecutada por restricción vigente. |

| C2-51 | Ampliar regresiones del inspector read-only | `job-state-store.test.mjs` | Añadidos casos para distinguir directorio ausente sin crearlo y verificar un journal válido sin adquirir lock. Pruebas añadidas, no ejecutadas. |


## C2-52 — Identidad criptográfica local del dispositivo

- Añadido almacén local Ed25519 para POSIX: creación exclusiva, clave privada PKCS#8, permisos de propietario, comprobación de propietario/enlaces/inodo, apertura sin seguir symlinks y registro JSON canónico acotado.
- Añadida firma de payloads JSON canónicos con separación de dominio y límite de tamaño/profundidad; la CLI expone creación/consulta sin imprimir material privado.
- Añadidos tests de persistencia, permisos, consistencia de clave y verificación de firma. **No ejecutados en este commit**.
- Windows permanece bloqueado hasta implementar protección nativa DPAPI/CNG y ACL. La clave no está cifrada en reposo y no resiste compromiso del mismo usuario/root.
- No hay todavía enrolamiento remoto, challenge de un solo uso del Controller, vinculación de propietario, autenticación mutua, certificados, rotación ni revocación del servidor. No se habilitan jobs remotos.
- Estado: **parcial; no apto para producción**. La implementación local no acredita hardware ni la confiabilidad del nodo.


- Protocolo inicial de prueba de enrolamiento firmada: challenge estricto con UUID, nonce aleatorio base64url, audiencia fija y vigencia máxima de cinco minutos; prueba Ed25519 ligada al fingerprint del dispositivo; verificador criptográfico que comprueba esquema exacto, vigencia, clave, fingerprint y firma. CLI `enrollment-proof` acepta un challenge guardado localmente y emite la prueba. Tests de aceptación, sustitución de nonce, alteración de firma, expiración, vigencia excesiva y campos inesperados añadidos; **no ejecutar/validar aquí significa que su resultado sigue pendiente**.

| C2-53 | Exigir nonce de enrolamiento canónico de 32 bytes | `src/enrollment-protocol.mjs`, `enrollment-protocol.test.mjs` | El verificador rechaza longitudes distintas de 43 caracteres base64url, codificaciones no canónicas y valores que no representen exactamente 32 bytes; se actualizan fixtures y regresiones negativas. Cambio publicado en main; ejecución de pruebas y CI pendiente de evidencia. No habilita enrolamiento remoto ni jobs. |

## C2-54 — Controller de enrolamiento persistente (2026-12-05)

- Añadido esquema PostgreSQL `0058_compute_enrollment.sql` y migración SQLite `0058_compute_enrollment` para challenges de un solo uso, nodos y eventos de auditoría.
- Añadidos endpoints autenticados: `POST /api/compute/enrollment/challenges`, `POST /enroll`, `GET /nodes` y `POST /nodes/:id/revoke`.
- El challenge está vinculado a la cuenta, usa nonce aleatorio canónico de 32 bytes y expira en cinco minutos. El servidor verifica Ed25519, fingerprint SHA-256 y esquema exacto; consume el challenge dentro de la misma transacción que registra el nodo y el evento.
- El fingerprint es único globalmente. El propietario puede consultar y revocar sus propios nodos. El material de clave pública no se expone en el listado.
- El enrolamiento exige aceptación autenticada de la versión de consentimiento `axyron-compute-contributor-v1`; el nodo se crea en estado `pending`. No se emiten credenciales de worker ni se autoriza ejecución.
- **Límites explícitos:** esta aceptación queda registrada en la cuenta/API; todavía no es una prueba de consentimiento local firmada por el agente. No hay aprobación administrativa, certificados/credenciales de dispositivo, heartbeat firmado, rotación de claves, revocación distribuida ni job transport. El agente aún no llama a estos endpoints automáticamente.
- Añadidas pruebas API para autenticación, consentimiento requerido, enrolamiento, replay, aislamiento entre cuentas, listado y revocación. Resultado de CI pendiente.
- La red de Compute continúa fail-closed: los nodos pendientes no pueden recibir trabajos.

## C2-55 — Consentimiento local vinculado criptográficamente al enrolamiento (2026-12-05)

- El agente ahora consulta su política local antes de emitir una prueba de enrolamiento y rechaza la operación si el consentimiento está ausente, revocado o pertenece a otra versión.
- `consent --accept` registra la versión contractual `axyron-compute-contributor-v1`; la versión aceptada forma parte del payload firmado Ed25519.
- El Controller exige que la prueba incluya `consentAccepted=true` y la versión exacta, y verifica ambos campos dentro de la misma firma que vincula el dispositivo al challenge y al fingerprint.
- Se añadió una prueba de API que rechaza consentimiento manipulado, acepta el proof firmado y rechaza el replay del mismo challenge. Se ampliaron las pruebas locales para exigir consentimiento vigente.
- Esto acredita que el agente local cuyo secreto de identidad firma la prueba declaró su consentimiento. **No demuestra presencia física, identidad civil, hardware genuino ni que el titular del equipo sea quien controla la cuenta**; el riesgo de compromiso del usuario local/root permanece.
- El nodo continúa en estado `pending`; no se emiten credenciales, heartbeat ni trabajos. La ejecución remota sigue deshabilitada.
- CI y seguridad se lanzaron para el commit de este bloque; el resultado se registra cuando GitHub termine. No se declara validación funcional antes de esa evidencia.

## C2-56 — Aprobación administrativa y ciclo de suspensión/revocación (2026-12-05)

- Se incorporó `POST /api/compute/enrollment/admin/nodes/:id/status`, protegido por `admin:write`.
- Transiciones permitidas: `pending -> approved`, `approved -> suspended`, `suspended -> approved`, y revocación terminal desde `pending`, `approved` o `suspended`.
- Las transiciones se realizan con bloqueo transaccional en PostgreSQL y transacción inmediata en SQLite; se registra actor, estado anterior, motivo y timestamp en `compute_node_events`.
- Una identidad revocada no puede aprobarse ni reactivarse. Los motivos administrativos son obligatorios y acotados.
- Se corrigió la fixture de pruebas de enrolamiento para firmar también `consentAccepted` y `consentPolicyVersion`, tal como exige el protocolo actual.
- Se añadieron pruebas de autorización de rol y secuencia de aprobación, suspensión, revocación y rechazo de resurrección.
- No se emiten credenciales ni se aceptan heartbeats todavía. Los nodos aprobados siguen sin capacidad de ejecutar trabajos; el Controller no despacha jobs.
- CI, auditoría de seguridad y respaldo se dispararon para el commit final de este bloque; resultados pendientes de GitHub.
