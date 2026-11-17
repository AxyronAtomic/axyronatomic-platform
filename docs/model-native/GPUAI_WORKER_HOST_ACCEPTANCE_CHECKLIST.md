# GPU.ai worker host acceptance checklist

Status: preparation artifact only. This checklist does not provision a host, install
the unit, authorize execution, acquire data, start training, or spend credits.

## 1. Provider facts required before deployment

Record evidence for the exact GPU.ai instance/image and execution mode:

- Instance identifier, region, image digest and operating-system release.
- Whether the worker runs directly on a VM or inside a provider-managed container.
- GPU model, driver version, CUDA runtime compatibility and exact device-node paths.
- Runtime library paths required by PyTorch/CUDA.
- CPU, RAM, local disk, persistent-volume and ephemeral-storage limits.
- Network ingress/egress behavior, DNS resolver and provider control-plane endpoints.
- Whether systemd is PID 1 and whether the provider permits device, mount and network
  namespace controls.
- Shutdown/preemption behavior and whether output storage survives instance teardown.

Unknown values are blockers. Do not infer them from another provider or machine.

## 2. Identity and filesystem acceptance

- [ ] A dedicated non-login `axyron-trainer` identity exists; it is not in sudo,
      docker, adm, or other privileged groups.
- [ ] Worker source, Python environment, launch wrapper, unit, grant, public key,
      authorization state, registry, manifest, tokenizer and model config are
      root-owned and not writable by the service identity.
- [ ] The worker cannot modify its own executable code, import path, environment
      file, grant, public key, source snapshots or input artifacts.
- [ ] Only the designated output directory is writable by `axyron-trainer`.
- [ ] Input and authorization paths are mounted read-only where mount namespaces
      are available; symlinks and path traversal are rejected.
- [ ] No Docker socket, host home, SSH agent, signing key, cloud credential file,
      unrelated project directory or broad host mount is exposed.
- [ ] Output ownership, quota, retention and collection are defined independently
      from the worker's writable directory.

Evidence: `namei -l` for every protected path, `stat` ownership/mode records,
mount table, group membership and a negative write test executed as the service
identity. The negative write test must not alter any protected artifact.

## 3. systemd unit review (if systemd is actually available)

Before installation, render a provider-specific unit and verify it offline:

```bash
systemd-analyze verify /path/to/atomic-training-worker.service
systemd-analyze security atomic-training-worker.service
```

Review the output rather than treating a score as proof. Confirm:

- [ ] `NoNewPrivileges=true`, empty capability sets, `ProtectSystem=strict`,
      `ProtectHome=true`, `PrivateTmp=true`, `ProtectKernelTunables=true`,
      `ProtectKernelModules=true`, `ProtectControlGroups=true`,
      `RestrictSUIDSGID=true`, `LockPersonality=true` and
      `LimitCORE=0` remain effective.
- [ ] `ReadOnlyPaths` covers all code and inputs; `ReadWritePaths` names only
      the dedicated output path.
- [ ] `InaccessiblePaths` does not hide a required runtime path or accidentally
      grant access through an alternate mount.
- [ ] `ProtectProc=invisible` and `ProcSubset=pid` are enabled only after
      confirming the provider/runtime does not depend on hidden procfs entries.
- [ ] `RestrictAddressFamilies` is limited to the families actually needed.
      This is not an egress allowlist.
- [ ] Device access is closed by default where possible, then only the exact
      provider-confirmed GPU device nodes are allowed. Do not copy NVIDIA device
      paths from another host without checking the actual instance.
- [ ] The unit's `ExecStart` arguments are tested with systemd's own expansion
      rules; no shell is introduced to expand untrusted values.
- [ ] The environment file is root-owned mode 0600 and contains only the
      documented non-secret scope values.
- [ ] CPU, memory, task, disk and wall-time ceilings are aligned with the signed
      grant and provider limits.

If systemd is not PID 1 or the provider controls the container boundary, replace
this section with the provider's equivalent identity, mount, device, seccomp,
namespace, resource and network policies. Do not weaken controls merely to make
CUDA initialize.

## 4. Network and secret boundary

- [ ] No Hugging Face, GitHub, SSH, cloud-storage or signing credentials are
      inherited by the worker process.
- [ ] The Ed25519 private signing key remains offline and is never copied to the
      provider host.
- [ ] DNS, provider control-plane and any explicitly required runtime endpoints
      are documented with owner, purpose and destination restrictions.
- [ ] Egress is denied by default at the host/provider firewall and only approved
      destinations are allowed. A systemd address-family restriction alone does
      not satisfy this requirement.
- [ ] No automatic artifact upload or publication path is configured.

## 5. Offline acceptance sequence

1. Collect provider facts and immutable image/runtime identifiers.
2. Review identity, permissions, mounts, device policy and network policy.
3. Validate the unit syntax and inspect the systemd security report, if applicable.
4. Run non-destructive permission and path-resolution checks as the service user.
5. Confirm the worker cannot read secrets or modify protected inputs.
6. Confirm GPU visibility and library compatibility using provider-approved
   diagnostics that do not launch training or modify model artifacts.
7. Have the owner review the evidence and explicitly approve any later activation.

## 6. Hard stop conditions

Do not install, enable or start the worker if any provider fact is unknown, any
protected input is writable by the worker, the signing key is present on-host,
device access requires broad host privileges, egress is unrestricted, the
execution grant is absent/invalid, or the owner has not separately approved the
exact execution window and spending cap.

The repository's current fail-closed state remains authoritative:
`execution_allowed=false`. This checklist does not change it.


## 7. Matriz de aceptación técnica (evidencia requerida, ejecución solo en GPU.ai autorizado)

| # | Prueba | GPU real | GPUs mín. | PASS | Evidencia mínima |
|---|---|---:|---:|---|---|
| 1 | Detección GPUs/VRAM | Sí | 1 (30B: flota suficiente) | GPUs esperadas visibles, VRAM coherente | `nvidia-smi -L/-q`, diagnóstico torch |
| 2 | CUDA/PyTorch/BF16/NCCL ver | Sí | 1+ | versiones compatibles, BF16 soportado | script diagnóstico, `nccl.version()` |
| 3 | NCCL/comunicación | Sí | 2+ | collectives OK sin hang | logs `torchrun` prueba mínima |
| 4 | FSDP sharded init (escalable) | Sí | 2+ (memoria 30B) | init sin OOM, sharding efectivo | memoria por rank, wrapping |
| 5 | Forward/backward | Sí | 2+ | loss finita, grads válidos | métricas/logs |
| 6 | Optimizer step | Sí | 2+ | actualización estable | métricas/estado |
| 7 | Checkpoint DCP distribuido | Sí | 2+ | save sharded íntegro | hashes/manifiesto/árbol |
| 8 | Save/load/resume | Sí | 2+ | continuidad de estado verificable | comparación pre/post |
| 9 | Interrupción/recuperación | Sí | 2+ | artefacto consistente o abort seguro + resume | procedimiento/hashes |
| 10 | VRAM/almacenamiento/throughput | Sí | 2+ | métricas medidas y registradas | series, tiempos, tamaños |
| 11 | Integridad corpus/tokenizer | No | 0 | hashes/formatos coherentes | `sha256sum`, verificación |

**Comandos reproducibles (preparación/diagnóstico, NO entrenamiento):** ver `AXYRON_30B_FIRST_TRAINING_RUNBOOK.md` y notebook; incluir captura de entorno, `python -m atomic_native.hardware_cli`, `python -m atomic_native.distributed_cli`, `atomic_native.preflight_cli` (ajustar flags reales), diagnósticos torch/CUDA/NCCL, pruebas de escritura en `/mnt/vol`, `train_cli --preflight/--dry-run` (esperar fail-closed en 30B sin estrategia/evidencia válida), verificación hash de config/tokenizer/corpus/manifest. **Nunca** ejecutar lanzamiento real ni consumir saldo sin autorizaciones y presupuesto confirmado.
