# AXYRON ATOMIC — Autonomous Evolution Engine

Plataforma propietaria de IA: modelo fundacional propio, AEE, aplicación web/SaaS, backend, infraestructura, seguridad y servicios comerciales.

## Identidad oficial

- Proyecto: AXYRON ATOMIC — Autonomous Evolution Engine
- Modelo de primera generación: AxyronAtomic-v1.0-APEX-AEE
- Repositorio: https://github.com/AxyronAtomic/axyronatomic-platform
- Rama de trabajo: master
- Destino privado único: https://huggingface.co/AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE

## Decisiones vigentes

- Trabajar sobre el repositorio oficial y master. No crear repositorios ni ramas alternativas.
- El modelo se entrena desde cero con inicialización aleatoria. No usar modelos base, Qwen, LoRA ni pesos de terceros.
- Objetivo de primera generación: arquitectura de 30B parámetros y contexto de 128K. No reducir estos objetivos sin autorización expresa.
- GPU.ai es el único proveedor GPU permitido para el primer entrenamiento.
- No existe un límite máximo de gasto preestablecido para el entrenamiento. Los costes estimados y reales deben comunicarse con transparencia antes y durante la ejecución.
- El repositorio Hugging Face canónico debe permanecer privado.
- La autorización vigente de datos cubre ingestión y construcción train-only del tokenizer para seis fuentes aprobadas. No autoriza por sí sola entrenamiento, evaluación ni publicación.
- Entrenamiento, evaluación y publicación son autorizaciones separadas.
- No publicar pesos ni checkpoints sin autorización expresa.

## Estado operativo actual

- El tokenizer ByteBPE de 32.768 tokens y su manifiesto están presentes en el repositorio privado de Hugging Face.
- El paquete de entrenamiento de Hugging Face procede de un commit antiguo de GitHub y necesita sincronizarse con master.
- La inspección del repositorio HF no encontró train.jsonl, manifest.json ni archivos JSONL del corpus. El corpus no debe publicarse en HF; debe suministrarse al worker GPU.ai mediante almacenamiento privado aprobado y montaje de solo lectura.
- No hay entrenamiento real completado ni GPU provisionada.

## Documentación de referencia

- [Estado actual verificado](./docs/PROJECT_PROGRESS.md)
- [Estado y sincronización del paquete HF](./docs/HF_TRAINING_PACKAGE_STATUS.md)
- [Índice de documentación vigente](./docs/README.md)
- [Hoja de ruta](./ROADMAP.md)
- [Plan maestro](./docs/PRODUCTION_MASTER_PLAN.md)
- [Gates y autorizaciones](./docs/PRODUCTION_GATES.md)
- [Runbook GPU.ai](./docs/gpu-training-prep/GPU_TRAINING_RUNBOOK.md)
- [Auditoría del tokenizer](./docs/gpu-training-prep/TOKENIZER_AUDIT.md)
- [Arquitectura AEE de 30 workers](./docs/model-native/AXYRON_AEE_30_WORKERS_ARCHITECTURE_PLAN.md)

La presencia de código o documentación no demuestra que una función esté validada en producción. Todo estado debe respaldarse con archivos, hashes, pruebas o ejecuciones verificables.
