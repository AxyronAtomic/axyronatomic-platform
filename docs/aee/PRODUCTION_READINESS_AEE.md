# AEE Production Readiness (honesto)

## Fases base implementadas localmente (0-12, código+DB+API admin+UI+tests dev)
- F0 diseño, F1 Atomic Core, F2 Memory + GPU Bridge boundary read-only, F3 Evaluation local, F4/5 Training/Experiment proposals (referencian GPU Bridge, **sin ejecución**), F6 Learning base sobre memoria/evaluaciones locales, F7 Research gobernado local (sin crawling/publish), F8 Optimization proposals (sin mutación automática), F9 Evolution versioning + promotion requests (**promoción producción bloqueada**), F10 Recovery diagnosis/planes locales (**sin acciones infra reales**), F11 contracts/APIs/tests, F12 panel y checklist.

## Validación real
- **Validado localmente:** typecheck + tests Node + build web (SQLite dev/mocks). Sin GPU/Colab real, sin deploy, sin publicación, sin pagos reales, sin datos productivos.
- **NO validado en servicio real:** Cloudflare/Workers runtime split (Node/SQLite/FS actual), PostgreSQL prod/locking distribuido, HTTPS/TLS de control plane desplegado, object storage cloud real, auth distribuida, colas/jobs productivos, observabilidad prod, seguridad operativa completa, performance/carga, continuidad de negocio.

## Bloqueantes para producción real
1. Runtime split/refactor (API Node actual no deployable en Workers tal cual) + storage/DB productiva (PostgreSQL, migraciones/atomicidad probada).
2. Secretos/config prod verificados (sin secretos en Git), auth/RBAC/auditoría endurecida, rate limiting/WAF/monitoring.
3. GPU Bridge/entrenamiento: solo tras sesión real autorizada validada, control plane HTTPS desplegado, contratos verificados, idempotencia/concurrencia en PostgreSQL/multi-instancia.
4. AEE autonomía: promoción/deploy/publish/training real requieren aprobaciones y evidence real; **nunca automáticos a producción** en estado actual.
5. Legal/licencias/compliance (AXYRON/Qwen/base, términos) y runbooks/rollback.

## Política
Etiquetar todo como `local_dev`, `simulado`, `preparado`, `no_validado_real` según corresponda. No reclamar producción lista sin validación real de servicio + gates operativos.
