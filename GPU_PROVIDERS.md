# GPU_PROVIDERS — AXYRON ATOMIC

**Proveedor elegido para el primer entrenamiento real: OnlineGPU.** La integración de entrenamiento se hará inicialmente mediante instancia GPU + SSH + volumen persistente. El módulo nativo actual solo genera planes; no llama APIs ni crea instancias.

## OnlineGPU — proveedor principal

Documentación oficial:
- https://onlinegpu.io/docs
- https://onlinegpu.io/docs/quickstart
- https://onlinegpu.io/docs/api
- https://onlinegpu.io/gpus/rtx-a4000

La plataforma ofrece instancias Linux con GPU, acceso SSH, plantillas PyTorch, volúmenes persistentes y API REST. La API requiere habilitación específica por cuenta; crear una API key no garantiza acceso. Por tanto, el primer flujo no dependerá de automatización API: se podrá provisionar manualmente desde la consola y operar por SSH una vez que el propietario autorice el gasto.

### Candidato inicial, no reservado

| GPU | VRAM | Spot | On-demand | Uso previsto |
|---|---:|---:|---:|---|
| NVIDIA RTX A4000 | 16 GB GDDR6 | desde $0.03/GPU-h | desde $0.05/GPU-h | Primera ejecución pequeña y medición |

Precios publicados consultados el 13-11-2026; cambian con el catálogo y disponibilidad. Se debe confirmar la tarifa final en la consola antes de crear una instancia. **Primera ejecución: On-demand**, según la decisión de capacidad existente; Spot solo después de validar interrupción y reanudación. Spot puede detenerse con aviso de 2 minutos; requiere checkpoints y recuperación. On-demand no se reclama por capacidad. El cómputo se factura por minuto iniciado. El almacenamiento persistente se factura aparte (publicado: $0.08/GB-mes); se sigue cobrando mientras exista el volumen, incluso con la instancia detenida. La cuenta exige saldo prepago mínimo publicado de $30 para lanzar.

**La RTX A4000 de 16 GB no se considera suficiente para el objetivo futuro de 7B+ entrenamiento completo sin medición y estrategia de memoria demostradas.** Se usará únicamente si el preflight del perfil pequeño confirma que cabe; de lo contrario, no se inicia y se calcula una GPU de mayor memoria. No se alquila nada en esta fase.

## Flujo de integración actual

1. Preparar corpus aprobado, tokenizer, manifiesto y configuración en el repositorio/VPS.
2. Verificar los hashes y empaquetar solo artefactos autorizados.
3. Crear instancia OnlineGPU únicamente tras autorización explícita del presupuesto máximo.
4. Montar volumen persistente en `/mnt/vol`; usar NVMe local solo como scratch.
5. Conectar por SSH, verificar GPU con `nvidia-smi`, CUDA, PyTorch, VRAM y disco.
6. Transferir datos y comprobar SHA-256.
7. Ejecutar preflight del perfil `first_training_moe`; entrenamiento solo después de todos los bloqueos legales/técnicos resueltos y autorización explícita. No se usa un perfil smoke, demo ni modelo de prueba como sustituto.
8. Guardar checkpoints en volumen persistente; en Spot atender el aviso de reclaim de 2 minutos y reanudar desde el último checkpoint verificado.
9. Descargar resultados y evidencia, verificar SHA-256 y detener la instancia. Eliminar el volumen solo con autorización separada.

## Otros proveedores — no autorizados

RunPod, Modal, AWS, GCP, Lambda, Vast.ai, Colab/T4, la ruta T4→RTX A4000, `generic_ssh`, hosts locales y cualquier otro proveedor GPU no están autorizados para el primer entrenamiento ni como rutas alternativas. El catálogo nativo expone únicamente `onlinegpu`; los adaptadores alternativos fueron retirados. OnlineGPU se opera por consola/SSH, no mediante `generic_ssh`.

## Reglas de seguridad y coste

- No almacenar API keys, claves SSH, tokens ni datos de pago en Git.
- La API OnlineGPU usa Bearer token; habilitación de API sujeta a la cuenta. No asumir acceso.
- No imprimir ni enviar secretos en logs.
- No abrir puertos públicos innecesarios.
- No activar una instancia, comprar crédito ni crear volumen sin autorización explícita del propietario.
- No confiar en NVMe efímero para corpus, checkpoints o resultados.
- No estimar coste sin tarifa verificada, horas previstas y tamaño/coste del volumen.
- No publicar pesos en Hugging Face durante el entrenamiento.
