# Roadmap — AXYRON ATOMIC Platform

**Actualizado:** 2026-11-21  
**Rama:** `master`  
**Fuente:** código, CI/workflows y [docs/PROJECT_PROGRESS.md](./docs/PROJECT_PROGRESS.md).

Este roadmap cubre la plataforma. El modelo nativo, corpus, tokenizer y entrenamiento están en el repositorio privado `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.

## Estado verificado (local)

| Check | Resultado | Fecha |
|---|---|---|
| `npm run typecheck` | PASS | 2026-11-21 |
| `npm run test` | PASS | 2026-11-21 |
| `npm run build` | PASS | 2026-11-21 |

No hay evidencia nueva de staging/producción, pagos reales, inferencia privada real ni GPU.ai provisionado.

## Dominios de plataforma

| Dominio | Estado | Siguiente paso verificable |
|---|---|---|
| Identidad/arquitectura | En progreso | Consolidar ADRs y contratos con evidencia de CI verde. |
| AEE 10 motores | En progreso | Cerrar atomicidad end-to-end, journal fuerte y recuperación. |
| AEE 30 trabajadores | En progreso | Runtime/scheduler durable, aislamiento y aceptación por equipo. |
| Web/SaaS | En progreso | Hardening UX, errores, accesibilidad y e2e en staging. |
| Backend/API | En progreso | Revalidar suite completa en CI y contratos OpenAPI/edge. |
| Persistencia | En progreso | Validar PostgreSQL productivo, concurrencia, backup/restore. |
| GPU Bridge/infra | En progreso | Validar control plane con proveedor autorizado; sin gasto no autorizado. |
| Inferencia privada | En progreso | Endpoint/modelo privado real con auth, cuotas, observabilidad. |
| Seguridad/gobernanza | En progreso | Pruebas adversariales, secrets, rate limits, drills. |
| Comercial/QvaPay | En progreso | Contrato merchant, firma/webhook, conciliación real autorizada. |
| IP/cumplimiento | Pendiente | Revisión legal, licencias, NOTICE, derechos terceros. |
| Operaciones/despliegue | Pendiente | Staging, DNS/TLS, observabilidad, rollback, runbooks probados. |
| Integración/aceptación | Pendiente | Matriz end-to-end con evidencia por gate. |

## Prioridades inmediatas

1. **Mantener CI verde**: typecheck/test/build/security sin refs a componentes fuera del repo.
2. **Limpiar documentación**: solo docs vigentes, sin reportes sintéticos o históricos como estado actual.
3. **Cerrar persistencia PG**: migraciones, concurrencia, integración aislada reproducible.
4. **Cerrar seguridad operativa**: auditoría, rate limits, secretos, incident response drill.
5. **Preparar staging**: despliegue controlado, observabilidad y rollback antes de producción.

## Reglas

- No declarar producción, integración real o validación externa sin evidencia.
- No entrenar/evaluar/publicar modelo sin autorizaciones separadas.
- GPU.ai único para primer entrenamiento del modelo; verificar fondos/cargos en vivo.
- No commits con secretos, artefactos basura o datos sintéticos.
