> **SUPERSEDED 2026-11-13 — DO NOT EXECUTE:** This plan targeted Google Colab T4. The owner has selected OnlineGPU for the first training and changed the sole Hugging Face destination to `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`. Keep this document as historical context only. Follow [OnlineGPU GPU Training Runbook](../gpu-training-prep/GPU_TRAINING_RUNBOOK.md) and [OnlineGPU Capacity Plan](../gpu-training-prep/ONLINEGPU_CAPACITY_AND_DEPLOYMENT_PLAN.md).

# AXYRON ATOMIC 2 — Entrenamiento progresivo en NVIDIA T4 (Colab) y publicación validada en Hugging Face

> **Estado**: flujo preparado para ejecución manual en Google Colab (NVIDIA T4). **No ejecutado en T4 en este entorno. No se afirma entrenamiento, mejora de capacidades ni publicación real de checkpoints.** PR #16 fue **fusionada** en `main` (merge commit `c6e8009724eded2cb96c709bb6256b64eb43860e`).

## 1. Referencias verificadas (GitHub `main`)

- Repositorio: `korzadi/axyronatomic-platform`
- Modelo HF destino (solo publicación verificada opcional): `AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine`
- Motor nativo auditado (commit verificable en `main`): `7046540c3c3194d42cb7fb4c4c13b7f68e5c7e20` (ancestro de `main`)
- Merge PR #16: `c6e8009724eded2cb96c709bb6256b64eb43860e`
- **Commit de preparación/scripts T4 progresivo**: SHA completo del commit de esta rama/PR (debe verificarse explícitamente en preflight/notebook; no reutilizar SHAs obsoletos).

## 2. Reglas e invariantes (obligatorias)

- Rama nueva desde `main` actualizado, PR abierta **sin fusionar**, sin commits en `main`, sin modificar/desplegar VPS, sin GPU de pago.
- Motor nativo AXYRON ATOMIC 2: pesos aleatorios locales; **prohibido** pesos/adaptadores/tokenizers/vocabularios/profesores/destilación externos y **prohibido** ATOMIC 1.1 como base/fuente.
- ByteBPE nativo aprendido **solo** con `train`. `train`/`validation`/`test` separados; `test` **nunca** en entrenamiento ni selección de parámetros.
- Evaluación de dominio: pérdida **solo** sobre tokens de completion (prompt excluido).
- No borrar corpus/checkpoints/evidencias existentes. No fabricar corpus/métricas.
- **No imprimir ni versionar secretos** (HF token solo desde Colab Secrets/entorno seguro en runtime; nunca en notebook/URL/logs/código).
- Estimaciones de memoria = **proxy/planificación, no mediciones**. VRAM pico reportada solo si proviene de medición CUDA real (`max_memory_allocated/reserved`).

## 3. Entrenamiento progresivo (medido, seguro)

Artefactos: `training/native/t4_progressive/progressive_train.py`, `config.py`, `evidence.py`, `publish_hf.py`, `progressive_plan.json` (generado).

- Comprueba T4 + CUDA funcional y coherencia de commits (engine/prep) antes de ejecutar.
- Mide VRAM disponible antes de cada experimento (`torch.cuda.mem_get_info`) y registra snapshot.
- Ejecuta configuración escalonada (ladder): prueba corta de memoria/rendimiento/probe antes de runs mayores.
- Selecciona/avanza solo según **mediciones reales** y margen de VRAM medido (headroom); detiene escalado ante OOM/fallo de memoria/no-finito.
- Registra por run: parámetros, pasos, tokens/streams según motor, tiempo, pérdidas train/val, evaluación test independiente post-entrenamiento, **VRAM máxima medida**.
- Checkpoints recuperables en **Google Drive** (OUT_DIR persistente); reanudación desde `checkpoint-last.pt` con estado consistente (motor existente: modelo/opt/scheduler/scaler/RNG/config/tokenizer/corpus hashes verificados).
- **10B en T4 16 GB**: no afirmar entrenable completamente; determinar máximo viable mediante pruebas reales medidas.
- **Cambio de arquitectura/tamaño**: cada tamaño es experimento independiente (init aleatoria). No afirmar conservación de entrenamiento anterior. No existe mecanismo de crecimiento de pesos implementado/verificado en este flujo; si se implementara, debe probarse explícitamente.

## 4. Publicación segura a Hugging Face (opcional, desactivable)

- Repo: `AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine`. **Desactivada por defecto** (`publish.enabled=false`).
- Token HF **solo** desde entorno seguro (Colab Secrets inyectado a env por celda manual del usuario); nunca en archivos versionados.
- Publica solo checkpoints que superen verificaciones: integridad/manifest SHA-256, linaje nativo, corpus verificado, evidencia esencial completa, test no usado en entrenamiento.
- Snapshots versionados por run/paso/parámetros en rutas únicas; **nunca sobrescribe** versiones existentes; **nunca** subida por paso (intervalo configurable de runs exitosos).
- No publica incompletos/corruptos/sin linaje; registra metadatos/métricas/config junto a la versión.
- Sin evidencia real de subida, **no afirmar publicación**.

## 5. Evidencias obligatorias (OUT_DIR en Google Drive)

Por ejecución/proceso: `progressive_state.json`, `experiment_summary.json`, `events.jsonl`, preflight/commits, plan/manifest/hashes/linaje, tokenizer nativo, checkpoints + manifests, métricas train/val, evaluación test independiente, VRAM máxima medida, registro de publicación HF, estado final/errores. No marcar éxito si faltan evidencias esenciales.

## 6. Ejecución manual (resumen)

1. Colab **T4**. Montar Drive manualmente y fijar `OUT_DIR` persistente (`/content/drive/MyDrive/...`).
2. Clonar repo en `main`/commit de prep y crear `ENGINE_DIR` en commit auditado `7046540...` + `PREP_DIR` en commit de prep (SHA completo). Ejecutar preflight de coherencia y T4.
3. Proveer corpus/manifiesto **autorizado** real (no secreto en git) y verificar splits/hashes; generar plan progresivo.
4. Ejecutar manualmente `progressive_train.py run ...` (reanudable). Publicación solo si `publish.enabled=true` y token en env seguro.
5. Conservar `OUT_DIR` completo en Drive; revisar `experiment_summary.json` y evidencias antes de cualquier afirmación.
