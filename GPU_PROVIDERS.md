# GPU PROVIDERS — AXYRON ATOMIC

## Decisión vinculante

**GPU.ai es el único proveedor de GPU autorizado para la preparación y el primer entrenamiento real de AXYRON ATOMIC.**

- Presupuesto máximo autorizado de GPU: **25 USD en total**.
- No superar el límite ni comprometer costes adicionales sin autorización nueva.
- No añadir proveedores alternativos ni rutas fallback.
- No incorporar proveedores, runtimes ni perfiles de hardware alternativos.
- No asumir que GPU.ai ofrece una GPU, VRAM, SSH, API, almacenamiento persistente, tarifa o modalidad concreta hasta verificarlo directamente.

## Estado de verificación

La elección de GPU.ai es una decisión del proyecto; no constituye por sí sola evidencia operativa completa. Registrar por separado cada comprobación y su evidencia fechada.

| Elemento | Estado | Evidencia/nota |
|---|---|---|
| Proveedor exclusivo | GPU.ai, decisión aprobada | Vinculante |
| Cuenta/acceso autenticado | **Verificado en sesión interactiva del usuario (2026-11-17)** | API Key funcional en `srv1832434` (`gpu`, v1.4, `https://api.gpu.ai/v1`); sin Google OAuth. Este agente/proceso no debe asumir acceso heredado ni manejar credenciales. |
| Saldo | **Verificado: USD 25** | `gpu billing balance -o json`: `balance_dollars=25`, `burn_cents_per_hour=0`, auto-pay off (evidencia del usuario). |
| Límite de gasto | **No configurado** | `gpu spend-limit -o json`: not found. No modificado; configurar requiere permisos (`billing:write` + org-admin) y no garantiza tope total permanente de USD 25. |
| GPU y VRAM concretas | Pendiente / no viable para 30B dentro de restricciones actuales | Catálogo/pricing consultable; ver diagnóstico Instances 2026-11-17. |
| Método de conexión y transferencia | Parcialmente conocido (Instances: SSH/SCP/SFTP) | No validado en instancia real para este entrenamiento. |
| Volumen persistente y coste | **Bloqueo** | Sin volumen/snapshot/stop-start documentado para checkpoint ~391 GiB durable. |
| Tarifa, mínimos y facturación | Parcial | Precios live vistos; metering/granularidad/mínimos/egress/retrasos no totalmente garantizables. |
| Instancia, depósito o gasto | No ejecutar | Sin control de gasto duro verificado y sin autorización. |
| Entrenamiento de producción | Bloqueado (NO-GO) | Bloqueos técnicos + control de gasto no garantizado. |

No reutilizar tarifas, URLs, endpoints, capacidades o condiciones de otros proveedores. No exponer credenciales. Toda afirmación debe enlazarse a evidencia oficial actual o salida verificable.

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
