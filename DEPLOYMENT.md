# DEPLOYMENT

**Sin despliegue realizado.** VPS usado solo para desarrollo/preparación.

## Preparación (pendiente, fases futuras)
- Verificar proveedores (Cloudflare, Neon, Hugging Face privado, GPU serverless, QvaPay) con docs/precios/compatibilidad actuales.
- Configurar secretos en gestores del proveedor (nunca en repo).
- Migrar DB, ejecutar migraciones, configurar dominios/DNS para `https://axyronatomic.com` **solo con autorización explícita**.
- Desplegar frontend/API, configurar webhooks y observabilidad.

## Restricciones actuales
- No modificar servicios/Docker/DB de producción existentes en VPS. No contratar servicios ni gastar dinero sin aprobación.
