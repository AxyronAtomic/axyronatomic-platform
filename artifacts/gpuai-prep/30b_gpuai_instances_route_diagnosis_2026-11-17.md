# Diagnóstico: ruta GPU.ai Instances para 30B nativo

Fecha base: 2026-11-17  
Actualización de auth/facturación: 2026-11-17 (evidencia reportada por el usuario desde shell interactiva en `srv1832434`, CLI `/usr/local/bin/gpu` v1.4, SDK `/opt/gpuai-venv`, `https://api.gpu.ai/v1`)  
Estado: **NO-GO para provisión/gasto/entrenamiento real**  
Alcance: diagnóstico read-only. No se creó ninguna instancia, no se ejecutó entrenamiento, no se compró almacenamiento y no se consumió saldo en esta actualización.

## 0. Actualización verificada (auth/saldo)

Autenticación por API Key resuelta en la sesión interactiva del usuario (sin Google OAuth). Consultas ejecutadas correctamente por el usuario:

- `gpu billing balance -o json` →
  - `balance_cents`: 2500
  - `balance_dollars`: 25
  - `auto_pay_enabled`: false
  - `auto_pay_threshold_cents`: 0
  - `auto_pay_amount_cents`: 0
  - `burn_cents_per_hour`: 0
- `gpu spend-limit -o json` → `error: not found: No spending limit configured for this organization`

Implicaciones:
- **Autenticación:** verificada (sesión del usuario).
- **Saldo:** USD 25 verificado (a la fecha de la consulta; puede cambiar por consumo previo no reflejado en otras consultas, cargos diferidos, redondeos o uso fuera de esta evidencia).
- **Pago automático:** desactivado.
- **Límite de gasto:** no configurado todavía.
- **Sin actividad de cómputo en balance:** `burn_cents_per_hour=0` (no implica que no haya existido gasto histórico; requiere verificación adicional si aplica).
- Queda sin sustento la afirmación previa de “no existe autenticación disponible/no se pudo consultar saldo” como estado actual del proyecto; sí sigue siendo cierto que **este proceso/agente puede no heredar** esa sesión autenticada.

## 1. Veredicto ejecutivo

La ruta **Instances** resuelve parte de lo que Functions no podía hacer (imagen propia, disco grande, SSH, transferencia por SCP/SFTP y ejecución de `torchrun`), pero **no permite un entrenamiento 30B real y verificable dentro de USD 25** con las restricciones actuales.

Bloqueos independientes (siguen vigentes):

1. **Memoria/VRAM:** las ofertas que caben en USD 25 no tienen margen suficiente para el 30B; las que sí tienen VRAM cuestan más de USD 25 en la primera hora.
2. **Gate del trainer:** `train_cli` falla en cerrado antes de entrenar porque la estrategia 30B (`fsdp_zero3_multi_gpu_multi_node`) no está validada en runtime.
3. **Persistencia:** no hay volumen/snapshot/stop-start; el checkpoint completo (~391 GiB de reanudación) moriría con la instancia y no cabe en el host local (143 GB libres).
4. **Compatibilidad de imagen:** las ofertas H200/A100 reportan CUDA 12.4 / driver 550.54.14, mientras el Dockerfile usa CUDA 12.9.1 / `torch 2.11.0+cu128`; la compatibilidad no está validada.
5. **Control de gasto:** saldo verificado, pero **sin spending limit configurado** y sin mecanismo confirmado que garantice un tope efectivo total/permanente de USD 25 (ver §7.1-7.3). No hay autorización de gasto/provisión.

No se debe lanzar una instancia: no hay configuración aprobada que cumpla VRAM+coste+gate+persistencia+compatibilidad+control de gasto verificable.

## 2. Ofertas live relevantes (2026-11-17)

Precios de `GET https://api.gpu.ai/v1/pricing`, sin auth, redondeados. Son cotizaciones; el precio puede cambiar.

| Oferta | VRAM/GPU | Precio | Región | Disco | CUDA/driver | ID | Disponible |
|---|---:|---:|---|---:|---|---|---:|
| 4×H200 NVL | 141 GB | **$19.14/h** | us-west | 100 GB configurable; storage 1793 | 12.4 / 550.54.14 | `05d22106d92d` | 1 |
| 4×H200 NVL | 141 GB | $20.33/h | eu-east | 100 GB configurable; storage 4726 | 12.4 / 550.54.14 | `4be498b270a9` | 1 |
| 4×H200 SXM | 141 GB | $18.90/h | eu-west | 6934 GB | 12.4 / 550.54.14 | `3e634aa52644` | 1 |
| 8×H200 SXM | 141 GB | $31.05/h | ca-central | 27689 GB | 12.4 / 550.54.14 | `4b9a3724d36e` | 1 |
| 8×A100 80GB | 80 GB | **$11.25/h** | us-central/us-east | 9000 GB | 12.4 / 550.54.14 | `831a199a48ce` / `210d71d81620` | 7 / 4 |
| 8×B200 | 192 GB | $36.00/h | eu-west | 28119 GB | 12.8 / 570.26 | `faaa650d91eb` | 1 |
| 4×B200 | 192 GB | $40.01/h | us-east | 1430 GB | 12.8 / 570.26 | `8c64a8cf1f0b` | 1 |
| 8×B300 | 288 GB | $42.30/h | india-south | 27704 GB | 12.8 / 570.26 | `b5e66d92f914` | 2 |

Notas:

- `gpu_count` máximo por instancia: **8**. No hay oferta 16×80GB en una sola instancia; 16 GPUs requeriría multi-nodo, no validado.
- Disco extra: `disk_price_per_gb_hour ≈ 0.000315`; 900 GB extra ≈ $0.2835/h. En 4×H200 NVL, 1500 GB de disco añaden ≈$0.441/h.
- La tarifa de transferencia/egress no está documentada en el catálogo; no asumir $0.
- Imagen privada: el CLI actual soporta `--registry-credential`; no hay credencial configurada. Para el diagnóstico basta una imagen pública.
- `disk_configurable=false` significa que el tamaño de disco lo fija el proveedor; `disk_configurable=true` permite `--disk`.

## 3. Matriz VRAM/coste

Datos analíticos de `artifacts/gpuai-prep/30b_viability_scenarios.json` (por GPU; no VRAM agregada). “Guardrail” incluye overhead y margen del 10% + 2.5 GiB.

| Escenario | 4×141 GB | 8×141 GB | 8×80 GB | 4×192 / 8×192 GB |
|---|---|---|---|---|
| Estático sharded | 111.75 | 55.88 | 55.88 | 111.75 / 55.88 |
| Efficient ckpt low (12 GiB act.) | raw 138.63; guardrail **152.49 → NO** | guardrail 84.88 → SÍ | raw 77.16; guardrail **84.88 → NO** | 152.49 / 84.88 → SÍ |
| Efficient ckpt mid (24 GiB act.) | 167.01 → NO | 99.40 → SÍ | 99.40 → NO | 167.01 / 99.40 → SÍ |
| Efficient ckpt high (60 GiB act.) | 210.57 → NO | **142.96 → NO** (por 1.96 GiB) | 142.96 → NO | 210.57 → NO / 142.96 → SÍ |
| Conservador/materializado | 874.97 → NO | 807.36 → NO | 807.36 → NO | NO |

Interpretación:

- **4×H200 NVL 141GB a $19.14/h:** es la única oferta que cabe en USD 25 con 1 h, pero el guardrail low-12 exige 152.49 GiB/GPU. El cálculo raw (138.63) deja solo **2.37 GiB** de holgura; no es un margen aceptable para un 30B real y el escenario está marcado `fits=false`.
- **8×A100 80GB a $11.25/h:** 2 h cuestan $22.50, pero el guardrail low-12 exige 84.88 GiB/GPU; el raw deja solo 2.84 GiB. No es aceptable.
- **8×H200 SXM 141GB a $31.05/h:** low/mid caben, high no. 1 h ya cuesta $31.05; para ≤$25 habría que terminar manualmente antes de ~48 min, sin garantía de plataforma y probablemente antes de inicializar + paso + checkpoint.
- **8×B200/4×B200/8×B300:** sí tienen VRAM para low/mid/high según el caso, pero $36–$42.30/h excede USD 25 en la primera hora.
- **Conclusión:** no existe una combinación “VRAM suficiente + coste máximo garantizado ≤$25 + runtime validado” con las ofertas actuales.

## 4. Persistencia y checkpoints

- Checkpoint de reanudación 30B: **≈391.14 GiB** (pesos bf16 + optimizer fp32; no incluye gradientes). Estado estático total: **447.012 GiB**; DCP puede ocupar más por staging/layout.
- Disco local: **143 GB libres**. No cabe el checkpoint completo.
- Instances no expone volúmenes persistentes, snapshots ni endpoint de archivos. Solo disco local de la instancia + SSH/SCP/SFTP.
- `DELETE /instances/{id}` termina; no hay `start`; aunque el schema tenga estados `stopping/stopped/terminated`, no hay ruta de reinicio documentada. No se puede usar “stop” como almacenamiento persistente.
- Mantener la instancia viva para conservar el checkpoint acumula coste y no resuelve la recuperación si la instancia falla.
- Descargar 391 GiB por SSH al host local no es posible por espacio; no se permite almacenamiento adicional (R2/S3/volumen).
- Conclusión: **el checkpoint completo no tiene destino durable permitido después de terminar la instancia**.

## 5. Gate del trainer 30B

El perfil declara `fsdp_zero3_multi_gpu_multi_node`. Verificado en dry-run, sin gasto:

- Sin `--strategy`:
  `distributed_strategy_not_runtime_validated:fsdp_zero3_multi_gpu_multi_node: planning strategy requires explicit --strategy and hardware/runtime validation; composed multi-node/tensor/pipeline execution is not end-to-end validated`
- Con `--strategy fsdp`:
  `distributed_strategy_runtime_mismatch:profile_declares_zero3_but_strategy_fsdp_not_validated_as_zero3_sharded_runtime`
- Con `--strategy zero`: requiere DeepSpeed; integración experimental no validada.

No se autoriza omitir, parchear ni simular este gate. Instances no elimina este bloqueo: el trainer fallará antes de inicializar el modelo.

## 6. Imagen, CUDA y driver

- Dockerfile: base `nvidia/cuda:12.9.1-cudnn-devel-ubuntu24.04`, `TORCH_VERSION=2.11.0+cu128`, `TORCH_CUDA_VERSION=12.8`.
- H200 NVL/H200 SXM/A100 ofertas: `cuda=12.4`, `driver_min=550.54.14`.
- B200/B300: `cuda=12.8`, `driver_min=570.26`.
- La imagen `cu128` sobre driver 550.54.14 **no está validada**; requiere comprobar compatibilidad real o reconstruir con CUDA 12.4, lo que cambia el stack reproducible.
- No se debe asumir que “custom image” resuelve el driver del host. La compatibilidad driver/CUDA/NCCL/BF16 sigue siendo un gate de ejecución.

## 7. Auth, acceso seguro para OpenCode y facturación

### 7.1 Estado verificado

- **CLI:** `/usr/local/bin/gpu` v1.4, defaults `--api-base https://api.gpu.ai/v1`, `gpu login --login-base https://gpu.ai`. Cadenas heredadas de `demo.gpu.ai` en binario no son defaults; usar siempre endpoints de producción.
- **Sesión autenticada del usuario (evidencia externa a este proceso):** API Key funcional en shell interactiva; `gpu billing balance -o json` reportó USD 25 / `burn_cents_per_hour=0` / auto-pay off; `gpu spend-limit -o json` reportó `not found` (sin límite configurado).
- **Este proceso/agente:** puede no tener `GPUAI_API_KEY`, credenciales de CLI ni sesión heredada; no debe asumir acceso. Cualquier consulta read-only futura debe ejecutarse en la sesión autenticada del usuario o con credenciales ya presentes en el entorno de ejecución, sin pedir ni exponer secretos.

### 7.2 Acceso seguro de OpenCode a la sesión autenticada (sin nuevo login, sin exponer credenciales)

1. **Reutilizar la sesión/shell autenticada del usuario:** ejecutar OpenCode/comandos `gpu` desde el mismo shell donde `GPUAI_API_KEY` ya está exportado y donde `gpu billing balance` funciona. Las variables de entorno no se heredan hacia shells no relacionados; no copiar la clave a archivos del repo, logs, historial compartido ni argumentos visibles.
2. **Credenciales de CLI existentes (si las hay):** `gpu login` almacena credenciales en `~/.config/gpu/credentials.json` (ruta por defecto de config del CLI). Si ese archivo ya existe y es utilizable en la cuenta del usuario, `gpu` puede operar sin reautenticación. No leer, imprimir, copiar ni versionar su contenido; verificar solo existencia/permisos (`0600`) si es necesario. No ejecutar `gpu login` desde el agente si no es imprescindible.
3. **No persistir secretos:** no escribir `GPUAI_API_KEY` en `.env`, scripts, notebooks, artefactos ni documentación. No usar `set -x`/trazas que puedan exponer entorno. No solicitar la API Key al usuario.
4. **Principio operativo:** para verificación de facturación, el usuario puede ejecutar los comandos read-only en su shell autenticado y compartir únicamente los JSON/salidas no sensibles ya obtenidos (como hizo con balance y spend-limit).

### 7.3 Spending limit: esquema, permisos y semántica (API/SDK verificados en `gpuai-sdk` 0.4.4, `/opt/gpuai-venv`)

**Lectura:** `GET /billing/spending-limit` (`BillingApi.get_spending_limit`) — requiere scope `billing:read`; **404** si no hay límite configurado (consistente con evidencia actual).

**Escritura:** `PUT/PATCH` vía `BillingApi.update_spending_limit(UpdateSpendingLimitRequest)` (endpoint `/billing/spending-limit`) — requiere scope `billing:write` **y privilegios org-admin** (403 si no admin).

**`SpendingLimit` (respuesta):**
- `monthly_limit_cents` (int), `monthly_limit_dollars` (number)
- `current_month_spend_cents` (int), `current_month_spend_dollars` (number)
- `percent_used` (number)
- `billing_cycle_start` (datetime)
- `enforcement` (enum): `stop_running` | `block_launch` | `notify_only`
- `auto_terminate_hours` (int, nullable): horas tras alcanzar el límite antes de auto-terminar; `null` = nunca
- `daily_limit_cents` (int, nullable), `daily_limit_dollars` (number, nullable)
- `current_day_spend_cents` (int)

**`UpdateSpendingLimitRequest` (petición):**
- `monthly_limit_dollars` (number, **requerido**, mínimo 1.00): límite mensual en USD.
- `enforcement` (enum, opcional): `stop_running` | `block_launch` | `notify_only`.
- `auto_terminate_hours` (int, opcional/nullable): horas tras alcanzar límite antes de auto-terminar; `null` = nunca.
- `daily_limit_dollars` (number, opcional, semántica de puntero): **omitir** = sin cambios; **0** = limpiar tope diario; **>0** = establecer tope diario.

**CLI `gpu spend-limit`:** permite ver/establecer `--monthly` y `--daily`, `--clear-daily`; **no expone** `--enforcement` ni `--auto-terminate-hours`. Por tanto, un control duro (`stop_running`/`block_launch`, `auto_terminate_hours`) no es configurable completamente desde el CLI actual; requeriría API/SDK (no ejecutado).

**Consecuencias/semántica relevante:**
- `notify_only`: avisa pero no detiene/bloquea por sí mismo (no es tope duro).
- `block_launch`: impide nuevos lanzamientos al alcanzar límite (no garantiza terminar inmediatamente cargas ya en ejecución si no se combina con terminación aplicable).
- `stop_running`: orientado a detener/impedir ejecución al alcanzar límite; comportamiento temporal exacto y cobertura ante jobs en curso dependen de la implementación del proveedor y de `auto_terminate_hours`.
- `daily_limit_dollars`: tope diario opcional adicional (cap diario), no sustituye ni convierte el mensual en tope total de por vida.
- **Límite mensual ≠ límite total permanente:** se expresa por ciclo mensual (`billing_cycle_start`, gasto del mes actual). No equivale a un “nunca gastar más de USD 25” global.

### 7.4 ¿Puede imponerse un límite efectivo total de USD 25?

**No hay evidencia de un campo de tope total vitalicio/permanente en el esquema verificado.** Con los controles disponibles, no se puede garantizar un límite efectivo total de USD 25 por las siguientes razones:

- El API expone límites mensuales/diarios y enforcement por ciclo, no un cap global histórico acumulado.
- El saldo ya es USD 25 según evidencia, pero **gasto previo, consumo diferido, retraso de metering, redondeos, granularidad mínima de facturación, cargos de disco/egress y variación de precio** pueden afectar el coste real antes/después de que se observe o aplique un límite.
- `burn_cents_per_hour=0` indica no burn actual observado, no ausencia garantizada de cargos pasados/futuros diferidos.
- Sin configuración actual (404) no hay protección activa; configurar requeriría org-admin + `billing:write` y, para enforcement duro, uso de API/SDK. **No configurado ni modificado en esta actualización.**
- Incluso con `monthly_limit_dollars=25`, `daily_limit_dollars=25`, `enforcement=stop_running` y `auto_terminate_hours` definido, quedaría sujeto a semántica del proveedor, privilegios/scope, ciclo mensual, y riesgos de metering/terminación; **no debe presentarse como garantía absoluta de tope total**.

**Conclusión de control de gasto:** verificable parcialmente (saldo y ausencia de límite), pero **no existe garantía demostrable de tope efectivo total USD 25** con la información y controles actuales. Mantener NO-GO para cualquier acción que genere gasto.

Clave SSH local existente: `/root/.ssh/id_ed25519` (modo 600), fingerprint `SHA256:sAdDaYh23wCmicFkQMH6fDqgAGbEynBiTqVwv4YfU60 axyron-gpuai-termux`. Su registro en GPU.ai no está verificado.

## 8. Comandos concretos (read-only o condicionados)

### 8.1 Diagnóstico sin gasto (ejecutar en sesión autenticada del usuario)

```bash
gpu pricing --gpu-type h200_nvl -o json
gpu pricing --gpu-type h200_sxm -o json
gpu pricing --gpu-type a100_80gb -o json
gpu pricing --gpu-type b200 -o json
gpu pricing --gpu-type b300 -o json

# Facturación/estado (read-only, requieren auth; no crear/modificar nada)
gpu billing balance -o json
gpu spend-limit -o json   # 404/not found = sin límite configurado
gpu instances list --status all -o json
gpu keys list -o json
```

### 8.2 Transferencia (solo con una instancia ya autorizada)

El comando SSH se obtiene de `connection.ssh_command`; el puerto es el del túnel FRP. Para SCP/rsync hay que extraer host/puerto/usuario de ese comando.

```bash
ID=<instance-id>
gpu instances get "$ID" -o json
gpu instances ssh "$ID" --print

# Ejemplo conceptual; sustituir PORT/USER/HOST por los del ssh_command
rsync -az --info=progress2 -e "ssh -p PORT -i /root/.ssh/id_ed25519" \
  ./repo/ USER@HOST:/workspace/repo/

# Alternativa sin rsync
tar -C repo -czf - . | ssh -p PORT -i /root/.ssh/id_ed25519 USER@HOST \
  'mkdir -p /workspace/repo && tar -xzf - -C /workspace/repo'
```

No hay API de subida/descarga ni volumen; el coste de egress no está confirmado.

### 8.3 Plantilla de creación: NO EJECUTAR

La siguiente combinación es la más barata con 4 GPUs y 1 h, pero **no cumple el guardrail de memoria** (4×141 GB, low-12: 152.49 > 141). Se documenta solo para mostrar la ruta; no autoriza gasto.

```text
type=h200_nvl
count=4
offering_id=05d22106d92d
price_per_hour=19.14
disk_gb=1500        # ~$0.44/h extra; suficiente para repo + checkpoint staging
auto_terminate_hours=1
max_price_per_hour=19.14
viewed_price_per_hour=19.14
ssh_key_id=<id-registrada>
image=<imagen-pública-compatible>
```

Coste aproximado 1 h: **≈$19.58** (sin egress), pero **NO-GO** por VRAM/margen, driver y gate. No se emite un `gpu instances create` ejecutable porque no existe una configuración aprobada.

## 9. Condiciones mínimas para desbloquear

Para poder ejecutar un 30B real, aunque sea una validación mínima, hacen falta **todas**:

1. Oferta con VRAM por GPU suficiente y margen (low/mid/high según backend real): p. ej. 8×192 GB o 8×141 GB con atención eficiente validada; y coste que quepa en el presupuesto restante.
2. Driver/CUDA/NCCL/BF16 compatibles con la imagen, verificado en el host.
3. Gate 30B resuelto con evidencia HW real, sin omitirlo: FSDP/ZeRO-3 sharded + DCP, prueba multi-GPU y checkpoint/reanudación.
4. Destino durable para ~391 GiB de checkpoint, o decisión explícita de aceptar solo pesos (no reanudable) y su descarga antes de terminar.
5. **Control de gasto verificable antes de cualquier acción pagada:** spending limit configurado con enforcement/auto-terminate adecuados según API (solo si hay org-admin + `billing:write` y autorización explícita), leído de vuelta, y entendiendo que **no garantiza tope total permanente de USD 25**; sin esto, no iniciar gasto.
6. Presupuesto restante suficiente para provisioning, runtime, disco y egress; metering/granularidad/mínimos/retrasos pueden impedir garantía fina.

## 10. Recomendación

No provisionar Instances con el presupuesto y la evidencia actuales. La ruta correcta es:

1. Usar la sesión autenticada existente para mantener verificación read-only de `billing balance` y `spend-limit` (sin exponer credenciales, sin nuevo login en el agente).
2. Definir y (solo si se autoriza explícitamente y hay permisos) configurar spending limit vía API/SDK con enforcement duro verificable, documentando que no equivale a tope total permanente de USD 25.
3. Resolver bloqueos técnicos independientes: VRAM real por GPU, backend de atención, estrategia FSDP/ZeRO-3 sharded+DCP validada en HW, persistencia durable de ~391 GiB y compatibilidad driver/CUDA/NCCL/BF16.
4. Solo con 1–3 satisfechos y oferta compatible, evaluar preflight de diagnóstico con coste acotado y autorizado.
5. Mientras falte cualquiera, mantener **`TRAINING_BLOCKED_TECHNICAL + TRAINING_BLOCKED_BUDGET/NO_SPEND_CONTROL_GUARANTEE`**.

## 11. Evidencia y fuentes

- `GET https://api.gpu.ai/v1/pricing` (público, 2026-11-17): precios, VRAM, disco, CUDA/driver, IDs.
- `gpu pricing --help`, `gpu instances create --help`, `gpu spend-limit --help`, `gpu login --help`, `gpu billing --help` (CLI v1.4, `/usr/local/bin/gpu`).
- `gpuai-sdk` 0.4.4 en `/opt/gpuai-venv`: `BillingApi` (`get_balance`, `get_spending_limit`, `update_spending_limit`), modelos `SpendingLimit` y `UpdateSpendingLimitRequest` (`monthly_limit_dollars`, `daily_limit_dollars` con semántica omit/0/>0, `enforcement` `stop_running|block_launch|notify_only`, `auto_terminate_hours`).
- Evidencia de usuario (2026-11-17, shell autenticada): `gpu billing balance -o json` → USD 25, auto-pay off, `burn_cents_per_hour=0`; `gpu spend-limit -o json` → no configurado.
- `artifacts/gpuai-prep/30b_viability_scenarios.json` y `30b_distributed_viability_summary.md`.
- `training/native/atomic_native/train_cli.py`: gate de estrategia.
- `training/native/Dockerfile`: base CUDA 12.9.1 / torch 2.11+cu128.
- No se creó ninguna instancia, no se modificó spending limit, no se usaron credenciales en este proceso ni se consumió saldo en esta actualización.
