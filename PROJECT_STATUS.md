# PROJECT STATUS — plataforma AXYRON ATOMIC

**Corte:** 2026-11-20  
**Repositorio:** `AxyronAtomic/axyronatomic-platform`

La limpieza de separación del modelo nativo quedó aplicada y verificada en GitHub:
- `main`: `704a19e4198a3abae3badaa1b6f0a92c62ecce34` — 454 archivos.
- `master`: `30255245f5ac2d32108d4ffcf4c6f7c7c0081a67` — 429 archivos.

Este repositorio conserva la aplicación web/SaaS, API, pagos, paquetes compartidos AEE, persistencia, GPU Bridge, seguridad, infraestructura y operaciones. El runtime, corpus, tokenizer, entrenamiento y documentación específica del modelo nativo pertenecen al repositorio privado `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.

La tabla de progreso por fase/dominio y sus límites de validación está en [docs/PROJECT_PROGRESS.md](./docs/PROJECT_PROGRESS.md). No hay porcentaje global ponderado certificado. No se ejecutó una nueva suite completa, build o typecheck después de la limpieza; no se declara producción.

Decisiones vigentes: GPU.ai como proveedor único del primer entrenamiento; sin límite acumulado fijo de gasto GPU (verificar fondos disponibles y cargos antes de provisionar); entrenamiento, evaluación y publicación con autorizaciones independientes; repositorio Hugging Face canónico privado.
