# GPU Training Runbook — GPU.ai

**Modelo:** AXYRONATOMIC-v1.0-APEX-AEE  
**Proveedor exclusivo:** GPU.ai  
**Techo autorizado de gasto GPU:** 25 USD en total  
**Rama:** master

Este documento prepara el primer entrenamiento real. No crea instancias, deposita fondos, ejecuta entrenamiento ni publica artefactos por sí mismo.

## 0. Condiciones obligatorias

- [ ] Repositorio oficial actualizado desde master.
- [ ] Corpus preparado exclusivamente con fuentes aprobadas y derechos comerciales revisados.
- [ ] Manifiesto, snapshots, procedencia y hashes verificados.
- [ ] Splits train/validation/test separados y sin contaminación.
- [ ] Tokenizer propio construido y verificado únicamente con train.
- [ ] Arquitectura y configuración de producción aprobadas.
- [ ] Preflight de hardware, memoria, almacenamiento y duración completado.
- [ ] Coste total estimado, incluidos almacenamiento y cargos adicionales, dentro del máximo de 25 USD.
- [ ] Autorización expresa e independiente para iniciar entrenamiento.
- [ ] Plan de checkpoints, recuperación y cierre verificado.

La autorización del presupuesto máximo de 25 USD no equivale por sí sola a la autorización para iniciar una ejecución. No iniciar el entrenamiento hasta contar con la autorización correspondiente. No hay una fecha fija de entrenamiento: se inicia únicamente cuando estén cumplidos los requisitos y exista autorización expresa.

## 1. Preparación local

El VPS es un entorno temporal de preparación. Mantener portabilidad y no hacer depender el pipeline de sus rutas o almacenamiento local.

Las fuentes CISA y GSM8K están autorizadas para la preparación indicada en el Documento Maestro. Antes de incorporarlas al corpus de entrenamiento, comprobar snapshot exacto, licencia, derechos comerciales, procedencia, integridad y autorización aplicable. No ampliar el conjunto de fuentes por inferencia.

Preparar:
- inventario de documentos y metadatos de origen;
- limpieza, normalización y deduplicación;
- particiones train/validation/test con control de leakage;
- manifiesto determinista y hashes SHA-256;
- tokenizer ByteBPE propio y su configuración;
- configuración de arquitectura y entrenamiento;
- scripts de validación y recuperación.

Los resultados históricos registrados (9.365 documentos extraídos, procesamiento inicial de 3.000, ByteBPE de 8.192 tokens y merges construidos en unos 6,4 segundos) no prueban que el corpus esté completo ni que el tokenizer sea definitivo. Volver a validar con artefactos actuales antes de declarar completada una tarea.

## 2. GPU.ai: verificación previa

La selección de GPU.ai no prueba que una GPU concreta, cuenta, tarifa, SSH/API, almacenamiento persistente o modalidad de ejecución estén disponibles.

Antes de diseñar la ejecución, verificar directamente:
- acceso y condiciones de la cuenta;
- catálogo, GPU exacta y VRAM;
- método de conexión y transferencia;
- almacenamiento persistente y sus cargos;
- tarifa, facturación, mínimos y cargos adicionales;
- límites de tiempo, interrupción y recuperación.

No inventar endpoints, tarifas ni capacidades. No reutilizar especificaciones de otros proveedores. No usar rutas heredadas ni proveedores alternativos.

## 3. Viabilidad y presupuesto

Calcular la memoria de parámetros, gradientes, estados del optimizador, activaciones, contexto, batch, overhead, almacenamiento y duración con la configuración real. Estimar el coste total usando tarifa verificada.

- Límite total: 25 USD.
- Si el primer modelo de producción no es viable dentro del hardware y presupuesto verificados, registrar el bloqueo y presentar las alternativas para decisión del propietario.
- No reemplazar el primer modelo de producción por un modelo de demostración, smoke test o prototipo reducido.
- No aumentar presupuesto ni cambiar proveedor sin autorización expresa.

## 4. Preflight

El preflight debe comprobar:
- identidad de proveedor GPU.ai;
- hardware y VRAM detectados;
- versiones de Python, PyTorch y CUDA;
- configuración exacta y arquitectura;
- hashes del corpus, manifiesto y tokenizer;
- autorización de uso de cada fuente;
- separación de datos;
- ruta persistente de checkpoints;
- límite de gasto y tiempo;
- disponibilidad de recuperación.

Un PASS técnico no es autorización de entrenamiento. Si falta un requisito, bloquear la ejecución.

## 5. Entrenamiento real

Solo después de la autorización independiente:
1. Inicializar los pesos aleatoriamente.
2. Ejecutar la configuración de producción aprobada, sin reutilizar pesos externos.
3. Registrar pérdida train/validation, gradientes, LR, tokens/s, VRAM pico, duración y coste real.
4. Guardar checkpoints verificables en almacenamiento persistente.
5. Comprobar integridad, cambios de pesos y posibilidad de reanudación.
6. Mantener evidencia reproducible del entorno, código, corpus, configuración y autorización.

No presentar un entrenamiento de prueba como el primer modelo de producción.

## 6. Checkpoints y recuperación

- Usar almacenamiento persistente verificado.
- Verificar SHA-256 antes y después de transferir artefactos.
- Mantener checkpoints versionados; no sobrescribir evidencia previa.
- Ensayar recuperación con una autorización de prueba separada si el ensayo genera coste.
- No confiar en almacenamiento efímero como única copia.

## 7. Cierre y control de costes

- Registrar tarifa aplicada, tiempo facturado, almacenamiento y coste total.
- Confirmar que el coste no supera 25 USD.
- Detener los recursos al terminar.
- Verificar transferencia e integridad de artefactos.
- No borrar volúmenes, corpus o checkpoints sin autorización.
- No publicar pesos en Hugging Face: la publicación tiene autorización independiente.

## 8. Evaluación y publicación

La evaluación de producción y la publicación son etapas separadas. Cada una requiere autorización expresa propia. El destino exclusivo de publicación es el repositorio privado AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE.
