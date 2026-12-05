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
- Pruebas automatizadas añadidas para el contrato de supervisor y validación de políticas; no ejecutadas.

## No entregado / bloqueos deliberados

- No hay enrolamiento con Controller, certificados de dispositivo ni revocación remota: requiere endpoints y registro de Carrera 3.
- No hay heartbeat, polling, recepción de trabajos ni transporte de resultados.
- El supervisor solo valida envelopes; no tiene cola durable, replay store, model allowlist, runtime executor ni aplicación real de presupuestos.
- No hay runtime sandboxed ni aislamiento de procesos. Se diagnostican prerrequisitos, pero ninguna plataforma se declara aislada.
- No se modifica cgroup, namespaces, firewall, seccomp ni configuración del host. La visibilidad de archivos/controladores y el permiso W_OK no prueban que el proceso tenga delegación efectiva.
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
| C2-10 | Diagnóstico de prerrequisitos Linux | src/runtime-readiness.mjs | Añadido; solo lectura, no demuestra delegación ni aislamiento |

No se aumenta el progreso global ni se marca Carrera 2 como terminada con este corte.
