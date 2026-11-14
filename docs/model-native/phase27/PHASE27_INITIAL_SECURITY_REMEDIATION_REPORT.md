# Fase 27 — Corrección inicial de gates de ejecución de ingesta

**Base:** `424d82b3037bab8fa47758a51385e1764c3bbdda`  
**Rama de trabajo:** `master`  
**Alcance:** corrección estática del control de autorización; sin ejecutar ingesta real.

## Hallazgos confirmados

1. `run_corpus_pipeline()` ejecutaba la lectura, normalización y escritura de registros sin recibir ni validar un estado de autorización. El campo `execution_allowed=false` del plan/reporte era solamente informativo y no impedía la ejecución.
2. El builder legacy `corpus_cli.build_corpus()` validaba la autorización de incorporación solo si se proporcionaba `authorization_status`; omitir el argumento dejaba un camino sin ese gate.
3. El estado efectivo de CISA KEV y GSM8K conserva las transiciones de incorporación F10 en estado `APPLIED`, pero ambas transiciones indican explícitamente `execution_allowed=false`. La autorización de incorporación no concede permiso de ingesta.
4. El registro `data/domain/sources.registry.json` sigue sin entradas aprobadas. No se añadieron fuentes ni se inventaron metadatos de revisión para forzar su aprobación.

## Correcciones aplicadas

- Añadida `operation_gate_status()` en `source_authorization.py`, separando los permisos de ingesta, tokenizer, entrenamiento, evaluación y publicación. Cada operación exige un booleano explícito y una referencia de autorización independiente por fuente.
- `run_corpus_pipeline()` exige ahora un archivo de estado y una autorización específica de ingesta para todas las fuentes solicitadas. Sin ella devuelve `BLOCKED_BEFORE_INGESTION` antes de crear directorios o leer los archivos de entrada.
- `corpus_cli.build_corpus()` exige el mismo permiso independiente; la ausencia del archivo o de la concesión bloquea la construcción.
- El estado de autorización de CISA KEV y GSM8K registra explícitamente todos los permisos operativos como `false`, con referencias nulas. No se ha concedido autorización de ejecución.
- Las pruebas F26 utilizan un estado de autorización sintético temporal y se añadió una prueba que comprueba que la ingesta se bloquea sin autorización y sin crear el directorio de salida.
- Añadidas pruebas unitarias para comprobar que la autorización de incorporación no basta, que se exige una referencia de ejecución independiente y que una concesión sintética explícita se reconoce correctamente.

## Archivos modificados

- `training/native/atomic_native/source_authorization.py`
- `training/native/atomic_native/corpus_pipeline.py`
- `training/native/atomic_native/corpus_cli.py`
- `data/domain/reviews/owner_decisions/source_authorization_status.json`
- `tests/model-native/test_phase26_corpus_pipeline_readiness.py`
- `tests/model-native/test_source_authorization.py`

## Validación

No se ejecutaron pruebas en el VPS ni se afirmó que estén superadas. Se añadieron las pruebas descritas para que el propietario las ejecute en su entorno. Pendiente ejecutar pytest y compileall, además de revisar cualquier llamada adicional a los builders.

## Pendiente dentro de Fase 27

- Completar la validación del registro de fuentes por `source_id`, licencia, dominio, versión, hash de snapshot y referencia de autorización.
- Vincular la revocación vigente al gate de cada operación.
- Determinar, a partir de las evidencias existentes, si los metadatos requeridos para CISA KEV y GSM8K permiten registrarlas como aprobadas únicamente para incorporación. No se deben inventar campos como revisor o evidencia.
- Auditar otros caminos de ejecución de corpus/tokenizer que pudieran evitar estos gates.
- Confirmar desde el VPS que los tests pasan.

## Protecciones conservadas

- `execution_allowed=false`.
- Ingesta, tokenizer, entrenamiento, evaluación y publicación permanecen no autorizados.
- GSM8K test continúa reservado para evaluación final aislada.
- No se construyó corpus real, tokenizer ni modelo.
- No se generaron pesos/checkpoints, no se usó GPU ni se consumieron créditos.
- No se contactó con OnlineGPU ni se publicó contenido en Hugging Face.

**Estado:** corrección de los dos caminos de ingesta identificados aplicada en código; validación del propietario pendiente. No declarar Fase 27 completada.
