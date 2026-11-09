# ROADMAP — AXYRON ATOMIC PLATFORM

Estado real (actualizar en cada fase). No marcar completado sin implementación y comprobaciones.

| Fase | Descripción | Estado | Notas |
|------|-------------|--------|-------|
| 0 | Auditoría del entorno y del modelo | **En curso / parcial** | Entorno auditado; HF `Korzadi/AXYRON-ATOMIC-2` devolvió HTTP 401 desde este entorno (sin acceso verificado). Modelo local en VPS no modificado. |
| 1 | Arquitectura, planificación y estructura del repo | Pendiente | |
| 2 | Frontend y diseño visual | Pendiente | |
| 3 | Backend y API | Pendiente | |
| 4 | Base de datos y migraciones | Pendiente | |
| 5 | Registro, autenticación y permisos | Pendiente | |
| 6 | Suscripciones y sistema de créditos | Pendiente | |
| 7 | Integración QvaPay (modo pruebas) | Pendiente | Requiere docs oficiales actuales; sin pagos reales. |
| 8 | Orquestador GPU y adaptadores | Pendiente | Sin contratar GPU ni generar costes. |
| 9 | Integración privada con AXYRON ATOMIC 2 | Pendiente | Depende de acceso técnico verificado al modelo y endpoint autorizado. |
| 10 | Chat, historial y consumo | Pendiente | |
| 11 | Panel administrativo | Pendiente | |
| 12 | Seguridad, auditoría y pruebas completas | Pendiente | |
| 13 | Documentación y preparación para producción | Pendiente | Sin despliegue. |

## Próximo paso
Completar FASE 0 (documentar limitaciones de acceso al modelo) e iniciar FASE 1 (estructura monorepo/app, convenciones, CI local, ADRs).
