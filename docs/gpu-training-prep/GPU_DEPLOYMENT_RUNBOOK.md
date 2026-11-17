# GPU deployment runbook — GPU.ai

**Provider:** GPU.ai only for the first AXYRON ATOMIC training.  
**Budget cap:** 25 USD total.  
**Status:** preparation only.

## Operating rules

- Do not hardcode VPS paths, IPs or ports; use portable configuration.
- Do not provision an instance, deposit funds, create paid storage or incur charges without explicit authorization.
- Do not exceed 25 USD total.
- Do not add legacy provider paths or unverified hardware profiles.
- Verify the exact GPU.ai hardware, VRAM, connection method, storage and all tariffs before planning an execution.
- Use persistent storage for manifests, tokenizer, checkpoints and evidence; verify SHA-256.
- Keep secrets outside Git and notebook outputs.
- Do not use the 108M engineering profile as the first production model.

## Preflight

1. Record repository commit and configuration hashes.
2. Verify source rights, approved snapshots, corpus manifest and split isolation.
3. Verify tokenizer hash and vocabulary compatibility.
4. Calculate the full production model memory requirement.
5. Verify GPU.ai GPU SKU, VRAM, CUDA/PyTorch compatibility and persistent volume.
6. Calculate total cost including storage and other fees; reject any estimate above 25 USD.
7. Confirm checkpoint recovery and shutdown procedure.
8. Obtain separate training authorization before launching.

A preflight PASS is not execution authorization. A CPU smoke test or simulated provider response is not GPU validation.

## Training and closeout

After authorization, run only the approved production configuration, record metrics and actual cost, checkpoint to persistent storage, verify hashes and recovery, and shut down paid resources. Evaluation and publication remain separately gated.
