# DATABASE

**Estado:** implementación PostgreSQL integrada parcialmente; no declarar producción lista. La base SQLite continúa soportada para desarrollo y pruebas. La configuración de PostgreSQL y sus migraciones deben ejecutarse únicamente en entornos aislados/autorizados.

## Alcance funcional

- Usuarios, credenciales/sesiones (según estrategia), roles/permisos.
- Planes/suscripciones, facturas/pagos y reconciliación.
- **Ledger de créditos transaccional e inmutable**: movimientos auditables, reservas, consumo, liberación/devolución y ajustes administrativos. Debe impedir saldos negativos y duplicados.
- Conversaciones/mensajes, trabajos GPU, uso/costes y auditoría.
- Separación estricta de datos por usuario; autorización en backend.

## Implementación existente

- `packages/db`: esquema Drizzle y migrador SQLite (`better-sqlite3`) para desarrollo/pruebas locales. Ruta por defecto: `/tmp/opencode/axyron-dev.sqlite` (`DATABASE_PATH`).
- Tablas base: users, sessions, login_attempts, plans, subscriptions, credit_ledger (índice único de idempotencia), invoices, gpu_jobs, conversations, messages y audit_log.
- Ledger: operaciones `grant/reserve/consume/release` con claves de idempotencia. La reserva reduce el saldo disponible; el consumo liquida la reserva sin descontar dos veces.
- El runtime PostgreSQL incluye persistencia del ledger y ciclo de vida de reservas, además de sincronización/cancelación/recuperación del ciclo de inferencia.
- Las migraciones SQLite están versionadas y transaccionales (0001–0005). El runner PostgreSQL usa `pg_advisory_lock` para serializar migraciones.
- La consolidación de base de datos incorpora índices, restricciones/controles de integridad y pruebas de contrato para mantener paridad entre adaptadores.

## Estado de verificación documentado

Los PRs de runtime PostgreSQL, ciclo de inferencia y consolidación de base de datos fueron integrados. Sus evidencias históricas documentan pruebas con PostgreSQL 16 aislado, migraciones concurrentes, suite de workspace, typecheck y build satisfactorios.

Estas evidencias no certifican un entorno productivo ni sustituyen una ejecución actual de CI. No se debe afirmar que existe validación HTTP E2E completa, backup/restore probado en recuperación real o autorización de despliegue si no se adjuntan resultados reproducibles.

## Pendientes para cerrar la fase

1. Reforzar la protección del migrador para que valide explícitamente el destino/entorno y no dependa únicamente de que el llamador entregue un pool seguro.
2. Verificar conversiones de `INTEGER`, `BIGINT` y `NUMERIC` entre PostgreSQL, el driver y JavaScript; mantener límites de enteros seguros.
3. Completar pruebas de idempotencia y conflictos del ledger, incluyendo todos los atributos que definen una operación.
4. Probar migración desde estados antiguos, reejecución, rollback y dos migradores concurrentes con bases sintéticas aisladas.
5. Ejecutar y documentar un ciclo de backup y restauración con datos sintéticos, verificando integridad posterior.
6. Añadir pruebas HTTP E2E reales usando PostgreSQL, sin mocks para declarar integración completa.
7. Documentar comandos, variables no secretas, requisitos, límites y procedimientos de recuperación; nunca incluir valores de secretos ni contenido de `.env`.

## Reglas de seguridad operativa

- No ejecutar migraciones contra producción ni contra bases de datos del VPS durante desarrollo o pruebas.
- No borrar, reinicializar ni sobrescribir bases de datos existentes.
- Usar instancias y datos sintéticos aislados para pruebas de migración, concurrencia y restauración.
- No imprimir ni copiar secretos, credenciales o archivos `.env`.
- No desplegar ni modificar infraestructura sin autorización explícita.
- La infraestructura actual del VPS no es el destino definitivo del proyecto; mantener la portabilidad y evitar dependencias permanentes en ese servidor.
