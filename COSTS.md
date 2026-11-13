# COSTS

**Ningún precio confirmado.** Distinguir siempre: gratuito, con límites gratuitos, o de pago. Verificar valores actuales antes de decidir.

| Servicio (candidato) | Tipo esperado | Notas |
|----------------------|---------------|-------|
| GitHub (repo privado) | Verificar plan | Código de plataforma; uso actual autorizado por usuario |
| Cloudflare Pages/Workers/Queues | Límites gratuitos posibles / pago según uso | Verificar plan y límites actuales |
| Neon PostgreSQL | Límites gratuitos posibles / pago | Verificar plan actual |
| Hugging Face (modelo privado) | Verificar | Requiere acceso autorizado; no descargar/publicar pesos sin autorización |
| OnlineGPU (único proveedor GPU autorizado) | **Pago por uso** (habitual) | No contratar ni ejecutar trabajos con coste sin autorización; orquestador debe estimar y bloquear si no hay saldo operativo |
| QvaPay | Verificar comisiones/condiciones | Sin pagos reales en desarrollo |

## Control
- Orquestador GPU: límites de presupuesto, estimación previa, reserva/liquidación de créditos. Nunca iniciar jobs con coste no autorizado.
