# CHANGELOG — estado vigente

Este archivo resume el estado operativo vigente; no es una cronología de ramas, proveedores o prototipos antiguos.

## 2026-11-18 — limpieza y reconciliación documental

- Se retiraron del índice operativo documentos de exploración de fuentes, revisiones de candidatos y planes de escala que ya no forman parte del primer entrenamiento.
- Se consolidó la primera generación en el objetivo 30B, inicialización aleatoria y contexto de 128K.
- Se confirmó GPU.ai como único proveedor; no existe un límite máximo de gasto preestablecido para el entrenamiento.
- Se documentó que el tokenizer ByteBPE 32.768 está en el repositorio HF privado.
- Se identificó que el paquete HF parte del commit GitHub 2d90834c4dbfad7f7b21d1fb71957d42325e033e y no está sincronizado con master.
- Se identificó que el repositorio HF no contiene train.jsonl ni manifest.json del corpus. El corpus debe permanecer fuera de HF y llegar al worker mediante almacenamiento privado aprobado.
- Se reforzó el bloqueo: la autorización de ingestión/tokenizer no autoriza entrenamiento, evaluación ni publicación.
- No se provisionó GPU, no se incurrió en gasto y no se inició entrenamiento.

## Estado de validación

Las pruebas y ejecuciones deben consultarse en CI y en los registros actuales de cada subsistema. No se heredan resultados de ramas, proveedores ni ejecuciones anteriores como evidencia de master.
