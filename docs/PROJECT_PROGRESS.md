# Estado global de AXYRON ATOMIC

**Corte:** 2026-11-18  
**Repositorio:** AxyronAtomic/axyronatomic-platform  
**Rama:** master  
**Commit de referencia:** 0fdb153b468cc90af1b82d338b4a921410e5cfb0

## Resumen ejecutivo

La plataforma y el pipeline nativo están en desarrollo. No hay evidencia de entrenamiento real completado, GPU provisionada, inferencia de producción ni pesos publicados. El paquete de entrenamiento que está en Hugging Face no coincide con el último código de master y no contiene los archivos del corpus necesarios para ejecutar.

No se publica un porcentaje global: falta una matriz única de tareas ponderadas y criterios de aceptación para todos los dominios.

## Estado de preparación del primer modelo

- Modelo: AxyronAtomic-v1.0-APEX-AEE.
- Objetivo de primera generación: 30B parámetros, inicialización aleatoria.
- Contexto objetivo y de entrenamiento configurado: 128K.
- Tokenizer: ByteBPE incremental, vocabulario 32.768, merges 32.512.
- Tokenizer y manifiesto presentes en el repositorio HF privado.
- SHA-256 del tokenizer declarado por el manifiesto: 4c3b28cc3ed0b7b764a4726ef26ae131fcdee96060f9a24e08888ab83b2cb2f5.
- SHA-256 del manifiesto del corpus declarado por el manifiesto del tokenizer: 04ae1ece030c64e4297556ead292f9200b70738529556e90f9317efb8003cedb.
- SHA-256 del split train declarado por el manifiesto: eb0450e479f03b4b8b7762cf0172cb88e5374a9ef33986fab1a1f3b51adab8cc.
- Conteos declarados: 19.276 train, 1.829 validation y 1.146 test.
- No se ha medido el número de tokens del corpus con el tokenizer real porque el archivo train.jsonl no está presente en el repositorio HF ni aparece como archivo de corpus en el inventario actual de GitHub. No estimar a partir de bytes.

## Fuentes y autorizaciones

El registro vigente data/domain/reviews/owner_decisions/source_authorization_status.json permite ingestión y construcción train-only del tokenizer para exactamente seis fuentes:

- cisa-kev
- openai-gsm8k
- python-docs-examples
- rust-book-official
- go-official-docs-examples
- mitre-attack-stix-data

La autorización no cubre ejecución de entrenamiento, evaluación formal, adquisición GPU ni publicación. GSM8K test permanece fuera de entrenamiento y tokenizer. No ampliar el conjunto de fuentes sin una nueva decisión del propietario.

## Estado del paquete Hugging Face

- Repositorio privado canónico: AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE.
- GITHUB_SOURCE_COMMIT.txt declara 2d90834c4dbfad7f7b21d1fb71957d42325e033e.
- master está en 0fdb153b468cc90af1b82d338b4a921410e5cfb0; por tanto el paquete HF está desfasado.
- El tokenizer y su manifiesto existen.
- No se encontraron train.jsonl, manifest.json ni archivos JSONL del corpus en HF.
- El paquete HF conserva una configuración que declara ejecución autorizada y uso de todo el saldo disponible; esa declaración no coincide con el registro de autorizaciones vigente ni con el límite actual de USD 25. Debe reemplazarse por la configuración reconciliada antes de usar el paquete.

## Estado por dominio

| Dominio | Estado |
|---|---|
| Modelo y trainer nativos | Implementación en repositorio; validación física GPU pendiente |
| Corpus/tokenizer | Tokenizer disponible; archivo train y manifiesto deben suministrarse al worker y reconciliarse |
| GPU.ai | Único proveedor permitido; preflight real pendiente; no provisionado |
| AEE | Componentes y arquitectura presentes; aceptación integral de 30 workers pendiente |
| Web/SaaS y backend | Base de producto en desarrollo; aceptación de producción pendiente |
| Persistencia | Componentes y migraciones presentes; operación de producción no acreditada |
| Seguridad | Controles en código; CI/auditoría integral deben verificarse en el commit vigente |
| Operaciones | Runbooks presentes; staging/producción no declarados |

## Siguiente secuencia

1. Sincronizar el paquete de código/configuración de HF desde master, manteniendo privado el repo.
2. No subir el corpus a HF; suministrarlo al worker mediante almacenamiento privado aprobado.
3. Reconciliar hashes y verificar el tokenizer en el entorno de ejecución.
4. Medir tokens sobre el train real.
5. Validar el perfil 30B/128K, memoria, distribución, persistencia y coste en GPU.ai sin provisionar.
6. Mantener entrenamiento bloqueado hasta autorización expresa de ejecución.
7. Mantener evaluación y publicación bloqueadas hasta sus autorizaciones separadas.
