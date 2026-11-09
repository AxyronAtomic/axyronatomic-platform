# AXYRON ATOMIC GPU BRIDGE

## Estado (Phase 2)
- **IMPLEMENTADO / PROBADO LOCALMENTE (mock/simulado):** módulo portable `packages/gpu-bridge` (tipos/protocolo v1, validación de envelopes, frescura, replay guard, autorización por job, auth token worker hasheado con expiración/revocación en esquema+controlador, store de objetos portable + memoria, transporte HTTP polling simulado, adapters provider, checkpoints SHA-256/partes reanudables, config nativa estricta `init:random`), tablas/migraciones DB, rutas admin y worker (`/api/admin/gpu-bridge/*`, `/api/gpu-bridge/worker/*`), notebook Colab scaffold, docs de arquitectura/seguridad/instalación/migración.
- **VALIDADO EN SERVICIO REAL:** no. **Sin conexión real a Google Colab/GPU autorizada validada.** No declarar conectado/validado real sin sesión autorizada probada.
- **PENDIENTE:** sesión Colab real autorizada, transporte productivo/TLS/deploy, replay store distribuido, KMS/secret manager, object storage cloud real, ejecución/reanudación real de entrenamiento, rate limits edge, hardening operacional.

## Separación
1. Plataforma comercial/inferencia AXYRON ATOMIC 2.
2. Inferencia comercial Modal/RunPod.
3. GPU Bridge entrenamiento/experimentos (independiente). Sin colas/estados/presupuestos compartidos con inferencia comercial.

## Protocolo
Workers usan HTTPS saliente/polling, bearer token de worker, header de sesión, envelopes `axyron.gpu-bridge.v1` con `requestId/nonce/ts/type/payload`, acciones permitidas explícitas, rechazo de replay/timestamp inválido/job no autorizado. Nunca ejecutar instrucciones arbitrarias.

## Entrenamiento nativo
`init:"random"` obligatorio; arquitectura/tokenizer/corpus/training explícitos (incl. gradient accumulation/checkpointing/optimizer/scheduler/pasos/checkpoints/evaluación). **No** pesos Qwen/DeepSeek/ATOMIC 1.1 como init. T4 16GB: viable para pruebas/escenarios acotados; entrenamiento completo 10B+ **no afirmado** sin estrategia/validación.

## Portabilidad
VPS actual temporal. Sin rutas/IP fijas/Docker-only como dependencia arquitectónica del protocolo; interfaces/adapters para storage/DB/transport/provider/registry. Ver `docs/INFRASTRUCTURE_MIGRATION.md`.
