# PLAN MAESTRO — AXYRON ATOMIC

**Proyecto:** AXYRON ATOMIC — Autonomous Evolution Engine  
**Rama oficial:** master  
**Modelo de primera generación:** AxyronAtomic-v1.0-APEX-AEE

## Objetivo

Construir una plataforma propietaria con modelo fundacional propio, AEE, web/SaaS, backend/API, persistencia, infraestructura, seguridad, operaciones y servicios comerciales.

La primera generación del modelo tiene como objetivo una arquitectura propia de 30B parámetros, inicialización aleatoria y contexto de 128K. Estos objetivos no deben reducirse sin autorización expresa.

## Decisiones vinculantes

- Repositorio único: AxyronAtomic/axyronatomic-platform, rama master.
- Modelo entrenado desde cero; no modelos base, Qwen, LoRA ni pesos de terceros.
- GPU.ai es el único proveedor GPU permitido para el primer entrenamiento.
- No existe un límite máximo de gasto preestablecido para el entrenamiento; informar costes estimados y reales.
- Hugging Face: AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE, privado y único destino.
- El corpus y sus splits no se publican en Hugging Face.
- La autorización de fuentes para ingestión/tokenizer no autoriza entrenamiento.
- Entrenamiento, evaluación y publicación requieren autorizaciones separadas.
- Mantener el código existente de suscripciones reservado, sin activar cobros recurrentes en la versión actual.

## Líneas de trabajo

1. Modelo fundacional: arquitectura, tokenizer, corpus, trainer, checkpoints, entrenamiento e inferencia.
2. Datos: procedencia, licencias, snapshots, hashes, deduplicación y aislamiento de splits.
3. AEE: diez motores especializados existentes y arquitectura de treinta workers bajo contratos y gobernanza.
4. SaaS: web, registro, autenticación, chat, historial, créditos y administración.
5. Backend/API: contratos, servicios, jobs, RBAC, inferencia y observabilidad.
6. Persistencia: PostgreSQL, migraciones, ledger, almacenamiento y recuperación.
7. Infraestructura: GPU.ai, worker, transferencia, persistencia y control de coste.
8. Seguridad: threat model, mínimo privilegio, aislamiento, secretos y auditoría.
9. Comercial: créditos, QvaPay y facturación.
10. Operaciones: CI/CD, staging, despliegue, monitorización, backup y rollback.
11. Integración: aceptación end-to-end y evolución gobernada.

## Secuencia inmediata del modelo

- Reconciliar el paquete HF con el último master.
- Mantener el tokenizer ByteBPE 32.768 existente; no reconstruirlo.
- Suministrar corpus train y manifiesto al worker desde almacenamiento privado aprobado, sin subirlos a HF.
- Ejecutar el tokenizer sobre el train exacto y registrar tokens medidos.
- Validar el perfil 30B/128K y el entrenamiento distribuido en hardware compatible.
- Completar preflight de GPU.ai y comunicar el coste estimado y establecer observabilidad de costes.
- No provisionar ni entrenar sin autorización expresa de ejecución.

## Método de progreso

Cada tarea debe tener criterio de aceptación y evidencia. Distinguir implementación, prueba local, validación externa y producción. No promediar porcentajes de fases heterogéneas. Si la matriz de tareas no está completa, informar “pendiente de consolidar” en vez de inventar un porcentaje.

## Finalización

El producto solo se declara terminado cuando los dominios aplicables están integrados, probados, aceptados y autorizados. La finalización de un subsistema no equivale a la finalización del producto completo.
