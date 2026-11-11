# Informe de viabilidad económica y de recursos (estimaciones teóricas)

**Advertencia:** todas las cifras son **estimaciones teóricas/de planificación**, no mediciones reales de entrenamiento. No se contrataron recursos ni se generaron gastos. 250B/125K no se presentan como viables sin cálculos validados y mediciones multi-nodo.

## 1. Supuestos y metodología
- Estimador base: `training/native/atomic_native/resource_estimate.py` (parámetros, gradientes y estados AdamW en FP32; autocast añade copia temporal conservadora; activaciones = proxy, no pico medido).
- Fórmulas: `horas = tokens_objetivo / throughput_tokens_s / 3600`; `coste = horas × tarifa_hora × nº_gpus` (+ almacenamiento/egress/overhead).
- Precios de GPU cloud varían por proveedor/región/disponibilidad/contrato; abajo se usan **rangos orientativos** típicos de mercado (verificar antes de contratar).
- No se incluye coste humano, ingeniería, evaluación, reprocesos por fallos, ni almacenamiento a largo plazo completo salvo nota.

## 2. Huella de memoria estimada por escala (proxy del trainer actual)

| Escala (aprox.) | Config ejemplo | Params | Suelo FP32 AdamW (16 B/param) | +overhead autocast (2 B/param) | Activaciones proxy (dep. batch/ctx) | Lectura |
|---|---:|---:|---:|---:|---:|---|
| Tiny smoke | 1L, d32, ctx16, vocab300 | ~28K | ~0.0004 GiB | ~0.00005 GiB | despreciable | CPU/GPU pequeña |
| Small exp | 6L, d512, ctx512, vocab32k | ~50-60M (orden) | ~0.9-1.0 GiB | ~0.1 GiB | variable | 1 GPU 16-24 GB viable con ajustes |
| 1B (orden) | 24L, d2048, ctx2048, vocab50k | ~1e9 | ~16 GiB | ~2 GiB | GBs según batch/ctx | 1x 40-80 GB con grad ckpt/accum posible a validar |
| 7B (orden) | 32L, d4096, ctx4096, vocab50k | ~7e9 | ~112 GiB | ~14 GiB | alto | multi-GPU/sharding requerido |
| 10B preset histórico | 40L, d5120, ctx4096, vocab50k | ~10.39B | ~155 GiB | ~19 GiB | ~12.5 GiB (proxy batch1,ctx4096) | no cabe en 1x80GB con trainer actual |
| 70B (orden) | 80L, d8192, ctx4096 | ~70e9 | ~1.04 TiB | ~0.13 TiB | muy alto | clúster grande + FSDP/ZeRO/offload |
| 250B (objetivo) | TBD (arquitectura distribuida) | ~250e9 | ~3.73 TiB | ~0.47 TiB | extremo | **multi-nodo especializado, no validado** |

> Nota: gradient checkpointing reduce activaciones a costa de cómputo; FSDP/ZeRO shardean estados pero añaden comunicación/overhead y **no están implementados/validados** en este repo.

## 3. Requisitos orientativos por escenario

| Escenario | GPUs | VRAM total útil | RAM sistema | Almacenamiento | Red | Comentario |
|---|---|---:|---:|---:|---:|---|
| S0 Smoke GPU | 1x T4/L4 (16-24GB) | 16-24 GB | 32-64 GB | 100-200 GB NVMe | estándar | validar pipeline/CUDA/checkpoints |
| S1 Experimental pequeño | 1x A10/A40/L40S (24-48GB) | 24-48 GB | 64-128 GB | 0.5-1 TB | estándar | modelos pequeños, ctx corto-medio |
| S2 Medio (sub-1B a pocos B, según optimizaciones) | 1-4x A100/H100 80GB | 80-320 GB | 256-512 GB | 1-5 TB | 25-100 Gbps | requiere medición real |
| S3 10B histórico (investigación) | 4-8x 80GB | 320-640 GB | 512GB-1TB | 5-20 TB | NVLink/IB preferible | solo con distributed validado |
| S4 125K contexto (modelo pequeño/medio) | 1-8x 80GB+ | alto | alto | alto | alta | depende críticamente de atención eficiente/KV cache |
| S5 250B + 125K (objetivo final) | decenas/cientos de GPUs 80GB | multi-TiB efectivo | multi-TB agregado | 100+ TB | IB/RDMA | **teórico; requiere diseño y validación por fases** |

## 4. Costes estimados por hora (rangos orientativos, verificar)

| Recurso | Rango USD/h (orientativo) |
|---|---:|
| 1x T4 16GB | ~$0.20 - $0.60 |
| 1x L4 24GB | ~$0.35 - $0.90 |
| 1x A10/A40 24-48GB | ~$0.50 - $1.50 |
| 1x L40S 48GB | ~$0.80 - $2.00 |
| 1x A100 80GB | ~$1.20 - $3.50 |
| 1x H100 80GB | ~$2.00 - $6.00+ |
| Nodo 8x A100/H100 | ~$10 - $40+/h según proveedor/compromiso |
| Almacenamiento NVMe/object | ~$0.02 - $0.15 GB/mes + egress variable |

## 5. Tiempo y coste estimados por experimento (teóricos)

| Experimento | Tokens (supuesto) | Throughput supuesto | Tiempo | Coste estimado |
|---|---:|---:|---:|---:|
| Smoke validación GPU | 1-10M | 5k-50k tok/s (1 GPU pequeña) | minutos-horas | <$5-$20 |
| Small run (modelo ~50M, 0.5-2B tokens) | 1e9 | 20k tok/s | ~14 h | ~$10-$40 (1 GPU media) |
| Medium (modelo ~1B, 20B tokens) | 2e10 | 30k tok/s | ~185 h | ~$400-$2,500 (según GPU) |
| 10B histórico (100B tokens) | 1e11 | 50k tok/s efectivos globales | ~555 h | ~$5k-$30k+ (multi-GPU, muy incierto) |
| 250B (1T tokens, ilustrativo) | 1e12 | 100k-500k tok/s globales (hipotético) | 555-2777 h | **$100k-$1M+** (altamente incierto) |

**Estas cifras son ilustrativas.** El throughput real depende de modelo, contexto, secuencia, kernel, I/O, comunicación, MFU y estabilidad; puede diferir por órdenes de magnitud.

## 6. Estrategia para evitar gastos innecesarios
- Empezar siempre por preflight + smoke corto (minutos) con límite de tiempo/coste y apagado automático.
- Validar en orden: pipeline → 1 GPU → precision/memoria → resume → escalado de batch/ctx → multi-GPU.
- Usar instancias spot/preemptible solo con checkpoints frecuentes y reanudación verificada.
- Presupuestos duros, alertas de facturación, TTL de instancias, y "kill switch" manual.
- No escalar parámetros/contexto/tokens sin métricas de la etapa anterior.
- Almacenar solo artefactos necesarios; limpiar temporales; controlar egress.
- Comparar proveedores con benchmark corto idéntico antes de campañas largas.

## 7. Conclusión de viabilidad
- **Smoke/experimentos pequeños:** viables técnicamente una vez validada GPU real, con coste bajo-moderado controlado.
- **Escalas intermedias (hasta varios B):** potencialmente viables con ingeniería adicional (distributed, IO, profiling) y presupuesto acotado por fases.
- **10B histórico:** desafiante con trainer actual; requiere distributed/sharding validado y mediciones.
- **250B/125K:** **no viable de afirmar hoy**; requiere arquitectura long-context eficiente, sistema distribuido maduro, infraestructura multi-nodo y campañas medidas. Tratar como programa de I+D por etapas.
