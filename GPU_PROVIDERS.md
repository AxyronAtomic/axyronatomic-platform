# GPU PROVIDERS — AXYRON ATOMIC

## Decisión vinculante

**GPU.ai es el único proveedor de GPU autorizado para la preparación y el primer entrenamiento real de AXYRON ATOMIC.**

- No existe un límite máximo acumulado de gasto GPU preestablecido; el gasto autorizado puede llegar hasta agotar los fondos realmente disponibles.
- Antes de cualquier provisión deben verificarse en vivo el saldo disponible, los precios, los cargos adicionales y las condiciones de facturación.
- No añadir proveedores alternativos ni rutas fallback para el entrenamiento del modelo nativo.
- No asumir que GPU.ai ofrece una GPU, VRAM, SSH, API, almacenamiento persistente, tarifa o modalidad concreta hasta verificarlo directamente.
- Preservar adaptadores genéricos utilizados por otros servicios de la plataforma cuando no formen parte de la ruta de entrenamiento del modelo nativo.

## Estado de verificación

La elección de GPU.ai es una decisión del proyecto; no constituye por sí sola evidencia operativa completa. Registrar por separado cada comprobación y su evidencia fechada.

| Elemento | Estado | Evidencia/nota |
|---|---|---|
| Proveedor exclusivo para el modelo nativo | GPU.ai, decisión aprobada | Vinculante |
| Cuenta/acceso autenticado | Verificado en sesión interactiva del usuario (2026-11-17) | No asumir acceso heredado ni manejar credenciales |
| Saldo | Requiere comprobación en vivo | No reutilizar saldos históricos como actuales |
| Límite de gasto | Sin límite acumulado fijo preestablecido | El gasto no puede exceder los fondos realmente disponibles |
| GPU y VRAM concretas | Pendiente de verificación | Verificar catálogo y disponibilidad directamente |
| Método de conexión y transferencia | Parcialmente conocido | Validar en instancia real antes de ejecutar |
| Volumen persistente y coste | Pendiente de validación | No usar almacenamiento efímero como única copia |
| Tarifa, mínimos y facturación | Requiere verificación actual | Incluir almacenamiento, transferencia, impuestos y cargos adicionales |
| Instancia, depósito o gasto | No ejecutar sin autorización operativa aplicable | La preparación no autoriza gasto |
| Entrenamiento de producción | Requiere autorización independiente | No iniciar por el mero hecho de completar el preflight |

No reutilizar tarifas, URLs, endpoints, capacidades o condiciones de otros proveedores. No exponer credenciales. Toda afirmación debe enlazarse a evidencia oficial actual o salida verificable.

## Flujo de preparación

1. Preparar localmente los artefactos de datos/modelo autorizados.
2. Verificar cuenta, saldo, catálogo, GPU/VRAM, acceso, persistencia, tarifas y condiciones directamente en GPU.ai.
3. Calcular memoria, duración y coste de la configuración real; incluir almacenamiento y cargos adicionales.
4. Confirmar que el gasto previsto no exceda los fondos realmente disponibles.
5. Documentar preflight, plan de recuperación y hashes.
6. Mantener la ejecución bloqueada hasta la autorización independiente de entrenamiento.
7. Si el objetivo de entrenamiento no cabe en el hardware o fondos disponibles, registrar el bloqueo; no sustituir el modelo de producción por una demo o prototipo.
8. Con autorización, registrar coste real, métricas, checkpoints y evidencia de apagado/retención.

## Seguridad y costes

- No guardar API keys, tokens, claves SSH ni datos de pago en Git.
- No transferir corpus o checkpoints a almacenamiento efímero como única copia.
- No crear instancia, depositar fondos, reservar GPU o generar gasto sin autorización expresa.
- No asumir que el saldo histórico sigue disponible; comprobarlo antes de cualquier operación.
- No publicar pesos/checkpoints en Hugging Face sin autorización de publicación.
- Entrenamiento, evaluación y publicación son gates separados.
