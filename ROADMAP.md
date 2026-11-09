# ROADMAP — AXYRON ATOMIC PLATFORM

Estado real (actualizar en cada fase). No marcar completado sin implementación y comprobaciones.

| Fase | Descripción | Estado | Notas |
|------|-------------|--------|-------|
| 0 | Auditoría del entorno y del modelo | **Parcial** | Entorno/repos auditados; Axyron-Atomic intacto. HF `Korzadi/AXYRON-ATOMIC-2` **sin acceso verificado** (API 401 con token probado; requiere token válido/permiso o export técnico). Meta 250B/125K = objetivo futuro. |
| 1 | Arquitectura, planificación y estructura del repo | **En curso (base implementada)** | Monorepo TS (api/web/shared), tests+typecheck OK, docs FASE 1. Falta ADRs/CI endurecido y expansión de módulos. |
| 2 | Frontend y diseño visual | Pendiente | UI inicial existe; falta sistema completo de rutas/auth/chat/billing/admin. |
| 3 | Backend y API | Pendiente | Health+estado inferencia; falta auth, dominio, validación, rate limit real. |
| 4 | Base de datos y migraciones | Pendiente | Neon candidato; no usar DBs producción VPS. |
| 5 | Registro, autenticación y permisos | Pendiente | |
| 6 | Suscripciones y sistema de créditos | Pendiente | Ledger transaccional/inmutable requerido. |
| 7 | Integración QvaPay en modo de pruebas | Pendiente | Docs oficiales actuales; sin pagos reales; webhooks firmados+idempotentes. |
| 8 | Orquestador GPU y adaptadores | Pendiente | Sin contratar GPU ni costes. |
| 9 | Integración privada con AXYRON ATOMIC 2 | Pendiente | Bloqueado por verificación técnica/acceso autorizado al modelo/endpoint. |
| 10 | Chat, historial y consumo | Pendiente | Sin simulación de respuestas. |
| 11 | Panel administrativo | Pendiente | |
| 12 | Seguridad, auditoría y pruebas completas | Pendiente | |
| 13 | Documentación y preparación para producción | Pendiente | Sin despliegue. |

## Próximo paso
FASE 1 (continuar): endurecer estructura (lint/format/CI local), contratos API, scaffolding DB/auth/ledger; en paralelo obtener **acceso HF válido** para auditoría técnica real de AXYRON ATOMIC 2.
