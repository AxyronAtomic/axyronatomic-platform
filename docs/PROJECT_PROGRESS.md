# PROJECT PROGRESS — AXYRON ATOMIC platform repository

**Actualizado:** 2026-11-20  
**Repositorio:** `AxyronAtomic/axyronatomic-platform`  
**Ramas revisadas:** `main` y `master`  
**Alcance de este informe:** contenido y avance de la plataforma. El código, documentación, corpus, tokenizer y pipeline propios del modelo nativo se mantienen en el repositorio privado separado `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`.

## Estado ejecutivo

La limpieza de separación del modelo quedó aplicada y verificada en GitHub en ambas ramas:

- `main`: commit `704a19e4198a3abae3badaa1b6f0a92c62ecce34`, 454 archivos.
- `master`: commit `30255245f5ac2d32108d4ffcf4c6f7c7c0081a67`, 429 archivos.
- Se retiraron de la plataforma las rutas específicas de modelo nativo, entrenamiento, corpus, tokenizer, preparación GPU.ai, evidencias y pruebas del modelo.
- Se conservaron los paquetes compartidos requeridos por la aplicación: `packages/aee`, `packages/aee-contracts`, `packages/atomic-layers`, `packages/db`, `packages/gpu-bridge` y `packages/gpu-orchestrator`.

**No se declara un porcentaje global único del proyecto completo.** Los porcentajes siguientes son estimaciones de implementación por dominio basadas en el código y los últimos registros disponibles. No equivalen a pruebas recién ejecutadas, validación externa ni producción. El inventario ponderado de tareas y evidencias aún debe consolidarse.

## Avance por fase / dominio

| Fase | Dominio que permanece en este repositorio | Avance estimado | Estado y límite |
|---:|---|---:|---|
| 1 | Identidad, arquitectura y estructura del monorepo | **85%** | Estructura y contratos principales presentes; arquitectura y aceptación integral aún requieren consolidación |
| 2 | Modelo fundacional nativo | **0% en este repositorio** | Separado al repositorio privado del modelo; este 0% no representa el avance del modelo |
| 3 | Corpus, tokenizer y pipeline de datos del modelo | **0% en este repositorio** | Separados al repositorio privado del modelo; no deben reintroducirse aquí |
| 4 | AEE y motores especializados compartidos | **36%** | Última estimación conservadora registrada para el núcleo de orquestación; atomicidad end-to-end, journal fuerte y distribución siguen pendientes |
| 5 | Capa de treinta trabajadores | **35%** | Objetivo arquitectónico y componentes base; runtime completo, scheduler durable y aceptación de treinta workers no demostrados |
| 6 | Web y SaaS | **65%** | Flujos y pantallas implementados parcialmente; hardening y validación externa pendientes |
| 7 | Backend y API | **70%** | Rutas, servicios y contratos existentes; suite completa y comportamiento integrado no revalidados tras la limpieza |
| 8 | Persistencia y datos de plataforma | **60%** | Adaptadores SQLite/PostgreSQL y migraciones presentes; concurrencia, recuperación y operación productiva pendientes |
| 9 | GPU Bridge y orquestación de infraestructura | **65%** | Paquetes y contratos compartidos conservados; no implica GPU.ai provisionado ni validación real de proveedor |
| 10 | Inferencia privada/comercial | **44%** | Estimación del tracker técnico de inferencia; sin endpoint/modelo privado real validado |
| 11 | Seguridad y gobernanza | **60%** | Controles, auditoría y workflows presentes parcialmente; pruebas adversariales, restore y operación siguen abiertos |
| 12 | Créditos, pagos y sistema comercial | **65%** | Implementación parcial registrada; contrato QvaPay, conciliación y pruebas reales pendientes |
| 13 | Propiedad intelectual y cumplimiento | **25%** | Estructura documental parcial; revisión legal y evidencias de derechos completas pendientes |
| 14 | Operaciones, migración y despliegue | **35%** | Runbooks y preparación presentes; staging, restore, observabilidad, rollback y despliegue no certificados |
| 15 | Integración extremo a extremo y aceptación global | **25%** | Contratos y componentes existen; aceptación integral de plataforma no demostrada |

### Cómo interpretar estos porcentajes

- Son estimaciones de implementación basadas en presencia de código, estructura y trackers técnicos disponibles; no son porcentajes de pruebas aprobadas ni certificaciones.
- Las cifras de fases 4, 10 y 12 proceden de los últimos trackers técnicos específicos disponibles; no se han presentado como pruebas nuevas.
- Las fases 6–9 y 11–15 son estimaciones conservadoras por inspección del inventario y de la evidencia documental disponible.
- No se promedian fases de distinto alcance para fabricar un total global.
- La limpieza del repositorio no aumenta artificialmente el avance funcional de la aplicación.

## Inventario actual del repositorio de plataforma

**Aplicación y producto**
- `apps/api/`: backend HTTP, autenticación, administración, trabajos, pagos, inferencia y endpoints de plataforma.
- `apps/web/`: interfaz web/SaaS.
- `packages/shared/` y `packages/payments/`: contratos compartidos y lógica comercial.

**AEE y ejecución compartida**
- `packages/aee/`
- `packages/aee-contracts/`
- `packages/atomic-layers/`
- `packages/gpu-orchestrator/`
- `packages/gpu-bridge/`

**Persistencia**
- `packages/db/`, migraciones, adaptadores y pruebas de persistencia.

**Infraestructura, seguridad y operación**
- Configuración del monorepo, CI, seguridad, despliegue, inventarios, runbooks, evidencias operativas y documentación general de plataforma.
- Documentación compartida de GPU Bridge; no documentación específica del entrenamiento nativo.

## Fuera del alcance de este repositorio

El repositorio privado `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE` es el destino canónico del modelo nativo. Allí corresponde mantener arquitectura fundacional, código de entrenamiento, tokenizer, corpus, datos, documentación específica, pruebas y artefactos del modelo. Debe permanecer privado.

La plataforma conserva únicamente las interfaces, contratos y componentes compartidos que necesita para integrarse con el modelo. No duplicar ni volver a copiar el runtime del modelo a este repositorio.

## Validación y bloqueantes

- La limpieza de rutas específicas se verificó en los árboles GitHub de `main` y `master`.
- Se conservaron los seis paquetes compartidos indicados arriba.
- GitHub Actions se disparó automáticamente tras los commits documentales del 2026-11-20, pero los jobs más recientes terminaron en `failure` antes de ejecutar pasos: `main` run [44781124721](https://github.com/AxyronAtomic/axyronatomic-platform/actions/runs/44781124721); `master` run [44781233394](https://github.com/AxyronAtomic/axyronatomic-platform/actions/runs/44781233394); seguridad `master` run [44781233410](https://github.com/AxyronAtomic/axyronatomic-platform/actions/runs/44781233410). Los jobs reportan `runner_id=0` y `steps=[]`; por tanto, no hay resultados nuevos de tests/typecheck/build y la causa del fallo de arranque no quedó determinada.
- No se realizó validación de staging/producción, pagos reales, endpoint real de inferencia ni GPU.ai.
- No se modificó ni se limpió el VPS en esta operación.
- Producción y aceptación global permanecen pendientes.

## Reglas vigentes

- GPU.ai es el único proveedor del primer entrenamiento del modelo.
- No existe un límite acumulado fijo de gasto GPU; antes de cualquier provisión se deben verificar los fondos disponibles y todos los cargos.
- Entrenamiento, evaluación y publicación mantienen autorizaciones independientes.
- El destino Hugging Face canónico debe permanecer privado.
- Los porcentajes se actualizan únicamente con evidencia identificable y se separa implementación, pruebas, validación externa y producción.
