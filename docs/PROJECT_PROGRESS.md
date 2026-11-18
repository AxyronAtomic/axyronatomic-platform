# Estado global de AXYRON ATOMIC

**Corte:** 2026-11-18  
**Repositorio:** `AxyronAtomic/axyronatomic-platform`  
**Rama inspeccionada:** `master`  
**Commit inspeccionado:** `8b5114817aa5b4edb9353d1fa375714e091b4d91`

## Estado ejecutivo

No se publica un porcentaje global inventado. El repositorio no dispone todavía de una matriz única de tareas atómicas ponderadas con criterios de aceptación homogéneos para todos los dominios. Los porcentajes de informes antiguos no se promedian ni se reutilizan.

El código y la evidencia muestran una plataforma sustancialmente implementada, pero **no está acreditada como producto completo en producción**. CI del commit inspeccionado tiene ejecuciones fallidas; GPU.ai no está integrado y validado en una instancia real; no hay entrenamiento real completado; inferencia comercial con el modelo propio y aceptación end-to-end siguen pendientes.

## Estado por dominio

| Dominio | Estado basado en código y evidencia | Bloqueo o límite actual |
|---|---|---|
| Aplicación web | Frontend React/Vite y páginas principales presentes | Flujos completos, UX y despliegue real requieren validación integrada |
| Backend/API | API Hono, autenticación, chat, billing, webhooks, administración, jobs y rutas AEE | Chat no dispone todavía de un endpoint real del modelo propio |
| Persistencia | SQLite/PostgreSQL, migraciones, ledger de créditos y stores AEE | La validación local no equivale a operación PostgreSQL gestionada en producción |
| Identidad y permisos | Registro, verificación, sesiones, recuperación, middleware y controles de acceso | Aceptación integral de seguridad y staging pendiente |
| Seguridad | Rate limits, headers, límites de payload, autorización, secretos y auditoría en código | CI de seguridad actual no está verde; revisar findings antes de release |
| AEE | Runtime, contratos, registry, scheduler, dispatcher, persistencia, ciclos y gobernanza; catálogo de 30 workers y 10 equipos | El catálogo no demuestra que los 30 workers ejecuten autónomamente tareas completas end-to-end en producción |
| Modelo nativo | Transformer propio, RoPE, RMSNorm, SwiGLU, GQA, MoE disponible, trainer, checkpoints y pipeline distribuido | No existe evidencia de entrenamiento real completado del modelo de producción |
| Corpus | Manifiestos compactos y splits versionados presentes en el repositorio | Hay más de una generación de manifiestos; debe quedar un único snapshot canónico y reconciliarse con la procedencia autorizada |
| Tokenizer | Build vigente ByteBPE 32.768 confirmado por el propietario, con artefacto y manifiesto en el repositorio HF privado; train-only, roundtrip y hashes registrados | El sidecar antiguo aún rastreado en Git no representa el build vigente; falta sincronizar la evidencia actual en Git sin reconstruir el tokenizer |
| GPU Bridge | Transporte, gestión de jobs y adaptadores existentes | Código todavía contiene referencias/adaptadores OnlineGPU; no está adaptado y probado integralmente con GPU.ai |
| Inferencia comercial | Rutas de API y jobs de inferencia implementados | No hay servicio de inferencia respaldado por el modelo propio entrenado |
| SaaS y cobros | Checkout, webhooks, QvaPay, ledger y operaciones de créditos presentes | El modelo activo es por créditos; conservar suscripciones como código reservado, sin activar cobros recurrentes |
| Infraestructura cloud | Configuración Cloudflare, almacenamiento compatible S3 y componentes de despliegue presentes | Build/deployment de Cloudflare falló en CI; migración y operación portable no aceptadas |
| Operaciones | Workflows CI, runbooks, backups y recuperación documentados | CI actual tiene fallos; no se declara staging/producción ni restore operativo aceptado |
| Propiedad intelectual | Registro de fuentes, licencias, decisiones y gates | Deben mantenerse las restricciones de fuentes y la revisión de derechos antes de cualquier uso/publicación |

## Evidencia de datos y tokenizer

### Corpus registrado

El manifiesto actualmente rastreado en `data/domain/approved/manifest/manifest.json` declara:

- Registros de entrada/limpios: **22.251**
- Train: **19.276**
- Validation: **1.829**
- Test: **1.146**
- Vocabulario declarado: **32.768**
- Tokenizer configurado para usar únicamente el split train.

También existe una generación anterior en `data/domain/approved_expanded_2026-11-15/manifest/manifest.json` con 11.460 registros (9.143 train, 1.171 validation y 1.146 test). No debe confundirse con el manifiesto de 22.251 registros.

### Tokenizer vigente confirmado por el propietario

El build vigente del 18 de noviembre de 2026 fue construido sobre el snapshot canónico de corpus de 22.251 documentos, usando exclusivamente el split train:

- Formato: `axyron-tokenizer-build-v1`; algoritmo `byte_bpe_incremental`.
- Vocabulario: **32.768**; merges: **32.512**.
- Documentos: train **19.276**; validation **1.829**; test **1.146**.
- `train_only=true`, `validation_used=false`, `test_used=false`; roundtrip correcto.
- SHA-256 del artefacto tokenizer: `4c3b28cc3ed0b7b764a4726ef26ae131fcdee96060f9a24e08888ab83b2cb2f5`.
- `tokenizer_hash`: `9dffa5ecea621cb4dc50ad5d3e3f2a50e5272e149f0e5f558404696eda711437`.
- Manifiesto canónico del corpus: `04ae1ece030c64e4297556ead292f9200b70738529556e90f9317efb8003cedb`.
- SHA-256 del split train: `eb0450e479f03b4b8b7762cf0172cb88e5374a9ef33986fab1a1f3b51adab8cc`.
- Gates registrados para el build vigente: `training_document_gate PASS`, `authorization_gate PASS`, `source_registry_gate PASS`.

El propietario confirmó que el artefacto y su manifiesto se cargaron en el único repositorio Hugging Face privado autorizado:
- [Tokenizer](https://huggingface.co/AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE/commit/bde73254ec67211e59a35b2429d0062554bc88f1)
- [Manifiesto](https://huggingface.co/AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE/commit/1cfd86caf05fe5efac59197fdc261f199441aa22)

El corpus y sus splits no deben publicarse en Hugging Face. El repositorio HF debe permanecer privado. La presencia del tokenizer allí no autoriza entrenamiento, evaluación ni publicación de pesos.

### Evidencia histórica aún rastreada en Git

El sidecar que actualmente aparece en `data/domain/production_vocab/axyron_byte_bpe_32768.json.manifest.json` todavía describe un build anterior: 9.252 documentos (7.386 train, 949 validation, 917 test), tokenizer SHA `1bc2b94edf2a964d21115f737b9d99174064f1b384f57a2fa3ff52b7a2a13b40` y corpus-manifest SHA `59aea08d753ea7864f5365fb5c913317adedd1afef2e8e579c625f165a629d33`. No confundir ese registro histórico con el build vigente del 18 de noviembre ni usarlo como manifiesto canónico de entrenamiento. No reconstruir ni sobrescribir el tokenizer para hacer coincidir hashes antiguos.

### Fuentes y aislamiento

El registro vigente de autorización del propietario permite únicamente ingestión y construcción train-only del tokenizer para estas seis fuentes:

- `cisa-kev`
- `openai-gsm8k`
- `python-docs-examples`
- `rust-book-official`
- `go-official-docs-examples`
- `mitre-attack-stix-data`

La autorización de estas operaciones no autoriza entrenamiento. GSM8K test (1.319 registros del snapshot fuente) permanece exclusivamente para evaluación independiente: nunca train, tokenizer, selección de vocabulario ni tuning. Las demás fuentes candidatas/deferidas/excluidas siguen fuera del alcance.

El manifiesto y el sidecar históricos aún presentes en Git contienen notas de autorización antiguas que solo mencionan CISA KEV y GSM8K. La evidencia vigente de seis fuentes está en `data/domain/reviews/owner_decisions/source_authorization_status.json` y debe mantenerse sincronizada con los documentos de preparación sin alterar snapshots históricos.
 
## AEE y pruebas

El código incluye contratos, dispatch, scheduler, leases/fencing, idempotencia, persistencia, autorización y ciclos gobernados. El reporte de trabajo del 18 de noviembre registra pruebas locales de TypeScript/API/AEE y PostgreSQL aislado. Es evidencia local, no evidencia de producción distribuida multi-host.

El artefacto de suite nativa CPU del 16 de noviembre registra 741 passed, 3 skipped y 0 failed en ejecución por tramos. Es evidencia almacenada, no una ejecución realizada en este corte ni una prueba de GPU real.

## Estado CI del commit inspeccionado

Para `master` en el commit indicado, GitHub reportó:
- Workflow principal: fallaron los jobs `test` y `native-torch`.
- Workflow de seguridad: fallaron los jobs Gitleaks y npm audit.
- Build de Cloudflare: falló.

Los logs completos no quedaron disponibles en la evidencia revisada; no atribuir causas sin inspeccionar los logs actuales. No considerar el pipeline CI como verde.

## Modelo, entrenamiento y GPU

- Arquitectura y trainer propios existen en el repositorio.
- No hay evidencia de entrenamiento real de producción completado.
- GPU.ai es el único proveedor permitido y el límite total de gasto es USD 25.
- No provisionar GPU ni iniciar entrenamiento si no puede garantizarse razonablemente el límite de gasto.
- Entrenamiento, evaluación y publicación requieren autorizaciones separadas.
- El repositorio Hugging Face canónico debe permanecer privado.

## Siguiente orden técnico

1. Reconciliar el manifiesto canónico del corpus, el registro de fuentes y el manifiesto/artefacto real del tokenizer sin reconstruir ni sobrescribir artefactos existentes.
2. Retirar las rutas OnlineGPU restantes del GPU Bridge y completar la integración GPU.ai sin fallback de proveedor.
3. Corregir los fallos actuales de CI y volver a verificar el commit.
4. Resolver la configuración real de arquitectura 30B frente a la configuración MoE objetivo.
5. Validar el servicio de inferencia propio y la integración end-to-end.
6. Completar aceptación de seguridad, cloud, operaciones y SaaS antes de declarar producción.

## Método de actualización

Cada estado futuro debe apuntar a código, commit, test, workflow, log o salida verificable. Separar implementación, pruebas locales, validación externa y producción. No promediar documentos históricos ni convertir la cantidad de archivos en porcentaje de avance.
