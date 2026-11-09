# Infrastructure Migration (Planned, Not Executed)

VPS Korzadi es **temporal**. Migración **no ejecutada**.

## Componentes a migrar
- Control plane (API/admin/worker protocol): servicio portable con HTTPS/TLS; separar runtime Node stateful de edge si aplica.
- Base de datos: migrar SQLite/dev a Postgres/Neon u otro gestionado con integridad referencial, backups y auditoría.
- Storage: checkpoints/manifiestos/resultados a object storage cloud mediante adapter `ObjectStore`; verificar SHA-256/recepción antes de borrar origen.
- Secretos: KMS/secret manager; tokens worker rotables/revocables; nunca en repo/logs.
- Red: dominio `axyronatomic.com`, TLS, WAF/rate limits, sin puertos admin expuestos.

## Compatibilidad Cloudflare (validación de arquitectura)
- **Compatible como capa edge**: fetch-based handlers, APIs HTTP, Pages, reglas de seguridad.
- **No asumir directo en Workers**: runtime Node completo, `better-sqlite3`, filesystem persistente VPS, procesos largos de entrenamiento, sockets arbitrarios. Separar control/stateful services (Node container/service + managed DB/object storage) y usar Workers/Pages/Queues solo donde encajen.
- GPU Bridge training pesado debe permanecer en worker plane GPU externo/orquestado; control plane solo coordina/autoriza/valida.

## Preservación
Export/import verificable, replay de migraciones, checks SHA-256 de artefactos, cutover autorizado, revocación/rotación de credenciales, sin borrado destructivo hasta verificación.

## Requiere autorización
Cualquier despliegue, DNS, DB/storage productivo, migración, rotación en vivo, o gasto de recursos.

## Phase 5 notes
- Separar edge fetch/Hono de servicios Node stateful. Workers: bindings D1/Hyperdrive/Queues/KV/R2 solo tras refactor y validación; no asumir `better-sqlite3`/FS.
- PostgreSQL gestionado requerido para idempotencia/concurrencia productiva; migraciones versionadas y pruebas reales pendientes.
- Checkpoints/manifiestos en object storage cloud con autorización por worker/job; links firmados con expiración/permisos mínimos cuando se implementen.

## Phase 6 (preparación, no ejecutada)
- PostgreSQL: schema draft actualizado con lease/owner/retention; faltan adapter transaccional real, migraciones versionadas, `FOR UPDATE SKIP LOCKED`/claim atómico distribuido, pruebas PG reales, integridad/auditoría productiva. **No conectar/ejecutar migraciones productivas.**
- Cloudflare: API actual no es edge-safe por `better-sqlite3`/FS/Node; separar runtime antes de claim de compatibilidad.
- Object storage: contrato definido parcialmente; S3-compatible **no implementado** (placeholder sin credenciales). Requiere adapter real autorizado + controles.
- GPU/Colab/Modal/RunPod: sin conexiones reales, sin entrenamiento, sin créditos.
