# Auditoría de ofertas GPU.ai — NVIDIA RTX A4000 (16 GB)

**Fecha consulta API (reverificación):** 2026-11-16 (UTC, evidencia dinámica; reconfirmar inmediatamente antes de cualquier operación con coste)  
**Fuente verificable:** `GET https://api.gpu.ai/v1/pricing?gpu_type=rtx_a4000` y `GET https://api.gpu.ai/v1/gpu-types?limit=200` (API pública GPU.ai).  
**Política:** GPU.ai único proveedor autorizado. No se asumen precios/disponibilidad previos. Sin contratación/provisión/gasto.

## 1. Especificación base (catálogo `gpu-types`)
- `rtx_a4000`: **VRAM 16 GB**, `cpu_cores` 4 (base catálogo), `ram_gb` 31, `storage_gb` 320, `instance_disk_gb` 100, `disk_configurable: true` (a nivel tipo; la oferta concreta puede fijar disco).

## 2. Candidata solicitada (`e772a0b475da`) — verificación vigente
| Campo | Esperado (previo) | **Verificado ahora (API)** | Diferencia |
|---|---|---|---|
| offering_id | e772a0b475da | **e772a0b475da** | sin cambio |
| GPU/VRAM | 1× RTX A4000 / 16 GB | **1× RTX A4000 / 16 GB** | sin cambio |
| Región | eu-west | **eu-west** | sin cambio |
| Tier/seguridad/tipo | on_demand secure VM, certified | **on_demand, secure, community:false, VM, certified** | sin cambio |
| Precio config | $0.13/h | **$0.13/h** | sin cambio |
| Disponibilidad | 3 | **4** | **cambió (3→4)** |
| CPU/RAM oferta | 4 / 21 GB | **4 / 21 GB** | sin cambio |
| Disco | 100 GB fijo, no configurable, $0/GB-h | **100 GB, disk_configurable:false, disk_price_per_gb_hour:0** | sin cambio |
| Boot | no instant | **instant_boot:false** | sin cambio |
| Entorno | CUDA 12.4, driver_min 550.54.14 | **cuda:12.4, driver_min:550.54.14, image `ghcr.io/gpuai-dev/base-cuda124:2026-07@sha256:6422f5…`** | sin cambio |

**Conclusión:** candidata **vigente** en precio/config/ID; disponibilidad aumentó. **Reconfirmar inmediatamente antes de crear** (ofertas dinámicas).

## 3. Ofertas actuales observadas (API, snapshot reverificado)

| offering_id | GPUs | $/h config completa | Disp. | Región | Tier/clase | Tipo/boot | CPU/RAM (oferta) | Disco inst. | Disco configurable | $/GB-h disco extra | CUDA/driver (imagen) |
|---|---:|---:|---:|---|---|---|---:|---:|---:|---:|---|
| `60c21403aa1f` | 2 | **$0.20** | 3 | asia-pacific | on_demand / community | container / instant | 8 / 42 GB | 100 GB | sí | $0.000315 | CUDA 12.4, driver_min 550.54.14, certified |
| `f81a44bd3aa9` | 1 | **$0.10** | 3 | ca-central | on_demand / community | container / instant | 13 / 21 GB | 100 GB | sí | $0.000315 | igual |
| `97a39f6b851d` | 1 | **$0.12** | 5 | eu-east | on_demand / community | container / instant | 16 / 47 GB | 100 GB | sí | $0.000315 | igual |
| `b1dfb8e0d847` | 2 | **$0.24** | 1 | eu-east | on_demand / community | container / instant | 21 / 63 GB | 100 GB | sí | $0.000315 | igual |
| `c0b7ac6b7328` | 4 | **$0.48** | 1 | eu-east | on_demand / community | container / instant | 51 / 113 GB | 100 GB | sí | $0.000315 | igual |
| `36cb5d1bce2b` | 6 | **$0.72** | 1 | eu-east | on_demand / community | container / instant | 64 / 189 GB | 100 GB | sí | $0.000315 | igual |
| **`e772a0b475da`** | **1** | **$0.13** | **4** | **eu-west** | **on_demand / secure** | **vm / no instant** | **4 / 21 GB** | **100 GB** | **no** | **$0** | **igual** |
| `e1803bf5530b` | 1 | **$0.14** | 1 | eu-west | on_demand / community | container / instant | 14 / 31 GB | 100 GB | sí | $0.000315 | igual |
| `5c520544d730` | 2 | **$0.27** | 1 | eu-west | on_demand / secure | vm / no instant | 8 / 43 GB | 100 GB | no | $0 | igual |
| `ec7b0c2f3763` | 1 | **$0.12** | 1 | us-west | on_demand / community | container / instant | 4 / 18 GB | 100 GB | sí | $0.000315 | igual |
| `06d0f411ee6d` | 2 | **$0.24** | 1 | us-west | on_demand / community | container / instant | 9 / 36 GB | 100 GB | sí | $0.000315 | igual |
| `5f8d3b622f9d` | 4 | **$0.48** | 1 | us-west | on_demand / community | container / instant | 18 / 72 GB | 100 GB | sí | $0.000315 | igual |

*Diferencias vs snapshot anterior:* disponibilidad de `e772a0b475da` 3→4; `f81a44bd3aa9` ahora $0.10/disp 3 (antes $1.14) y attrs cambiadas; desaparecieron algunas filas previas y aparecieron otras (p.ej. `36cb5d1bce2b` 6×); precios/IDs de ofertas relevantes comparables en general estables salvo las anteriores. Ningún cambio invalida la candidata propuesta salvo la obligatoriedad de reconfirmación previa.

**Facturación (docs GPU.ai, verificados en reference/guide 2026-11-16):** cómputo por segundo desde que la instancia alcanza **SSH-ready/running** (metering starts at SSH-ready; `ready_at` ancla `auto_terminate_at`), sin redondeo horario ni mínimo de periodo de cómputo; sin cargo tras terminación completada (verificar estado final). Boot/provisión previa a SSH-ready no se factura como cómputo según docs, pero consume tiempo operativo. La facturación continúa aunque SSH se desconecte. Disco extra solo si `disk_configurable:true` y se solicita; oferta candidata: disco fijo 100 GB, `disk_price_per_gb_hour:0` (sin cargo extra de disco). Red normal sin cargos sorpresa (según docs); egress atípico no detallado por oferta. Cargos reales observables vía `GET /v1/usage` (`gpu_seconds`,`cost_cents`, puede tener retardo) y estado vía `GET /v1/instances/{id}`/operaciones. **Sin garantía contractual absoluta documentada** más allá del comportamiento descrito; el control de gasto debe combinar guardrails de API + terminación verificada.

## 5. Requisitos técnicos de validación infra (16 GB, sin cargar 30B)
- 1× RTX A4000 16 GB suficiente para: detección GPU/driver/CUDA, PyTorch+CUDA, BF16, kernels básicos, carga/inicialización de arquitectura proporcional (subconjunto/preset pequeño), checkpoints pequeños, hashes, medición VRAM/estabilidad.
- NCCL multi-GPU: requiere ≥2 GPUs en misma oferta/host (ofertas 2×/4×/5× disponibles, todas community en estas filas salvo 2× secure $0.27/h).
- Almacenamiento: 100 GB incluidos en todas las ofertas listadas; suficiente para entorno, código, artefactos verificados y checkpoints pequeños de prueba. Checkpoints DCP 30B **no** aplican a esta etapa.

## 6. Comparación y recomendación (evidencia verificable)

| Criterio | Mejor económica absoluta (1×) | **Recomendada (cumple requisitos con mayor aislamiento)** | Alternativa NCCL 2× |
|---|---|---|---|
| offering_id | `eff1909f2c07` | **`e772a0b475da`** | `5c520544d730` (secure) / `60c21403aa1f` (más barata, community) |
| Precio config | $0.11/h | **$0.13/h** (+$0.02/h) | $0.27/h / $0.20/h |
| Tier/tipo | community/container | **secure/VM** | secure/VM / community/container |
| Disponibilidad | 1 | **3** | 1 / 3 |
| Disco/cargos extra | 100 GB conf., $0.000315/GB-h si se amplía | **100 GB fijo, $0/GB-h** | 100 GB fijo / configurable |
| Riesgo operativo | mayor variabilidad multi-tenant/comunidad | menor superficie comunitaria; boot no instant | permite NCCL básico 2 GPUs |

**Recomendación:** **`e772a0b475da` (1× RTX A4000, eu-west, on-demand, secure, VM, $0.13/h, 3 disponibles, 100 GB fijo, CUDA 12.4/driver_min 550.54.14)** como alternativa más económica que cumple requisitos técnicos de la fase de validación single-GPU con menor incertidumbre de tier. Para prueba NCCL multi-GPU explícita, **`5c520544d730` (2×, secure, $0.27/h)** si se requiere secure, con coste acotado. Ambas muy por debajo de 25 USD para sesiones cortas (ver plan).

**No confirmado por API:** rendimiento real, latencia de boot VM, aislamiento efectivo beyond tier, estado de drivers/CUDA en ejecución real, y topología multi-GPU en ofertas 2×+. Reconfirmar fila/oferta en `/v1/pricing` antes de cualquier solicitud.
