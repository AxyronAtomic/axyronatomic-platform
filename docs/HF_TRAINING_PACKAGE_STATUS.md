# Estado actual del paquete de entrenamiento

**Última verificación:** 2026-11-18  
**Fuente de verdad:** rama `master`.  
**Modelo:** `AxyronAtomic-v1.0-APEX-AEE`  
**Destino Hugging Face:** `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE` — privado.

## Estado ejecutivo

**NO LISTO PARA ENTRENAMIENTO.** El tokenizer ByteBPE anterior de 32.768 tokens y su sidecar fueron eliminados de `master por decisión del propietario. No deben restaurarse ni reutilizarse. El corpus train también necesita reconciliación antes de construir un tokenizer nuevo.

## Configuración objetivo

- Modelo objetivo: 30B, inicialización aleatoria desde cero.
- Contexto objetivo: 128.000 tokens; no validado en hardware.
- Arquitectura: decoder-only densa, GQA, RoPE, RMSNorm y SwiGLU.
- Vocabulario objetivo: 32.768 tokens; el artefacto tokenizer está pendiente de reconstrucción.
- Proveedor previsto: GPU.ai.
- Sin límite máximo de gasto preestablecido; estimar e informar costes antes de provisionar.
- La configuración no autoriza por sí sola provisión, gasto ni entrenamiento.

## Bloqueo del corpus

El manifiesto `data/domain/approved/manifest/manifest.json` declara 19.276 registros train, 1.829 validation y 1.146 test. En el árbol actual de GitHub están el manifiesto, `validation.jsonl` y `test.jsonl`, pero no `train.jsonl`. La ausencia en GitHub no demuestra que el archivo no exista en el VPS; se debe comprobar su presencia e integridad local antes de reconstruirlo.

El registro de fuentes contiene seis fuentes marcadas como aprobadas. Se deben conservar sus restricciones de licencia, procedencia y aislamiento. El test de GSM8K es exclusivamente de evaluación y nunca puede utilizarse para entrenamiento ni para construir vocabulario.

## Próximos pasos técnicos

1. Verificar en el entorno de trabajo la existencia, tamaño, SHA-256 y número de registros del train contra el manifiesto vigente.
2. Si falta o no coincide, reconstruir el split de forma determinista desde los snapshots aprobados y con las barreras de contaminación.
3. Validar hashes, conteos, esquema, procedencia, duplicados y aislamiento entre splits.
4. Construir un tokenizer nuevo solo con el train reconciliado; generar manifiesto/sidecar nuevo con hashes verificables.
5. Ejecutar preflight del perfil 30B y validar memoria, sharding y contexto 128K antes de considerar GPU.ai.

## Protección y gates

- No subir corpus, splits ni snapshots a Hugging Face.
- Mantener privado el repositorio HF existente; no crear repositorios nuevos ni publicar pesos/checkpoints.
- Corpus para workers desde almacenamiento privado aprobado, montado en solo lectura.
- Entrenamiento, evaluación formal, despliegue y publicación requieren autorizaciones independientes.
- No borrar código, pruebas ni infraestructura de preparación por considerarlos “inútiles” sin una revisión individual de dependencias y alcance.

## Regla de mantenimiento

El estado operativo se determina desde `master`. Los commits y documentos antiguos son evidencia histórica, no estado actual. Antes de eliminar otros componentes, revisar referencias, dependencias, pruebas y uso real; conservar todo lo que siga siendo necesario.
