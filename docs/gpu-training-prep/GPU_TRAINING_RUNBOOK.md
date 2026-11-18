# Runbook de entrenamiento — GPU.ai

**Modelo:** AXYRON ATOMIC v1.0 APEX AEE  
**Proveedor exclusivo:** GPU.ai  
**Límite máximo total de gasto GPU:** USD 25  
**Rama de trabajo:** `master`

Este runbook describe el estado y los controles de la primera ejecución real. No autoriza por sí mismo a provisionar GPU, gastar, entrenar, evaluar ni publicar.

## 1. Estado actual confirmado

- El propietario confirma que el corpus y el tokenizer ya fueron construidos.
- El repositorio contiene manifiestos de corpus con splits train/validation/test y hashes.
- El manifiesto de build del tokenizer registra ByteBPE incremental, 32.512 merges, roundtrip correcto y hash SHA-256.
- La metadata rastreada no está completamente reconciliada: el tokenizer refiere un manifiesto anterior (9.252 registros) mientras el manifiesto actualmente rastreado en `data/domain/approved/manifest/manifest.json` declara 22.251 registros. El archivo tokenizer JSON tampoco aparece en el árbol Git inspeccionado, aunque sí aparece su manifiesto.
- No reconstruir, reemplazar ni sobrescribir corpus/tokenizer para corregir documentación. Primero localizar el artefacto ya creado y reconciliar sus hashes, rutas y manifiestos.

## 2. Snapshot de corpus visible en Git

Manifiesto: `data/domain/approved/manifest/manifest.json`

| Campo | Valor |
|---|---:|
| Registros de entrada/limpios | 22.251 |
| Train | 19.276 |
| Validation | 1.829 |
| Test | 1.146 |
| Vocabulario declarado | 32.768 |
| Seed | 42 |
| Formato | `atomic-compact-corpus-manifest-v2` |

También existe una generación anterior `approved_expanded_2026-11-15` con 11.460 registros. No mezclar generaciones ni asumir que ambas son el mismo snapshot.

## 3. Registro de tokenizer visible en Git

Manifiesto: `data/domain/production_vocab/axyron_byte_bpe_32768.json.manifest.json`

| Campo | Valor registrado |
|---|---:|
| Algoritmo | `byte_bpe_incremental` |
| Vocabulario objetivo | 32.768 |
| Merges | 32.512 |
| Documentos train usados | 7.386 |
| Documentos validation | 949 |
| Documentos test aislados | 917 |
| Roundtrip | PASS |
| SHA-256 del tokenizer | `1bc2b94edf2a964d21115f737b9d99174064f1b384f57a2fa3ff52b7a2a13b40` |

El manifiesto registra que el build usó solo `cisa-kev` y `openai-gsm8k`, con test fuera del entrenamiento del tokenizer. Sin embargo, su hash de corpus (`59aea08d...`) no coincide con el hash del manifiesto de corpus actualmente rastreado (`04ae1ece...`). Este desacople debe resolverse antes de ejecutar el entrenamiento.

## 4. Fuentes y límites de uso

- Fuentes autorizadas para esta preparación: CISA KEV y OpenAI GSM8K, dentro del alcance de sus decisiones y snapshots aprobados.
- CISA KEV: conservar procedencia, licencia, referencias, identificadores y hashes.
- GSM8K: solo el train pool puede alimentar train/validation y tokenizer según el split autorizado.
- GSM8K test (1.319 registros del snapshot original): evaluación aislada; nunca entrenamiento, tokenizer, vocab selection ni tuning.
- `python-docs-examples`: DEFERRED. El registro de fuentes contiene metadata contradictoria; no incorporarlo hasta corregir y verificar la autorización.
- No agregar MITRE, CodeQL, OWASP, PySecPatch, Code Security u otras fuentes por inferencia.

## 5. Gates antes de entrenar

- [ ] Localizar el archivo tokenizer ya construido y comprobar su SHA-256 frente al manifiesto.
- [ ] Identificar cuál manifiesto de corpus corresponde realmente al tokenizer; no reconstruir artefactos como atajo.
- [ ] Corregir la contradicción de estado de `python-docs-examples` en el registro, conservando su decisión DEFER.
- [ ] Confirmar que los registros efectivos del corpus contienen únicamente fuentes autorizadas.
- [ ] Verificar aislamiento de GSM8K test y ausencia de leakage.
- [ ] Confirmar configuración de arquitectura y su correspondencia con el objetivo aprobado.
- [ ] Verificar cuenta, instancia GPU, GPU/VRAM, CUDA, conexión y almacenamiento persistente directamente en GPU.ai.
- [ ] Verificar tarifa, granularidad, mínimos, almacenamiento, egress y cargos adicionales.
- [ ] Disponer de un control operativo razonable para no exceder USD 25.
- [ ] Tener autorización expresa e independiente para ejecutar el entrenamiento.

No comenzar si cualquiera de los puntos bloqueantes falla. La autorización del límite presupuestario no sustituye la autorización de ejecución.

## 6. Preflight GPU.ai

Verificar directamente en GPU.ai, sin inferir capacidades:

1. Identidad de la cuenta y permisos.
2. Instancia y GPU exactas, VRAM y driver.
3. Python, PyTorch, CUDA y NCCL compatibles.
4. SSH/transferencia y ancho de banda.
5. Persistencia de datos y checkpoints, incluyendo precio y retención.
6. Facturación por tiempo, mínimos, almacenamiento, transferencia y cargos al detener.
7. Mecanismo de parada y control de coste.

Si no se puede controlar razonablemente el gasto total dentro de USD 25, no provisionar ni ejecutar.

## 7. Entrenamiento, recuperación y cierre

Solo con autorización independiente:
- Inicialización aleatoria; no cargar pesos preentrenados, Qwen, LoRA ni pesos externos.
- Registrar commit, configuración, hashes de corpus/tokenizer, hardware, coste, duración y métricas.
- Guardar checkpoints en almacenamiento persistente verificado.
- Validar integridad y recuperación sin sobrescribir evidencia anterior.
- Registrar coste total y confirmar apagado de recursos.
- No exceder USD 25.

## 8. Evaluación y publicación

Evaluación y publicación requieren autorizaciones independientes. El único destino permitido para artefactos publicados es el repositorio privado `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`. No publicar pesos ni checkpoints sin autorización expresa.
