# Registro de evidencia vigente — AXYRON ATOMIC

**Rama:** master  
**Commit de referencia al consolidar este registro:** 0fdb153b468cc90af1b82d338b4a921410e5cfb0

## Repositorio y código

- Repositorio oficial: AxyronAtomic/axyronatomic-platform.
- Rama de trabajo: master.
- El código nativo incluye arquitectura Transformer propia, inicialización aleatoria, tokenizer ByteBPE, trainer, entrenamiento distribuido y gestión de checkpoints.
- La presencia de código no acredita entrenamiento real ni funcionamiento en GPU.

## Hugging Face privado

- Repositorio único: AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE.
- Visibilidad esperada: privado.
- Commit de origen registrado por el paquete: 2d90834c4dbfad7f7b21d1fb71957d42325e033e.
- Tokenizer presente: axyron_byte_bpe_32768.json.
- El manifiesto del tokenizer declara vocabulario 32.768, 32.512 merges, tokenizer SHA-256 4c3b28cc3ed0b7b764a4726ef26ae131fcdee96060f9a24e08888ab83b2cb2f5 y corpus manifest SHA-256 04ae1ece030c64e4297556ead292f9200b70738529556e90f9317efb8003cedb.
- La inspección recursiva no encontró train.jsonl, manifest.json ni archivos JSONL del corpus en el repositorio HF.
- El paquete HF está desfasado respecto de master y requiere sincronización antes de usarlo como paquete de ejecución.

## Datos y autorizaciones

- Fuentes autorizadas para ingestión y tokenizer: cisa-kev, openai-gsm8k, python-docs-examples, rust-book-official, go-official-docs-examples y mitre-attack-stix-data.
- GSM8K test permanece excluido de train y tokenizer.
- La autorización vigente de fuentes no autoriza entrenamiento, evaluación ni publicación.
- La referencia de autorización vigente es data/domain/reviews/owner_decisions/source_authorization_status.json.
- El corpus y los splits no se publican en Hugging Face; deben suministrarse desde almacenamiento privado aprobado.

## Límites de ejecución

- Proveedor GPU único: GPU.ai.
- No existe un límite máximo de gasto preestablecido para el entrenamiento.
- Informar costes estimados y reales y mantener observabilidad de recursos.
- No provisionar ni entrenar mientras no exista autorización expresa de ejecución.
- Evaluación y publicación requieren autorizaciones separadas.
- No hay entrenamiento real completado ni checkpoints de producción acreditados.

## Evidencia pendiente

1. Sincronización del paquete HF con master.
2. Suministro seguro del corpus train y manifiesto exacto al worker.
3. Verificación byte a byte de tokenizer y manifiesto en el entorno de ejecución.
4. Conteo real de tokens del split train con el tokenizer exacto.
5. Preflight real de GPU.ai y cálculo del coste máximo sin un techo fijo de gasto.
6. Autorización expresa de ejecución de entrenamiento.
