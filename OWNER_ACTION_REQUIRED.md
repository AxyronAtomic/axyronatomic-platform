# Owner Action Required

Decisiones externas que no puede inventar un agente.

## Decisiones vigentes

- Repo: `AxyronAtomic/axyronatomic-platform`, rama `master`.
- GPU primer entrenamiento: solo GPU.ai.
- Gasto GPU: sin tope acumulado fijo; verificar fondos/cargos en vivo antes de provisionar.
- Entrenamiento, evaluación y publicación: autorizaciones separadas y explícitas.
- Hugging Face canónico: `AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE`, privado.
- Pruebas manuales VPS: el propietario las ejecuta; evitar pedir nuevas rondas hasta ~5–10% de avance nuevo, salvo bloqueo crítico.

## Verificaciones externas pendientes

1. **GitHub Actions billing**: desbloquear facturación/spending limit en GitHub; CI/security runs fallan antes de ejecutar pasos.
2. GPU.ai: acceso, GPU/VRAM, conexión, almacenamiento persistente, tarifa y coste real.
3. Modelo: revisar viabilidad de arquitectura/entrenamiento con hardware y fondos disponibles.
4. Datos: revisar derechos/licencias/evidencia de corpus antes de autorizar entrenamiento.
5. QvaPay: contrato merchant, firma/webhook, reconciliación y flujo no productivo autorizado.
6. Producción: aprobar hosting, DB, storage, DNS/TLS y despliegue cuando los gates estén listos.

Ningún ítem autoriza gasto, provisión, entrenamiento, evaluación, publicación o despliegue.
