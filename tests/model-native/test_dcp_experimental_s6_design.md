# S6 (DCP experimental) — Diseño de prueba multiproceso determinista (gloo)

## Objetivo
Validar `atomic_native.dcp_experimental` en condiciones colectivas reales (≥2 ranks), de forma repetible, antes de integrar en `torch_train`.

## No objetivos
- No integrar en producción.
- No retirar `distributed_resume_not_verified`.
- No reemplazar checkpoint monolítico.

## Entorno
- `torch.distributed` disponible, backend `gloo` (CPU).
- Python `multiprocessing` `spawn` (requerido por PyTorch en muchos casos).
- Rendezvous: `file://<ruta_unica>` en `tempdir`; crear archivo vacío antes de `spawn` si el runtime lo exige; siempre limpiar al final.
- Puerto fijo solo si se usa TCP; preferir `file://`.

## Estructura determinista del test
1. Crear `tempdir` aislado por ejecución (pytest `tmp_path` o `TemporaryDirectory`).
2. Generar `init_file = tmp_path / f"dcp_s6_{uuid}.init"` y tocar el archivo (`touch`).
3. Lanzar `mp.spawn(worker, args=(init_file, world_size, pub_dir, queue), nprocs=world_size, join=True)`.
4. `worker(rank, ...)`:
   - setear `MASTER_ADDR=127.0.0.1`, `MASTER_PORT` fijo de rango no conflictivo (ej. 29620) o usar solo `file://` con `init_method` correcto.
   - `dist.init_process_group("gloo", init_method=f"file://{init_file}", rank=rank, world_size=world_size)`.
   - semillas fijas por rank: `torch.manual_seed(10_000 + rank)`.
   - construir `torch.nn.Linear` pequeño (determinista), mutar pesos con deltas por rank.
   - `write_dcp_staging_experimental(root_dir=pub_dir, ..., publish_dir=pub_dir)`.
   - `dist.barrier()`.
   - todos los ranks: `verify_dcp_experimental_dir(ppath, expected_world_size=world_size)` (rank0 conoce `ppath`; compartir vía `Manager().Queue()` o archivo JSON escrito por rank0 tras publicar).
   - todos los ranks: cero modelo local y `load_dcp_experimental_dir(..., expected_world_size=world_size)` (colectivo).
   - rank0: encolar resultado `{ok, sha_manifest_ok, world_size}`.
   - `finally`: `dist.destroy_process_group()` si inicializado.
5. Test asserta: cola no vacía, `ok==True`, manifiesto verifica, archivos tienen SHA coincidente (reusar `verify_dcp_experimental_dir`).

## Casos a cubrir (orden)
- C1 (mínimo): `world_size=2`, save+publish+verify+load colectivo, gloo, CPU.
- C2: `world_size=2`, corrupción de un archivo no-manifiesto en `published/<gen>/...` antes de load → `verify_dcp_experimental_dir` debe fallar (test negativo).
- C3 (opcional): manifiesto ausente → fallo esperado.
- C4 (documentado, no automatizado aún): simular fallo de rank durante `dcp.save` (difícil en unittest puro) — dejar como procedimiento manual.

## Criterios de aceptación
- Test determinista: sin sleeps arbitrarios largos; timeouts de proceso vía `join` con diagnóstico en fallo.
- Limpieza: `tempdir` eliminado; `init_file` eliminado por el test (o ignorado si el runtime lo retiene — documentar).
- Sin `mp.spawn` flaky: evitar reusar mismos puertos; usar `file://` único.
- Evidencia: comando exacto `cd training/native && .../pytest -q ../../tests/model-native/test_dcp_experimental_s6_gloo.py`.

## Procedimiento de ejecución real (posterior al diseño)
```bash
cd /home/korzadi/axyronatomic-platform/training/native
/home/korzadi/.venvs/axyron-native/bin/python -m pytest -q ../../tests/model-native/test_dcp_experimental_s6_gloo.py -v
```
Registrar: SO, `torch.__version__`, resultado, tiempo, y si hay advertencias de Gloo.
