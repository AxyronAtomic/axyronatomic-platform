# GPU PROVIDERS — AXYRON ATOMIC

## Decisión vinculante

**GPU.ai es el único proveedor de GPU autorizado para la preparación y el primer entrenamiento real de AXYRON ATOMIC.**

- Presupuesto máximo autorizado de GPU: **25 USD en total**.
- No superar el límite ni comprometer costes adicionales sin autorización nueva.
- No añadir proveedores alternativos ni rutas fallback.
- No utilizar Google Colab, T4, OnlineGPU ni RTX A4000 como proveedor, entorno o requisito.
- No asumir que GPU.ai ofrece una GPU, VRAM, SSH, API, almacenamiento persistente, tarifa o modalidad concreta hasta verificarlo directamente.

## Estado de verificación

La elección de GPU.ai es una decisión del proyecto; no constituye evidencia de que la cuenta, catálogo, hardware, tarifas, almacenamiento o conectividad hayan sido verificados. Registrar por separado cada comprobación y su evidencia fechada.

| Elemento | Estado |
|---|---|
| Proveedor exclusivo | GPU.ai, decisión aprobada |
| Cuenta/acceso | Verificación pendiente |
| GPU y VRAM concretas | Pendiente de catálogo/cuenta |
| Método de conexión y transferencia | Pendiente de verificación |
| Volumen persistente y coste | Pendiente de verificación |
| Tarifa, mínimos y facturación | Pendiente de verificación |
| Instancia, depósito o gasto | No ejecutar sin autorización aplicable |
| Entrenamiento de producción | Pendiente de autorización independiente |

No reutilizar tarifas, URLs, endpoints, capacidades o condiciones de otros proveedores. Toda afirmación sobre GPU.ai debe enlazarse a evidencia oficial actual o marcarse como no verificada.

## Flujo de preparación

1. Preparar localmente los artefactos de datos/modelo autorizados.
2. Verificar cuenta, catálogo, GPU/VRAM, acceso, persistencia, tarifas y condiciones directamente en GPU.ai.
3. Calcular memoria, duración y coste de la configuración real; incluir almacenamiento y cargos adicionales.
4. Confirmar que el coste total queda dentro del máximo de 25 USD.
5. Documentar preflight, plan de recuperación y hashes.
6. Mantener la ejecución bloqueada hasta la autorización independiente de entrenamiento.
7. Si el objetivo de entrenamiento no cabe en el presupuesto o hardware verificado, registrar el bloqueo; no sustituir el modelo de producción por una demo o prototipo.
8. Con autorización, registrar coste real, métricas, checkpoints y evidencia de apagado/retención.

## Seguridad y costes

- No guardar API keys, tokens, claves SSH ni datos de pago en Git.
- No transferir corpus o checkpoints a almacenamiento efímero como única copia.
- No crear instancia, depositar fondos, reservar GPU o generar gasto sin autorización expresa.
- No ampliar el presupuesto por iniciativa del agente.
- No publicar pesos/checkpoints en Hugging Face sin autorización de publicación.
- Entrenamiento, evaluación y publicación son gates separados.
