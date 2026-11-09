# AXYRON ATOMIC GPU BRIDGE (infraestructura de entrenamiento)

## Estado
**IMPLEMENTADO (base) + PROBADO local**. **Sin conexión real a Google Colab validada** (prohibido declararla sin sesión GPU autorizada probada). Sin entrenamientos reales, sin despliegues, sin cambios operativos, sin consumo de créditos.

## Alcance
Módulo independiente para administrar trabajadores GPU intercambiables (VPS Korzadi + workers externos efímeros como Colab) para **experimentos de entrenamiento desde inicialización aleatoria** con arquitectura/tokenizer/corpus/entrenamiento explícitos.

## Separación estricta
1. Plataforma comercial/inferencia AXYRON ATOMIC 2 (Modal/RunPod). **No mezclada.**
2. Proveedores inferencia: Modal/RunPod conservados.
3. GPU Bridge: solo orquestación/control de entrenamiento/experimentos. **No expone pesos al navegador.**

## Restricciones de modelo
- `init: "random"` obligatorio. **No usar pesos Qwen, DeepSeek ni ATOMIC 1.1 como inicialización** del modelo nativo. Validado en config/experimentos.

## Componentes
`packages/gpu-bridge`: tipos, controller/jobs, sesiones worker, detección hardware por fixtures, auth hash de token, transfer/checkpoint integridad SHA-256, recovery por desconexión, config de experimentos, adapters futuros.
DB: `worker_sessions`, `training_experiments`, `training_jobs`, `training_checkpoints`.
API admin: `/api/admin/gpu-bridge/*` (RBAC admin, mismo sistema de usuarios). UI integrada en panel admin existente.
Colab: `infra/colab/AXYRON_ATOMIC_GPU_BRIDGE_worker.ipynb` reproducible (detección, placeholders auth segura, validación defensiva).

## Seguridad
- No puertos admin abiertos desde aquí. No credenciales en Git. Tokens worker hasheados; transporte/autenticación real de sesión autorizada pendiente.
- No asumir Colab/T4 permanente.

## Pendiente de autorización/prueba real
- Sesión Colab/GPU real autorizada, canal seguro de control/transferencia, ejecución real de jobs, reanudar desde checkpoint en entorno real.
