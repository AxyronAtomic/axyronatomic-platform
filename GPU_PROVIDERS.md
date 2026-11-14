# GPU_PROVIDERS — AXYRON ATOMIC

**Proveedor exclusivo previsto para el primer entrenamiento real: GPU.ai.**

La selección de GPU.ai sustituye a OnlineGPU. Esta decisión identifica el proveedor autorizado para la preparación técnica; no confirma que una instancia, GPU, API, modalidad de acceso, almacenamiento persistente o tarifa concreta estén disponibles en la cuenta.

## Estado de verificación

- Proveedor seleccionado: GPU.ai.
- Cuenta y acceso: pendientes de verificación por el propietario.
- Catálogo y modelos GPU disponibles: pendientes de verificación.
- Método de conexión, transferencia y almacenamiento persistente: pendientes de verificación.
- API y automatización: no asumidas ni habilitadas.
- Precio por hora, mínimos de depósito, facturación y coste de almacenamiento: no verificados.
- Instancia, saldo, reserva y gasto: no autorizados.

No reutilizar como datos de GPU.ai las tarifas, condiciones, documentación, capacidades o especificaciones que anteriormente correspondían a OnlineGPU. No inventar endpoints ni enlaces oficiales. Antes de diseñar el adaptador operativo, verificar la documentación oficial y las capacidades visibles de la cuenta GPU.ai.

## Flujo previsto — todavía no ejecutable

1. Preparar en el entorno portable los artefactos que estén expresamente autorizados.
2. Verificar cuenta, catálogo GPU.ai, modalidad de acceso, persistencia, tarifas y límites.
3. Documentar el hardware exacto y comprobar que satisface el preflight de memoria y precisión.
4. Calcular el coste total con tarifa verificada, duración máxima y almacenamiento.
5. Obtener autorización independiente del propietario para cualquier depósito, instancia, volumen o gasto.
6. Solo tras autorización separada de entrenamiento, ejecutar el flujo aprobado.
7. Verificar hashes de transferencias y conservar checkpoints únicamente en almacenamiento persistente validado.
8. Registrar coste real y detener recursos al finalizar; eliminar almacenamiento solo con autorización separada.

## Restricciones

- GPU.ai es el único proveedor previsto para el primer entrenamiento. No añadir proveedores alternativos.
- No utilizar OnlineGPU ni conservar su configuración como fallback.
- No activar una instancia, depositar saldo, reservar GPU ni crear almacenamiento sin autorización explícita.
- No asumir que GPU.ai ofrece SSH, API, volúmenes persistentes, GPU concreta o facturación por hora hasta verificarlo.
- No almacenar API keys, claves SSH, tokens ni datos de pago en Git.
- No usar almacenamiento efímero para corpus ni checkpoints.
- No iniciar entrenamiento antes del 1 de diciembre de 2026 ni sin autorización expresa e independiente.
- No publicar pesos ni checkpoints en Hugging Face sin autorización de publicación.

