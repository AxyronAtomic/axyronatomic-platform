# Runbook de entrenamiento — GPU.ai

**Modelo:** AXYRON ATOMIC v1.0 APEX AEE  
**Proveedor exclusivo:** GPU.ai  
**Límite máximo total de gasto GPU:** USD 25  
**Rama de trabajo:** `master`

Este runbook describe el estado y los controles de la primera ejecución real. No autoriza por sí mismo a provisionar GPU, gastar, entrenar, evaluar ni publicar.

## 1. Estado actual confirmado

El propietario confirmó el 18 de noviembre de 2026 que el corpus y el tokenizer vigentes ya fueron construidos. El build actual utiliza el manifiesto canónico de 22.251 documentos y únicamente el split train:

- Corpus: 22.251 documentos; train 19.276; validation 1.829; test 1.146.
- Tokenizer ByteBPE incremental: vocabulario 32.768, merges 32.512.
- SHA-256 del artefacto tokenizer: `4c3b28cc3ed0b7b764a4726ef26ae131fcdee96060f9a24e08888ab83b2cb2f5`.
- `tokenizer_hash`: `9dffa5ecea621cb4dc50ad5d3e3f2a50e5272e149f0e5f558404696eda711437`.
- SHA-256 del manifiesto canónico de corpus: `04ae1ece030c64e4297556ead292f9200b70738529556e90f9317efb8003cedb`.
- SHA-256 del split train: `eb0450e479f03b4b8b7762cf0172cb88e5374a9ef33986fab1a1f3b51adab8cc`.
- `train_only=true`; validation/test no se usaron para entrenar el tokenizer; roundtrip correcto.
- Gates del build vigente: `training_document_gate PASS`, `authorization_gate PASS`, `source_registry_gate PASS`.

El tokenizer y su manifiesto se encuentran en el único repositorio Hugging Face privado autorizado. El corpus y los splits deben permanecer fuera de Hugging Face y conservarse en el repositorio de trabajo. No reconstruir ni sobrescribir estos artefactos.

## 2. Snapshot canónico de corpus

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
| SHA-256 del manifiesto | `04ae1ece030c64e4297556ead292f9200b70738529556e90f9317efb8003cedb` |
| SHA-256 del split train | `eb0450e479f03b4b8b7762cf0172cb88e5374a9ef33986fab1a1f3b51adab8cc` |

## 3. Tokenizer vigente y registro histórico de Git

El build vigente tiene los hashes y conteos descritos en la sección 1. El artefacto y el manifiesto actuales se cargaron en el repositorio privado canónico:
- [Commit del tokenizer](https://huggingface.co/AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE/commit/bde73254ec67211e59a35b2429d0062554bc88f1)
- [Commit del manifiesto](https://huggingface.co/AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE/commit/1cfd86caf05fe5efac59197fdc261f199441aa22)

El sidecar que aún está rastreado en Git describe un build anterior de 9.252 documentos (7.386 train, 949 validation y 917 test), con tokenizer SHA `1bc2b94edf2a964d21115f737b9d99174064f1b384f57a2fa3ff52b7a2a13b40` y manifiesto SHA `59aea08d753ea7864f5365fb5c913317adedd1afef2e8e579c625f165a629d33`. Es evidencia histórica, no el build vigente. No utilizarlo como manifiesto de entrenamiento ni reconstruir el tokenizer para igualar hashes antiguos.

## 4. Fuentes y límites de uso

La autorización vigente del propietario permite exclusivamente ingestión y construcción train-only del tokenizer para estas seis fuentes aprobadas:

- `cisa-kev`
- `openai-gsm8k`
- `python-docs-examples`
- `rust-book-official`
- `go-official-docs-examples`
- `mitre-attack-stix-data`

La autorización está limitada a ingestión y tokenizer; no autoriza entrenamiento, evaluación formal, adquisición de GPU ni publicación. Mantener procedencia, licencias, avisos y hashes de cada fuente. GSM8K test (1.319 registros del snapshot fuente) permanece exclusivamente para evaluación independiente: nunca train, tokenizer, selección de vocabulario ni tuning. Todas las fuentes candidatas/deferidas/excluidas restantes continúan fuera del alcance.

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
