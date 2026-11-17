# Plan de validación de infraestructura — RTX A4000 16 GB (GPU.ai) (corregido: control de gastos)

**Objetivo:** preparar una única sesión económica de validación de infraestructura para AXYRON ATOMIC (AEE), sin modificar el objetivo fundacional **30B parámetros, arquitectura propia, inicialización aleatoria desde cero, ByteBPE 32.768**. **No es entrenamiento real ni validación de 30B. No crear/provisionar instancias en esta tarea.**  
**Proveedor:** GPU.ai (exclusivo). **Techo global proyecto:** 25 USD. **Límite total de esta operación (todos los cargos facturables asociados a la instancia): 0.20 USD.** **Sin gasto sin autorización explícita por operación concreta.**

## 1. Oferta candidata vigente (reconfirmar inmediatamente antes de crear)
**Evidencia:** `GET https://api.gpu.ai/v1/pricing?gpu_type=rtx_a4000` (reconsultado 2026-11-16, dinámico). **Sin cambios en ID, precio ni configuración** respecto a la candidata; disponibilidad 3→4.

| Campo | Valor verificado |
|---|---|
| offering_id | **`e772a0b475da`** |
| GPU / VRAM | 1 × NVIDIA RTX A4000 / **16 GB** |
| Región | **eu-west** |
| Tipo / tier / seguridad | **on_demand, secure, community:false, VM**, certified |
| Boot | **instant_boot:false** |
| Precio config completa | **$0.13/h** |
| Disponibilidad observada | **4** |
| CPU / RAM oferta | 4 vCPU / 21 GB |
| Disco | **100 GB fijo**, `disk_configurable:false`, `disk_price_per_gb_hour:0` |
| Entorno imagen | CUDA **12.4**, driver_min **550.54.14**, `ghcr.io/gpuai-dev/base-cuda124:2026-07@sha256:6422f5…` |

**Condición de aborto previa:** si cambia `offering_id`, precio, disponibilidad o cualquier característica relevante → **detenerse y presentar nueva cotización**. No reintentar creación sin nueva cotización y aprobación.

## 2. Corrección crítica: límite económico total y facturación

| Cuestión | Evidencia (docs GPU.ai API/reference + guide instances, 2026-11-16) | Implicación |
|---|---|---|
| 1. Inicio de facturación | Metering “per second of runtime, from the moment your instance reaches SSH-ready…”; `ready_at` ancla `auto_terminate_at`. | **Desde SSH-ready/running**, no desde el POST de creación. |
| 2. ¿Boot facturable? | VM `instant_boot:false` puede pasar por `allocating/starting` minutos antes de `running`. | **Provisión/boot previa a SSH-ready no se factura como cómputo** (según docs); consume tiempo operativo. |
| 3. SSH desconectado | Instancia permanece `running` sin pausa indicada por desconexión. | **Facturación continúa** hasta stop/terminate efectivo. |
| 4. Terminación automática (`auto_terminate_hours`) | Entero **1–720**, cuenta desde `running`; plataforma termina la instancia como `DELETE` (billing stops, `status_reason` registra límite). | **Mecanismo de backend documentado** (no temporizador local). **No admite fracciones** (no 1.25 h). No es “garantía contractual absoluta” ante fallos de plataforma, pero es el control enforceable disponible. |
| 5. Cargos adicionales | Disco oferta fijo $0 extra; “no surprise networking fees” para uso normal (docs). Sin otros ítems en API/docs para oferta. | **No evidenciados cargos extra** para esta oferta; no demostrable como cero absoluto sin factura real. Verificable post-op vía usage. |
| 6. ¿DELETE detiene facturación? | Billing stops cuando la instancia realmente se detiene; `DELETE` async (202 + Operation-Id, idempotente, 404 al desaparecer). | **Sí, al completarse la terminación real**. Obligatorio verificar estado terminal (no basta 202). |
| 7. Estado/cargos reales | `GET /v1/instances/{id}` (status/ready_at/auto_terminate_at), `GET /v1/operations/{id}`, `GET /v1/usage?bucket=day&group_by=instance_id` (`gpu_seconds`,`cost_cents`, puede tener retardo), `GET /v1/billing/spending-limit` (scope `billing:read`). | Consultables; `cost_cents` puede retrasarse minutos. |

**Corrección de configuración:** **NO reutilizar `auto_terminate_hours:2`** (a $0.13/h ⇒ hasta $0.26 > $0.20). `max_price_per_hour` **no** es límite de gasto total (solo tope de tarifa).

**Coste máximo demostrable (cómputo, oferta $0.13/h):**
- `auto_terminate_hours:1` (mínimo entero, backend, desde `running`) ⇒ **máx 1.00 h facturable = $0.13**.
- Objetivo operativo con terminación manual anticipada: **≤0.75 h ⇒ ≤$0.0975**.
- Disco extra: **$0** (fijo). Cargos adicionales evidenciados: **ninguno**.
- **Coste total máximo demostrado para la sesión: $0.13 USD (< $0.20 USD).** Margen $0.07 no consumido (no se planifica 1.5 h/$0.195). *Incertidumbre residual: dependencia del comportamiento de plataforma; mitigada por cap backend + terminación verificada + consulta de usage/cargos.*

## 3. Control independiente de tiempo y gasto (no SSH-dependiente)
1. **Guardrails API en creación:** `offering_id` fijado, `max_price_per_hour:0.20`, **`auto_terminate_hours:1`** (cap backend $0.13 desde `running`).
2. **Límite operativo:** temporizador externo/controlador por API (no sesión SSH) con hora de referencia `ready_at`; iniciar terminación manual al completar pruebas o a **≤45 min** de ejecución (objetivo), y en todo caso antes de que venza el tope.
3. **Control independiente de SSH:** todas las acciones críticas (estado, terminación, verificación) vía API `GET/DELETE /v1/instances`, `GET /v1/operations`; si se pierde SSH, continuar por API.
4. **Terminación anticipada:** `DELETE /v1/instances/{id}` al primer error crítico de compatibilidad o fin de pruebas.
5. **Recuperación ante desconexión:** reconsultar `instances/{id}` y `operations/{id}`; si `running` y fuera de ventana segura, ejecutar DELETE y verificar.
6. **Verificación obligatoria:** poll operación de delete hasta `succeeded`; confirmar `GET /v1/instances/{id}` = `terminated` o 404. **No basta el 202.**
7. **Cargos registrados:** consultar `GET /v1/usage` (y billing spending-limit si scope disponible) tras retardo razonable; registrar `gpu_seconds`/`cost_cents`.
8. **Condición de no-provisión:** si no puede garantizarse control razonable de tiempo/gasto (p.ej. sin acceso API operativo, sin posibilidad de verificación), **no solicitar aprobación/provisionar**.

## 4. Comando exacto de creación propuesto (DEFINITIVO, NO ejecutar)
**Pre-requisitos:** `GPUAI_API_KEY` y `SSH_KEY_ID` solo en entorno (nunca en archivos/logs/repos), `IDEMPOTENCY_KEY` UUID único, reconfirmación de `/v1/pricing` (`offering_id=e772a0b475da`, `price_per_hour==0.13`, `available>=1`). Parámetros verificados en docs/API (no inventados).

```bash
# 1) Reconfirmar oferta (obligatorio, inmediatamente antes de solicitud aprobada)
curl -sS "https://api.gpu.ai/v1/pricing?gpu_type=rtx_a4000" | jq '.data[] | select(.offering_id=="e772a0b475da")'
# Exigir: price_per_hour==0.13, available>=1, region==eu-west, tier==on_demand, community==false, gpu_count==1

# 2) Crear instancia (SOLO con aprobación explícita del usuario para esta operación concreta)
export GPUAI_API_KEY="<ENTORNO_NO_REPO>"
export SSH_KEY_ID="<ssh_key_id_registrado>"
export IDEMPOTENCY_KEY="$(python3 -c 'import uuid; print(uuid.uuid4())')"

curl -i -sS -X POST "https://api.gpu.ai/v1/instances" \
  -H "Authorization: Bearer $GPUAI_API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: $IDEMPOTENCY_KEY" \
  -d '{
    "gpu_type":"rtx_a4000",
    "gpu_count":1,
    "tier":"on_demand",
    "offering_id":"e772a0b475da",
    "region":"eu-west",
    "name":"axyron-a4000-infra-val",
    "ssh_key_ids":["'"$SSH_KEY_ID"'"],
    "max_price_per_hour":0.20,
    "auto_terminate_hours":1
  }'
# Esperado: HTTP 202 + Operation-Id. Guardrails: pin de oferta, tope tarifa 0.20/h, auto-terminación backend 1h desde running ($0.13 máx cómputo).
```

## 5. Procedimiento de conexión, pruebas y terminación
- **Conexión:** poll `GET /v1/operations/{operation_id}` hasta `succeeded` (cadencia 2s,+1s,cap 10s; deadline acorde VM no instant) → obtener `instance_id` → poll `GET /v1/instances/{id}` hasta `status=running` y `connection` presente (deadline propio) → SSH con clave local (`StrictHostKeyChecking=accept-new`). Registrar `ready_at`.
- **Ubicación de logs/resultados:** en instancia `/workspace/axyron-a4000-val/logs`; consolidación posterior (si ejecutado) en `docs/model-native/RTX_A4000_INFRA_VALIDATION_REPORT.md`. Sin credenciales.

**Pruebas previstas (12), ordenadas por prioridad/coste (ejecutar primero críticas y económicas; ante error crítico → recopilar evidencia y terminar):**
| Orden | Prueba | Prioridad/duración |
|---:|---|---|
| 1 | Identificación GPU y VRAM | crítica, inmediata |
| 2 | Driver NVIDIA + CUDA runtime | crítica |
| 3 | PyTorch + CUDA disponible | crítica |
| 4 | BF16 en GPU | crítica (compatibilidad) |
| 5 | Kernels fundamentales (fwd/bwd, matmul/softmax/norm) | alta |
| 6 | VRAM disponible/libre (medición) | alta |
| 7 | Inicialización aleatoria de componentes arquitectura propia (`init=random`, sin pesos externos) | alta |
| 8 | Forward y backward en configuración reducida | alta |
| 9 | Checkpoint save/load pequeño | media |
| 10 | Integridad SHA-256 (artefactos/checkpoints) | media |
| 11 | Estabilidad y consumo (corto) | media |
| 12 | Consolidación de evidencia reproducible | cierre |

**Restricciones:** no cargar 30B completo, no entrenamiento fundacional, no pesos de terceros, no modificar corpus/tokenizer/vocab/manifiestos, no evaluación formal. NCCL multi-GPU N/A (1×).

**Terminación y verificación (obligatoria):**
```bash
# Terminar manualmente al completar o ante error crítico (≤45 min objetivo, siempre <1h desde running)
curl -sS -X DELETE "https://api.gpu.ai/v1/instances/<instance_id>" -H "Authorization: Bearer $GPUAI_API_KEY"
# Poll operación delete hasta succeeded
curl -sS "https://api.gpu.ai/v1/operations/<op_delete_id>" -H "Authorization: Bearer $GPUAI_API_KEY"
# Verificar estado terminal real (NO basta 202)
curl -sS "https://api.gpu.ai/v1/instances/<instance_id>" -H "Authorization: Bearer $GPUAI_API_KEY"  # esperar status terminated o 404
# Verificar cargos registrados (puede tener retardo)
curl -sS "https://api.gpu.ai/v1/usage?bucket=day&group_by=instance_id" -H "Authorization: Bearer $GPUAI_API_KEY"
```

## 6. Compatibilidad CUDA (investigada, sin cambiar artefactos aprobados)
- **Diferencia:** imagen oferta CUDA **12.4** / driver_min **550.54.14** vs repo `torch==2.11.0+cu128` (wheel CUDA 12.8). La compatibilidad depende principalmente del driver del host (R550/CUDA 12.x) y la wheel incluye runtimes; ruta propuesta: instalar pin del repo en venv y verificar en runtime. **No modificar artefactos aprobados.**
- **Si no compatible:** detener pruebas, recopilar evidencia, terminar instancia, documentar bloqueo (sin cambiar versiones).

## 7. Preservación del proyecto
- Repositorio `AxyronAtomic/axyronatomic-platform`: preservar rama/cambios/config 30B, tokenizer 32.768, arquitectura, docs, guards y autorizaciones. Sin repos/ramas nuevos, sin comandos destructivos, sin commits automáticos, sin credenciales en repo/logs.

## 8. Condiciones de aborto
- Cambio de oferta/precio/ID/config; coste máximo demostrable no < $0.20; imposibilidad de control/verificación por API; fallo crítico de compatibilidad; pérdida de control de tiempo; error de provisión (no reintentar sin nueva cotización/aprobación).

## 9. Riesgos pendientes (no ocultar)
- `auto_terminate_hours` es backend documentado pero no garantía contractual absoluta ante fallo de plataforma (mitigado por tope 1h = $0.13 y terminación manual verificada).
- Cargos adicionales no evidenciados, pero solo confirmables con uso/factura real; `usage` puede tener retardo.
- Incompatibilidad real CUDA 12.4 imagen/driver vs wheel cu128 solo resoluble en ejecución.
- VM no instant, variabilidad de host, retención limitada de disco/entorno.
- Validación limitada a 16 GB (no 30B/FSDP/DCP/NCCL a escala).
