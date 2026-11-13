# GPU Provider Deployment

Código: `providers.py`, `launch.py`, `train_cli.py`, `Dockerfile`, `docker/entrypoint.sh`. La capa **no llama APIs**, **no lee credenciales** y **no genera gasto**.

## 1. Modelo de proveedor

| Proveedor | Tipo | Integración | Almacenamiento persistente |
|---|---|---|---|
| `onlinegpu` | GPU cloud exclusiva del primer entrenamiento | Consola + SSH; API no integrada ni habilitada por defecto | Volumen persistente montado en `/mnt/vol` |

`provider_catalog()` expone únicamente OnlineGPU y lista variables de entorno por nombre (`SPOT_API_KEY`, `HF_TOKEN`). Nunca se imprimen valores. RunPod, Modal, AWS, GCP, Lambda, Vast.ai, Colab/T4, `generic_ssh`, hosts locales y cualquier otro proveedor están fuera de la ruta autorizada. `build_onlinegpu_ssh_spec()` genera un plan manual consola+SSH, usa On-demand por defecto y fija el volumen persistente en `/mnt/vol`; no realiza llamadas API ni crea recursos. OnlineGPU se opera inicialmente por consola y SSH; su API REST requiere habilitación de acceso específica de la cuenta y no está integrada en este módulo. El operador inyecta secretos mediante el gestor del proveedor o variables de entorno fuera del repositorio.

## 2. Requisitos de hardware

`hardware_requirement(preset)` deriva el suelo estático con margen del 10%, RAM de host y almacenamiento. Ejemplo 7B:

- memoria mínima por GPU: 80 GiB;
- GPUs mínimas: 2 (solo estático);
- recomendadas: 8;
- interconexión: NVLink/InfiniBand si hay más de una;
- RAM de host: ≥ 64 GiB;
- almacenamiento: ≥ 200 GiB.

Son requisitos de planificación; las activaciones reales deben medirse.

## 3. Imagen

`training/native/Dockerfile`:

- base CUDA configurable (`CUDA_BASE_IMAGE`, por defecto `nvidia/cuda:12.9.1-cudnn-devel-ubuntu24.04`);
- `requirements-gpu.txt` fija `torch==2.15.0` desde el índice CUDA;
- usuario no root `atomic`, directorios persistentes;
- entrypoint imprime hardware y puede exigir CUDA con `ATOMIC_REQUIRE_CUDA=1`.

**La imagen no se ha construido ni ejecutado.** El tag CUDA y la rueda de PyTorch deben validarse en el proveedor antes de confiar en ella. No se reconstruyó Docker en este entorno por restricción operativa.

Build previsto (no ejecutado):

```bash
docker build -f training/native/Dockerfile \
  --build-arg GIT_SHA=$(git rev-parse HEAD) \
  -t axyron-atomic-native:$(git rev-parse --short HEAD) .
```

## 4. OnlineGPU (consola + SSH, sin llamada API)

- Proveedor seleccionado para la primera ejecución real.
- Candidato inicial: RTX A4000 16 GB, sujeto a que el preflight del perfil pequeño confirme memoria suficiente.
- Crear la instancia desde la consola solo después de autorización de presupuesto; no se realiza ninguna compra ni lanzamiento desde el repositorio.
- Montar volumen persistente en `/mnt/vol`; no guardar checkpoints en NVMe efímero.
- La conexión SSH y la transferencia con `rsync` se documentan solo para OnlineGPU; no existe una capa de host GPU genérico habilitada.
- Spot: checkpoint y reanudación deben estar probados antes de usarlo, porque puede reclamarse con 2 minutos de aviso.
- Tarifas y disponibilidad se verifican en la consola en el momento del lanzamiento. La documentación pública indica almacenamiento persistente facturado aparte.

## 5. OnlineGPU plan reproducible

```python
from atomic_native.providers import build_onlinegpu_ssh_spec

plan = build_onlinegpu_ssh_spec(
    preset_name="small_model",
    image="axyron-native:verified",
    command=["python", "-m", "atomic_native.train_cli"],
    host="<SSH host from OnlineGPU console>",
    remote_dir="/mnt/vol/axyron-first-training",
    gpu_type="RTX A4000",
    gpu_memory_gib=16,
    tier="ondemand",
    volume_mount="/mnt/vol",
)
```

El plan solo describe la instancia; no crea una instancia, no consulta precios, no lee `SPOT_API_KEY` ni genera gastos. Sustituir el host únicamente por el valor mostrado por la consola después de una provisión autorizada.

## 6. Almacenamiento y recuperación

- Montar volumen persistente en `/mnt/vol`.
- Descargar el corpus autorizado al volumen; verificar SHA-256.
- Guardar checkpoints periódicos, `checkpoint-last.pt`, `checkpoint-interrupt.pt` y `checkpoint-oom.pt`.
- Transferir checkpoints fuera del proveedor y verificar hash antes de terminar la instancia.
- Tras desconexión: nueva instancia OnlineGPU, mismo volumen, `--resume` con el último checkpoint verificado.
- No confiar en el NVMe efímero del contenedor para checkpoints.

## 7. Apagado y coste

- Detener o terminar explícitamente la instancia OnlineGPU tras verificar checkpoints.
- Sin tarifa aportada, `estimate_cost` devuelve `None`; no se inventan precios.
- Revisar cargos del proveedor antes de escalar.

## 8. Seguridad

- No commitear tokens, claves SSH ni `.env`.
- Usar el secret store del proveedor; rotar credenciales.
- Preferir imágenes fijadas por digest cuando estén verificadas.
- Revisar permisos de red y exposición de puertos; por defecto, ninguno.
