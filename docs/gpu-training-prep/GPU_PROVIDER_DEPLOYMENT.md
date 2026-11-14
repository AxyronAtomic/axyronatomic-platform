# GPU Provider Deployment — GPU.ai only

**Current provider:** GPU.ai exclusively.  
**Budget ceiling:** 25 USD total.  
**Status:** preparation and adapter review only; no instance, payment or training is implied.

## Provider boundary

The native provider layer is GPU.ai-only. Its planning helpers must not call provider APIs, read secret values, provision resources or generate cost. Provider identifiers and configuration must reject all non-GPU.ai providers for the first training.

Before operational integration, verify from GPU.ai directly:
- account access and supported GPU catalog;
- exact GPU model, VRAM and availability;
- supported connection method (console, SSH or API);
- persistent volume behavior, capacity, retention and price;
- compute tariff, billing granularity, deposits and additional charges;
- CUDA, driver, PyTorch and precision compatibility.

Do not infer these properties from another provider's documentation or old notes.

## Hardware and model feasibility

All resource figures from the native estimator are planning estimates until measured on the exact GPU.ai hardware. Compute the complete memory footprint, including weights, gradients, optimizer states, activations, sequence length, batch, checkpointing and runtime overhead.

The historical 108,040,704-parameter first_training_moe profile is an engineering reference only. It is not the first production model and must not be substituted for it. The 250B/125K architecture is a long-term target and is not yet validated.

If the approved production model cannot fit the verified GPU.ai offer and the total 25 USD budget, stop and report the blocker. Do not silently shrink the model, change providers or exceed the budget.

## Execution sequence

1. Complete corpus, rights, tokenizer, architecture and manifest preparation.
2. Verify GPU.ai access, catalog, storage and current total cost.
3. Run a non-spending technical preflight where possible.
4. Record evidence and confirm the full estimate is within 25 USD.
5. Obtain separate explicit training authorization.
6. Execute only the approved configuration; record metrics, hashes, checkpoint lineage and actual cost.
7. Obtain separate evaluation authorization before production evaluation.
8. Obtain separate publication authorization before any Hugging Face upload.

## Security

Never commit provider tokens, SSH private keys, Hugging Face tokens or payment credentials. Keep training inputs and checkpoints in verified persistent storage, not ephemeral scratch alone.
