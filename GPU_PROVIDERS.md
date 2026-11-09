# GPU_PROVIDERS

**Estado:** investigación/implementación pendiente (FASE 0/8). No se contrata ni ejecuta GPU.

## Candidatos a evaluar
RunPod Serverless, Modal, otros compatibles. **No seleccionar por precio anunciado sin cumplir requisitos técnicos.**

## Criterios de selección (orquestador)
Precio real por ejecución, VRAM, arquitectura compatible, tamaño del modelo, cuantización, contexto solicitado, memoria KV, arranque, latencia, disponibilidad, región, concurrencia, almacenamiento, rendimiento, coste total estimado.

## AXYRON ATOMIC 2 — requisitos reales
**No verificados** desde este entorno (HF 401). No asumir VRAM/contexto/cuantización. Meta 250B/125K = objetivo futuro.

## Implementación parcial (FASE 8 base)
- `packages/gpu-orchestrator`: selección por compatibilidad/coste estimado; bloquea si no hay proveedor compatible, si faltan créditos reservados, si excede presupuesto operativo, o si `allowPaidExecution=false` (por defecto seguro). Adaptadores reales RunPod/Modal **no configurados** (sin costes/autorización/credenciales). Requisitos reales AXYRON ATOMIC 2 **no verificados**.
