# DEPLOYMENT

**Sin despliegue realizado.** VPS usado solo para desarrollo/preparación.

## Preparación (pendiente, fases futuras)
- Verificar proveedores (Cloudflare, Neon, Hugging Face privado, GPU serverless, QvaPay) con docs/precios/compatibilidad actuales.
- Configurar secretos en gestores del proveedor (nunca en repo).
- Migrar DB, ejecutar migraciones, configurar dominios/DNS para `https://axyronatomic.com` **solo con autorización explícita**.
- Desplegar frontend/API, configurar webhooks y observabilidad.

## Restricciones actuales
- No modificar servicios/Docker/DB de producción existentes en VPS. No contratar servicios ni gastar dinero sin aprobación.

## Estado actual
Monorepo listo para desarrollo local. **No desplegado.**
- API dev: `npm run dev:api` (Hono node server).
- Web dev: `npm run dev:web` (Vite). Configurar `VITE_API_BASE` si API corre en otro origen local.
- DB dev: SQLite local por defecto; no usar DBs producción VPS.

## Antes de producción (requiere autorización)
1. Verificar proveedores oficiales y costes.
2. Configurar Neon/Postgres + migraciones equivalentes.
3. Configurar secretos en plataforma destino.
4. Desplegar frontend (Cloudflare Pages candidato) y API (Workers candidato o alternativa) bajo `https://axyronatomic.com` con DNS autorizado.
5. Conectar QvaPay en modo verificado y luego productivo solo con aprobación.
6. Conectar inferencia privada AXYRON ATOMIC 2 solo con acceso técnico verificado y presupuesto autorizado.
