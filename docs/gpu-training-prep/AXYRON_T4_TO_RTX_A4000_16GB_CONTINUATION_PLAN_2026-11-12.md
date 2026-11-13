> **SUPERSEDED 2026-11-13:** This historical T4-to-RTX-A4000 continuation plan is no longer operational. The owner selected OnlineGPU as the sole first-training provider and explicitly removed Google Colab T4 from the route. Retain this document only as historical context. Follow [GPU_TRAINING_RUNBOOK.md](GPU_TRAINING_RUNBOOK.md) and [ONLINEGPU_CAPACITY_AND_DEPLOYMENT_PLAN.md](ONLINEGPU_CAPACITY_AND_DEPLOYMENT_PLAN.md). The canonical Hugging Face destination is now `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.

# AXYRON ATOMIC — plan de continuidad Google Colab T4 → RTX A4000 16 GB

**Fecha:** 2026-11-12  
**Estado:** DISEÑO DOCUMENTAL; pendiente de preflight en hardware real.  
**Entrenamiento real:** NO INICIADO.  
**Autorización de gasto:** NO CONCEDIDA.  
**Alcance:** preparar primero la validación y el primer experimento gratuito en NVIDIA T4 de Google Colab. La RTX A4000 queda expresamente aplazada hasta que el proyecto llegue a una fase de entrenamiento que demuestre necesitarla y el propietario autorice su coste.

## 1. Decisión de hardware

| Etapa | Dispositivo | VRAM nominal | Arquitectura | Precisión inicial recomendada |
|---|---|---:|---|---|
| 1 | NVIDIA T4 (Colab, si está disponible) | 16 GB | Turing, compute capability 7.5 | FP16; no asumir BF16 |
| FUTURO, NO CONTRATAR AHORA | NVIDIA RTX A4000 | 16 GB | Ampere, compute capability 8.6 | Solo evaluar si una necesidad real de entrenamiento lo exige y el coste se aprueba |

**Importante:** ambas tarjetas tienen 16 GB nominales. La RTX A4000 puede ofrecer mayor capacidad de cómputo y funciones más recientes, pero no debe describirse como una ampliación de VRAM. El presupuesto real disponible será menor que 16 GB por el runtime, kernels, fragmentación y otros procesos. No se fija batch, contexto ni tamaño de modelo definitivo sin medición.

## 2. Objetivo realista de la T4

La T4 gratuita de Colab es la única GPU prevista para esta etapa. Se utilizará para completar preflight, validar FP16/SDPA y, únicamente tras autorización separada, ejecutar el primer experimento sintético acotado. No se reservará ni pagará una RTX para preparación, pruebas de documentación o validaciones que la T4 pueda realizar.

No se presupone que una T4 permita entrenar un modelo grande completo, 7B desde cero, MoE 250B ni contexto 125K. La disponibilidad de T4 en Colab gratuito, la duración de sesión y los límites de uso dependen de Google y no están garantizados.

## 3. Requisitos de portabilidad del checkpoint

1. Guardar el checkpoint durable después de un paso de optimizador completado; nunca migrar un estado parcial.
2. Incluir modelo, optimizer, scheduler, step global, estado del streaming/dataset, RNG Python/NumPy/Torch/CUDA disponible y configuración efectiva.
3. Incluir manifiesto, hashes SHA-256, fingerprint del corpus/splits, tokenizer y lineage.
4. Registrar versión de Python, PyTorch, CUDA runtime, versión/commit del repositorio, arquitectura/configuración y precisión efectiva.
5. Copiar el checkpoint a almacenamiento persistente controlado por el operador; el disco temporal de Colab no es almacenamiento durable.
6. Tras copiarlo, verificar SHA-256 en origen y destino y ejecutar lectura/verificación del manifiesto antes de intentar reanudar.
7. Mantener intacta la copia de origen hasta confirmar que el destino puede leer y restaurar el checkpoint. No borrar generaciones antiguas como parte de la migración.

La reanudación entre T4 y RTX A4000 se considera **condicional**, no garantizada por compartir 16 GB. Deben coincidir arquitectura, nombres/formas de tensores, tokenizer, corpus y fingerprint, estado del optimizer/scheduler y contrato de checkpoint. Si cambia la precisión o versión de software, realizar primero una prueba de restauración controlada; no descartar ni sobrescribir el checkpoint original.

## 4. Diferencias de precisión

- FP16 es el punto común inicial para ambas GPU, siempre que el trainer y el scaler estén verificados en el dispositivo real.
- T4 no debe recibir una configuración BF16 asumida. La detección de soporte debe decidirlo.
- RTX A4000 puede soportar BF16 por hardware, pero su uso solo se habilita tras comprobar torch.cuda.is_bf16_supported() y pasar una prueba de forward/backward y checkpoint/resume.
- No cambiar FP16↔BF16 durante una reanudación sin una prueba explícita de compatibilidad del estado del optimizer y del scaler. Mantener el checkpoint original.

## 5. Gates obligatorios antes del primer run GPU

### Gate A — datos
- Corpus de entrenamiento identificado, autorizado y con procedencia/licencia documentada.
- Sin secretos, credenciales, datos personales no autorizados ni material de procedencia desconocida.
- Train/validation/test separados; auditoría de duplicados y contaminación entre splits.
- Hashes/fingerprint y manifiesto reproducibles.
- El fixture sintético del repositorio sirve para pruebas de pipeline, no para declarar especialización de producción.

### Gate B — runtime T4
- nvidia-smi identifica una T4 y reporta VRAM disponible.
- PyTorch detecta CUDA; versión de CUDA/runtime y compute capability quedan registradas.
- Confirmar precisión FP16, backend de atención efectivo y grad-checkpointing si se pretende usar.
- Ejecutar preflight de manifiesto y estimación con memoria medida, margen de seguridad y rechazo ante insuficiencia.
- Ejecutar un smoke test pequeño y acotado solo tras autorización separada.

### Gate C — checkpoint y migración
- Test de escritura, hash, lectura y restauración en T4.
- Copia persistente y verificación SHA-256 independiente.
- Test de restauración en RTX A4000 antes de continuar pasos de entrenamiento.
- Verificar equivalencia de configuración, tokenizer, splits y horizonte de scheduler.
- Si el destino no puede restaurar, detenerse; no convertir ni sobrescribir automáticamente.

### Gate D — RTX A4000 (APLAZADO)
- No buscar, reservar, iniciar ni pagar una RTX durante la preparación actual.
- Solo reabrir este gate cuando una corrida autorizada en T4 aporte mediciones que demuestren una limitación concreta de capacidad o rendimiento que justifique el gasto.
- Antes de cualquier contratación, presentar precio/hora, duración estimada, almacenamiento y coste máximo; exigir aprobación expresa del propietario.
- Si se aprueba en el futuro, validar primero el hardware exacto y la restauración del checkpoint. La T4 y la A4000 tienen 16 GB nominales; no asumir más VRAM.

## 6. Reglas de seguridad y operación

- El preflight existente es de solo validación/estimación y no inicia entrenamiento.
- No se conectará a APIs de proveedores ni se crearán instancias desde el código.
- No incluir tokens de Google, claves SSH, credenciales de OnlineGPU ni secretos en GitHub o notebooks.
- No escribir checkpoints únicamente en el disco efímero de Colab.
- No publicar pesos ni desplegar el modelo como resultado automático de un entrenamiento.
- DDP/FSDP resume permanece bloqueado hasta validación independiente específica; este plan es de un solo GPU y no lo habilita.
- No realizar entrenamiento, alquiler, despliegue, cambios de servicios o borrado de datos sin autorización explícita.

## 7. Estado de preparación

| Elemento | Estado |
|---|---|
| Ruta Colab T4 → RTX A4000 16 GB | DEFINIDA |
| Perfil de hardware y precisión | DOCUMENTADO; pendiente de medición |
| Preflight de corpus/configuración existente | IMPLEMENTADO; falta ejecutarlo sobre corpus autorizado y GPU real |
| Compatibilidad CUDA/FP16 en T4 | PENDIENTE |
| Compatibilidad CUDA/FP16 en RTX A4000 | APLAZADA; no contratar durante preparación |
| Portabilidad y restore T4 → A4000 | PENDIENTE DE PRUEBA |
| Corpus de producción autorizado | PENDIENTE |
| Entrenamiento real | 0% / NO INICIADO |
| DDP/FSDP resume | BLOQUEADO |

**Regla de avance:** la documentación de la ruta no incrementa por sí sola el porcentaje de preparación global. El 98% reportado previamente se conserva hasta que los gates operativos pendientes aporten evidencia reproducible. Este documento no afirma que se haya detectado ni probado ninguna de las dos GPU.
