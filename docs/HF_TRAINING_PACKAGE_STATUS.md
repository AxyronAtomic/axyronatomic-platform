# Estado del paquete de entrenamiento en Hugging Face

**Repositorio:** AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE  
**Visibilidad requerida:** privado  
**Commit GitHub de origen registrado por el paquete:** 2d90834c4dbfad7f7b21d1fb71957d42325e033e  
**Commit actual de master al inspeccionar:** 0fdb153b468cc90af1b82d338b4a921410e5cfb0

## Resultado de inspección

- El tokenizer ByteBPE 32.768 y su manifiesto están presentes en la raíz del repositorio HF.
- Existen copias del tokenizer y del sidecar bajo training-package/data/domain/production_vocab/.
- El manifiesto declara tokenizer SHA-256 4c3b28cc3ed0b7b764a4726ef26ae131fcdee96060f9a24e08888ab83b2cb2f5 y manifiesto de corpus SHA-256 04ae1ece030c64e4297556ead292f9200b70738529556e90f9317efb8003cedb.
- La búsqueda recursiva no encontró train.jsonl, manifest.json ni archivos JSONL del corpus.
- El paquete de código no está sincronizado con el último master.
- La configuración dentro del paquete HF declara autorización de entrenamiento y uso de todo el saldo disponible de GPU.ai. Esa declaración está desactualizada y contradice el registro vigente de autorización; debe sustituirse por la configuración actual antes de ejecutar.

## Estado correcto para el siguiente paquete

1. Sincronizar los archivos de código y runbooks desde master 0fdb153b468cc90af1b82d338b4a921410e5cfb0.
2. Sustituir la configuración de ejecución por configs/training_axyron_30b_target_v1.json reconciliada: 30B, contexto 128K, sin límite máximo de gasto preestablecido y ejecución bloqueada hasta autorización expresa.
3. Mantener el tokenizer existente; no reconstruirlo ni sustituirlo.
4. No subir corpus ni splits a HF. El corpus train y manifiesto se suministrarán al worker desde almacenamiento privado aprobado, con montajes de solo lectura.
5. Medir tokens con el tokenizer exacto cuando el corpus train esté disponible en el entorno de ejecución.
6. Mantener el repositorio HF privado y no publicar pesos/checkpoints.

## Restricción de herramienta

La conexión disponible en esta sesión permite inspeccionar y leer el repositorio HF, pero no proporciona una operación de subida/commit de archivos. Por ello este documento registra la discrepancia y el plan exacto, pero no afirma que el paquete HF ya haya sido actualizado.

## Autorizaciones

El registro vigente permite ingestión y tokenizer train-only para seis fuentes aprobadas. No autoriza ejecución de entrenamiento, evaluación formal, adquisición GPU ni publicación. Esas acciones siguen sujetas a sus autorizaciones separadas.
