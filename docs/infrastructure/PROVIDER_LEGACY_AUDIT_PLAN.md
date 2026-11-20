# Auditoría de referencias heredadas en integraciones GPU

**Estado:** revisión documental actualizada el 2026-11-20. Este documento no autoriza provisión, ejecución ni gasto.

## Política vigente

GPU.ai es el único proveedor autorizado para el primer entrenamiento del modelo nativo. No existe un límite acumulado fijo de gasto GPU; antes de provisionar se deben verificar los fondos realmente disponibles y todos los cargos. Entrenamiento, evaluación y publicación mantienen autorizaciones independientes.

El runtime, el corpus, el tokenizer y la preparación específica del modelo se mantienen en el repositorio privado `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`. Este repositorio de plataforma conserva únicamente los contratos y componentes compartidos necesarios para la integración.

## Hallazgo de plataforma

La limpieza del repositorio retiró las rutas específicas del modelo nativo, pero los paquetes compartidos de GPU Bridge/orquestación todavía contienen interfaces y adaptadores heredados orientados a proveedores. Su presencia no debe interpretarse como autorización ni como proveedor operativo para el primer entrenamiento.

Archivos compartidos que requieren revisión técnica coordinada antes de modificar:
- `packages/gpu-bridge/src/adapters/providers.ts`
- `packages/gpu-bridge/src/types.ts`
- `packages/gpu-orchestrator/src/index.ts`
- `packages/gpu-orchestrator/src/types.ts`
- `apps/api/src/lib/gpu.ts`
- `apps/api/src/openapi.ts`
- Pruebas unitarias e integración que fijan contratos de proveedor.

## Alcance de la siguiente remediación técnica

1. Determinar qué adaptadores son contratos genéricos de plataforma y cuáles son rutas específicas de entrenamiento que ya pertenecen al repositorio privado del modelo.
2. Mantener el protocolo worker y los contratos compartidos necesarios para la aplicación.
3. Alinear la selección de proveedor de entrenamiento con GPU.ai sin romper los flujos de inferencia comercial ni adaptadores no relacionados.
4. Actualizar tipos, adaptadores, API, OpenAPI, configuración y pruebas en un mismo cambio coherente.
5. Ejecutar typecheck, pruebas específicas y suite de integración sobre el commit exacto antes de declarar la remediación terminada.

## Estado de validación

- La separación documental y de directorios del modelo nativo fue verificada en `main` y `master`.
- Esta auditoría no ejecutó pruebas ni modificó los adaptadores compartidos.
- No se ha validado una sesión real de GPU.ai.
- No se debe afirmar que las referencias de proveedor heredadas en código compartido están totalmente remediadas hasta completar el cambio y sus pruebas.

