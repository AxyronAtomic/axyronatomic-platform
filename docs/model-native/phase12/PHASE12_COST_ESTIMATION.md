# FASE 12 — Estimación de costos OnlineGPU (preparación, sin gasto)

**Proveedor:** OnlineGPU (exclusivo). **Sin pagos, depósitos, reservas, alquiler ni consumo de créditos.** Precios **no verificados** (estimaciones de planificación; no asumir).

## Estimador preparado
- Implementado en `training/native/atomic_native/phase12_infrastructure_readiness.py` (`estimate_onlinegpu_costs`): precio/hora (entrada), nº GPUs, duración, componentes de preparación/evaluación/recuperación, almacenamiento estimado, contingencia, límites configurables (`max_budget_usd`, `max_gpu_hours`, `max_wall_clock_seconds`) y enforcement antes de ejecución futura.

## Escenarios (ejemplo con tarifa de referencia no verificada 0.05 USD/GPU-h, 1 GPU)
| Escenario | Horas cómputo | Prep/Eval/Recup | Cómputo est. | Almacén est. | Contingencia | Total est. | Clase |
|---|---:|---:|---:|---:|---:|---:|---|
| Validación/preparación mínima | 1.0 | 0.5/0.5/0.5 | 0.05 | 2.00 | 0.01 | 2.06 | ESTIMADO_UNVERIFIED_PRICE |
| Ejecución controlada corta (futura, autorizada) | 4.0 | 0.5/0.5/0.5 | 0.20 | 2.00 | 0.04 | 2.24 | ESTIMADO_UNVERIFIED_PRICE |
| Ejecución extendida + contingencia | 12.0 | 0.5/0.5/0.5 | 0.60 | 2.00 | 0.12 | 2.72 | ESTIMADO_UNVERIFIED_PRICE |

> Cifras ilustrativas generadas por el estimador; **no** cotizaciones. Revalidar tarifas/cuotas/impuestos/red/almacenamiento en consola/términos antes de cualquier decisión. Si `hourly_price_usd` es desconocido, el estimador devuelve costos `null` con razón explícita (no inventa).

## Control de presupuesto
- Límite de gasto configurable y tope temporal/hora-GPU preparados; gate de ejecución (`execution_gate.py`) exige presupuesto aprobado, coste acotado y ventana/autorización para runs reales. **Ningún gasto realizado.**
