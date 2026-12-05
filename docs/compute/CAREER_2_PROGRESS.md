# Carrera 2 — Compute Node Agent

**Estado: implementación parcial; no apto para contribución remota ni producción.**

## Entregado en este corte

- Workspace independiente `@axyron/compute-node-agent`, Node.js 20+, sin dependencias nuevas.
- Perfil local de SO, arquitectura, CPU, memoria y detección GPU oportunista para NVIDIA, AMD ROCm, Windows WMI y macOS System Profiler.
- Política local con consentimiento explícito; desactivar por defecto; revocación local que deshabilita la contribución.
- Persistencia atómica de política y permisos POSIX restrictivos.
- CLI para perfil, estado, consentimiento y límites locales configurables.
- Pruebas automatizadas añadidas, pero **no ejecutadas**.

## No entregado / bloqueos deliberados

- No hay enrolamiento con Controller, certificados de dispositivo ni revocación remota: requiere los endpoints y el registro de Carrera 3.
- No hay heartbeat, polling, recepción de trabajos ni transporte de resultados.
- No hay runtime sandboxed ni aislamiento de procesos.
- Los límites GPU/temperatura/ancho de banda se guardan como preferencias, pero todavía no se aplican a un runtime.
- No se implementa servicio Windows, daemon Linux/macOS, auto-update ni instalador firmado.
- No se afirma soporte GPU universal: la detección depende de utilidades y controladores locales.
- No se conecta ni modifica el worker GPU.ai existente.

## Criterios de aceptación de este corte

| ID | Requisito | Evidencia | Estado |
|---|---|---|---|
| C2-01 | Workspace aislado del worker GPU.ai | `workers/compute-node-agent/package.json` | Aprobado por inspección |
| C2-02 | Perfil local multiplataforma sin datos de host innecesarios | `src/hardware-profile.mjs` | Parcial; detección no probada en Windows/macOS |
| C2-03 | Consentimiento opt-in y revocación local | `src/local-policy.mjs` | Aprobado por inspección; tests no ejecutados |
| C2-04 | Preferencias locales validadas | `src/local-policy.mjs` | Aprobado por inspección; enforcement pendiente |
| C2-05 | Cliente seguro conectado al Controller | No existen endpoints Controller aún | Bloqueado por Carrera 3 |
| C2-06 | Ejecución aislada y control de recursos | No implementado | Pendiente |
| C2-07 | Empaquetado e instalación Windows/Linux | No implementado | Pendiente |

No se aumenta el progreso global ni se marca Carrera 2 como terminada con este corte.
