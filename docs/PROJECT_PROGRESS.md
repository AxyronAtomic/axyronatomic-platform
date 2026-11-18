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
| Tokenizer | El propietario confirma que el tokenizer ByteBPE ya fue construido; existe manifiesto de build con 32.512 merges, roundtrip y hash | El artefacto tokenizer no aparece en el árbol Git inspeccionado y el manifiesto de build apunta a un hash de corpus distinto del manifiesto actualmente rastreado |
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

### Tokenizer registrado

`data/domain/production_vocab/axyron_byte_bpe_32768.json.manifest.json` registra:

- Algoritmo: `byte_bpe_incremental`
- Merges: **32.512**
- Vocabulario objetivo: **32.768**
- Train usado: **7.386 documentos**
- Validation: **949 documentos**
- Test: **917 documentos**, excluidos del entrenamiento del tokenizer
- Roundtrip: `true`
- SHA-256 del tokenizer: `1bc2b94edf2a964d21115f737b9d99174064f1b384f57a2fa3ff52b7a2a13b40`
- Gate de autorización del build: PASS para `cisa-kev` y `openai-gsm8k`.

**Discrepancia que debe resolverse:** el manifiesto del tokenizer apunta a un manifiesto de corpus con SHA `59aea08d753ea7864f5365fb5c913317adedd1afef2e8e579c625f165a629d33` y 9.252 registros; el manifiesto `approved/manifest.json` actualmente rastreado declara SHA `04ae1ece030c64e4297556ead292f9200b70738529556e90f9317efb8003cedb` y 22.251 registros. Además, el árbol Git inspeccionado contiene el manifiesto del tokenizer, pero no el archivo `axyron_byte_bpe_32768.json`. El propietario confirma que el corpus y tokenizer ya están creados; esta nota describe únicamente lo que se puede verificar en el commit. No se debe reconstruirlos ni sobrescribirlos por esta discrepancia: primero reconciliar referencias y ubicación del artefacto.

### Fuentes y aislamiento

- La autorización aplicable para este primer corpus está limitada a CISA KEV y OpenAI GSM8K.
- `python-docs-examples` permanece DEFERRED; el registro de fuentes actualmente rastreado contiene una entrada contradictoria que aparece como APPROVED. Debe corregirse la metadata antes de cualquier ejecución.
- GSM8K test (1.319 registros en el snapshot fuente) es exclusivamente evaluación aislada; nunca entrenamiento, tokenizer, selección de vocabulario ni tuning.
- No ampliar fuentes por inferencia ni mezclar snapshots de distintas generaciones.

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
