# ROADMAP — AXYRON ATOMIC

**Estado de referencia:** 2026-11-18  
**Rama oficial:** master  
**Objetivo inmediato:** preparar de forma reproducible el primer entrenamiento real de AxyronAtomic-v1.0-APEX-AEE sin alterar arquitectura ni contexto.

## Estado ejecutivo

- Primera generación objetivo: 30B parámetros, inicialización aleatoria y contexto de 128K.
- Tokenizer ByteBPE de 32.768 tokens presente en el repositorio HF privado.
- El paquete HF no está sincronizado con el último commit de master.
- No se encontró el corpus train ni el manifiesto del corpus dentro del repositorio HF. El corpus debe permanecer fuera de HF y montarse desde almacenamiento privado aprobado.
- La autorización de datos cubre ingestión y tokenizer para seis fuentes; no autoriza entrenamiento, evaluación ni publicación.
- GPU.ai es el único proveedor permitido, sin un límite máximo de gasto preestablecido.
- No hay entrenamiento real, GPU provisionada ni pesos publicados.

## Prioridades inmediatas

1. Mantener un único estado operativo vigente y retirar documentos de exploración de fuentes y diseños de escala que ya no forman parte del primer entrenamiento.
2. Reconciliar el paquete HF con el código actual de master, conservando el repositorio HF privado.
3. Asegurar que el worker reciba el manifiesto, corpus train y registros de autorización desde almacenamiento privado aprobado, con montajes de solo lectura.
4. Ejecutar el tokenizer real sobre el split train exacto y registrar el conteo medido de tokens. No estimar tokens a partir del tamaño en bytes.
5. Verificar la configuración 30B/128K, el entrenamiento distribuido, checkpoints persistentes y límites de coste.
6. Completar preflight técnico de GPU.ai sin provisionar ni gastar.
7. Esperar autorización expresa de ejecución antes de crear recursos o iniciar entrenamiento.

## Alcance integral del producto

| Dominio | Resultado requerido |
|---|---|
| Modelo fundacional | Arquitectura propia, tokenizer, corpus aprobado, trainer, checkpoints, entrenamiento y evaluación autorizados |
| Datos | Procedencia, licencias, snapshots, hashes, deduplicación, separación de splits y aislamiento de test |
| AEE | Diez motores existentes y evolución de la arquitectura de treinta workers, con contratos y gobernanza |
| Web/SaaS | Web, cuentas, autenticación, chat, historial, créditos y administración |
| Backend/API | Contratos, servicios, jobs, RBAC, inferencia y observabilidad |
| Persistencia | PostgreSQL, migraciones, ledger, almacenamiento, backup y recuperación |
| Infraestructura | GPU.ai, worker, transferencia, persistencia, control de coste y recuperación |
| Seguridad | Threat model, mínimo privilegio, aislamiento, secretos, auditoría y respuesta a incidentes |
| Comercial | Créditos, QvaPay y facturación; conservar el código de suscripciones sin activar renovaciones |
| Operaciones | CI/CD, staging, despliegue, monitorización, backups y rollback |
| Integración | Pruebas end-to-end y aceptación de todos los dominios |

## Reglas que no cambian

- No reducir 30B ni el contexto de 128K sin autorización expresa.
- No incorporar modelos preentrenados, adaptadores ni pesos de terceros.
- No usar otro proveedor GPU distinto de GPU.ai.
- No imponer un límite máximo de gasto al entrenamiento; informar los costes estimados y reales con transparencia.
- No subir el corpus ni los splits a Hugging Face.
- Mantener privado el repositorio HF canónico.
- No entrenar, evaluar formalmente ni publicar sin la autorización correspondiente.
- No afirmar que una fase está completa por tener código, documentos o mocks.

## Progreso

El porcentaje global del producto queda pendiente de consolidar con una matriz única de tareas, criterios de aceptación y evidencias. No se reutilizan porcentajes de documentos antiguos ni se inventa un porcentaje.
