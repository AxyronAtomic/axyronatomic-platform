# Auditoría de Referencias Legacy a Proveedores (preparada)

**Estado:** `AUDITADO (conteo) / REMEDIACIÓN PENDIENTE` — no se realizan reemplazos parciales que rompan interfaces, tipos o pruebas.

## Hallazgo (2026-11-16)
- Búsqueda `OnlineGPU|onlinegpu|Modal|RunPod|runpod` (excl. `node_modules`, `.git`): **384 coincidencias** en repo (incluye docs históricas/evidencias, tests, código, `__pycache__/*.pyc` binarios, configs, datasets/staging JSON grandes con texto coincidente por contexto de dataset — requiere filtrado por relevancia).
- Política vigente corregida por el propietario (2026-11-18): **GPU.ai es el único proveedor GPU**. El gasto está autorizado hasta los fondos realmente disponibles; no existe un tope acumulado fijo de USD 25. El entrenamiento, evaluación formal y publicación siguen requiriendo autorizaciones independientes. Las cifras anteriores de este informe son históricas.

## Alcance probable a remediar (atómico, con tests)
1. **Config/env examples:** `.env.example`, `infra/cloudflare/workers.env.example` (vars OnlineGPU/Modal/RunPod).
2. **Código/runtime:** `packages/gpu-bridge/src/adapters/providers.ts` (`onlinegpuAdapter`), `apps/api/src/lib/gpu.ts`, `apps/api/src/app.ts`, `apps/api/src/openapi.ts`, tipos/contratos relacionados.
3. **Tests:** `apps/api/src/gpu-bridge.test.ts`, `apps/api/src/lib/gpu.test.ts`, `tests/integration/*`, `tests/model-native/*onlinegpu*` y expectativas de provider.
4. **Scripts/docs:** `training/native/README.md`, `GPU_PROVIDERS.md`, `PROJECT_STATUS.md`, `API.md`, `CHANGELOG.md`, docs históricas (decidir: actualizar "estado actual" vs preservar histórico con anotación explícita).
5. **Excluir/ignorar:** binarios `__pycache__`, `node_modules`, datos de corpus/staging que contengan cadenas no relacionadas a proveedor (validar caso por caso), y archivos WIP nativos activos.

## Plan atómico seguro (ventana coordinada)
1. Congelar alcance: lista exacta de archivos fuente + tests afectados.
2. Definir contrato objetivo: mantener `local`/dry-run y referencia autorizada `gpu.ai` solo donde corresponda a policy/config futura; eliminar identificadores no autorizados de paths ejecutables.
3. Cambio en un solo lote coherente: tipos → adaptadores → API → tests → env examples → docs vigentes.
4. Ejecutar typecheck/tests relevantes (packages/api/integration afectados) y corregir regresiones.
5. Commit/push separado con evidencia; no mezclar con WIP ajeno.

**Riesgo:** reemplazo parcial romperá compilación/interfaces/pruebas y puede inducir configuración errónea. No ejecutar hasta ventana segura.
