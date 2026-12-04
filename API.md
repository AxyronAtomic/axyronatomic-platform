# API — AXYRON ATOMIC PLATFORM

**Estado:** API implementada parcialmente para desarrollo; no certificada para producción. Base path: `/api`.

## Reglas de seguridad

- Las rutas de cuenta, chat, facturación, inferencia y administración requieren autenticación y/o permisos backend según el módulo.
- Validación de entradas, rate limiting y respuestas sin filtrar secretos.
- Webhooks QvaPay: validación de firma, correlación de factura, importe e idempotencia; el contrato real del proveedor debe mantenerse verificado.
- No se generan respuestas de inferencia simuladas. La inferencia real depende de un endpoint de modelo autorizado y de un proveedor compatible configurado.

## Endpoints implementados en el código actual

| Área | Rutas principales | Estado |
|---|---|---|
| Salud | `GET /api/health` | Desarrollo |
| Sistema | `/api/system` | Implementado; consultar OpenAPI |
| AEE | `/api/aee`, `/api/aee/governance` | Contratos y gobernanza; ejecución sujeta a autorización |
| OpenAPI | `GET /api/openapi.json` | Especificación ligera |
| Autenticación | `/api/auth/register`, `login`, `logout`, `me`, verificación de email, recuperación de contraseña y sesiones | Implementado parcialmente; requiere configuración segura de correo/sesiones |
| Facturación | `/api/billing/plans`, `credits`, `pricing`, `invoices`, `credits/purchase-intent` | Implementado; pagos reales dependen de credenciales y contrato QvaPay verificado |
| Chat | `/api/chat/conversations`, `/api/chat/conversations/:id/messages` | Conversaciones y creación de trabajos; no implica inferencia real disponible |
| Inferencia | `/api/inference/jobs`, `/api/inference/jobs/:id`, `sync`, `cancel` | Ciclo de trabajos implementado; proveedor/modelo real aún requiere validación |
| Administración | `/api/admin/*` | Rutas protegidas por permisos; consultar OpenAPI/código |
| AXYRON-CORE | `/api/core/license`, `/api/core/installations`, `/api/core/installations/:id/lease`, `/api/core/installations/:id/lease/status`, `/api/admin/core/leases`, `/api/admin/core/leases/:leaseId/revoke`, `/api/core/capabilities/installations/:installationId` | Licencias Ed25519 con registro persistente de leases, estado consultable por propietario, revocación administrativa auditada e inventario de instalaciones/grants; la aplicación local debe consultar el estado online para aplicar revocaciones |
| GPU Bridge | `/api/admin/gpu-bridge/*`, `/api/gpu-bridge/worker/*` | Puente sujeto a autorización y controles de gobernanza |
| Webhooks | `POST /api/webhooks/qvapay` | Fail-closed; requiere secreto y contrato de firma confirmado |

La especificación publicada por la aplicación en `GET /api/openapi.json` es la fuente para el inventario detallado de rutas y esquemas.

## Límites que no deben confundirse

- La existencia de una ruta no demuestra que el servicio externo esté conectado.
- La creación/reserva de un trabajo no demuestra que se haya ejecutado inferencia ni que exista un resultado real.
- El estado de desarrollo y las pruebas locales no equivalen a certificación de producción.
- No se acredita saldo por redirección del navegador; la confirmación debe proceder del webhook validado.
- El entrenamiento del modelo nativo se gestiona en el repositorio privado del modelo y utiliza GPU.ai como único proveedor autorizado. Esto no implica que el runtime de inferencia SaaS esté conectado a GPU.ai.

## Próximas verificaciones

1. Contratos y permisos de producción para autenticación, PostgreSQL, correo y QvaPay.
2. Integración de inferencia: validar por separado el endpoint privado, autenticación, colas, streaming, cancelación y costes; la preparación del entrenamiento nativo no se implementa en este repositorio.
3. Modelo fundacional: referencia técnica oficial `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE` (única identidad activa). Identificadores heredados pueden aparecer solo en registros históricos de auditoría.
4. Pruebas end-to-end con servicios reales solo después de autorización y presupuesto.
