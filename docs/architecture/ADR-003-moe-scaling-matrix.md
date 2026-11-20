# ADR-003: MoE scaling matrix for AXYRON ATOMIC

- **Status:** Proposed; no scale preset is changed by this ADR.
- **Date:** 2026-11-11
- **Scope:** Native decoder architecture and parameter accounting for the first 30B production target and future scale planning.
- **Decision owner:** AXYRON ATOMIC project operator.

## Context

The native implementation supports sparse Mixture-of-Experts (MoE), but the current scale presets in `training/native/atomic_native/scaling.py` are dense. A former small experimental first-training fixture has been retired and is not an active or supported production training path. Its topology must not be used as a substitute for the 30B production architecture.

The first production model target is **30B total parameters** with a 128K context objective. A future 250B scale remains a separate long-term research target, not the first model and not a measured or trained capability.

## Current implementation facts

For SwiGLU, the implementation's per-expert FFN parameter count is:

`P_ffn = 3 * d_model * d_ff`

For a MoE layer, the current exact accounting is:

- **Total FFN parameters:** `(n_routed_experts + n_shared_experts) * P_ffn`
- **Active FFN parameters per token:** `(n_activated_experts + n_shared_experts) * P_ffn`
- **Router parameters:** `n_routed_experts * d_model`, plus router bias when enabled.

The complete block count also includes attention projections and normalization. Model-level counts include token embeddings, optional learned position embeddings, final normalization, and an untied LM head when configured. RoPE contributes no learned position-embedding parameters.

These formulas describe the current implementation, where every transformer block uses the same FFN mode and, when MoE is enabled, every block receives a MoE FFN. There is currently no per-layer dense/MoE placement map.

The configuration's `parameter_count()` and `active_parameter_count()` are intended to match the instantiated PyTorch model. Preset acceptance must verify both against real module parameter totals; arithmetic estimates alone are not sufficient.

## Proposed design constraints

1. **Keep total and active parameters separate.** Future 250B planning means total model parameters unless the project operator explicitly changes that definition; it does not change the first-generation 30B target. Every preset report must show both total parameters and active parameters per token.
2. **Do not copy the first-training topology to all scales by default.** Its 4/1/top-2 configuration is a smoke-test choice, not a scaling law or validated production architecture.
3. **Make MoE placement explicit before implementation.** The current implementation applies MoE to all blocks. A future sparse-layer schedule requires a config/schema change and model implementation, not just new preset numbers.
4. **Keep expert FFN width explicit.** A preset must state whether each expert uses the same `d_ff` as a dense block or a separately defined expert width. Do not silently change the meaning of `d_ff`.
5. **Define overflow behavior before capacity is enabled.** With `moe_expert_capacity_factor > 0`, the current forward pass randomly truncates assignments above capacity and does not reroute overflow to another expert. This can remove some token-to-expert contributions. Keep capacity disabled in presets until a deliberate policy is selected and tested.
6. **Treat router losses as training regularizers.** The router auxiliary loss and z-loss coefficients must be explicit per architecture profile. Evaluation/perplexity must continue to use token-prediction loss only.
7. **Do not claim unsupported parallelism.** Tensor parallelism and pipeline parallelism are not end-to-end implemented. Preset strategy labels must not imply that those execution modes are available.
8. **Keep long context independent from parameter count.** The 125K target requires separate positional-encoding, attention-memory, data packing, and runtime evidence. It must not be inferred from a model's parameter count or RoPE configuration alone.

## Required architecture matrix before changing presets

For each scale tier, the design record must specify and justify:

| Dimension | Required value/evidence |
|---|---|
| Target | Total parameter target and active parameters per token |
| Backbone | Layer count, model width, attention heads, KV heads, norm and positional encoding |
| FFN | SwiGLU/dense or MoE; expert FFN width |
| MoE placement | Exact list or deterministic rule for MoE layers |
| Routing | Routed expert count, shared expert count, top-k, router bias |
| Capacity | Disabled or selected overflow policy, with measured drop/overflow evidence |
| Stability | Auxiliary-loss and z-loss coefficients, jitter policy, routing normalization |
| Accounting | Formula-derived total/active counts and equality with instantiated module counts |
| Compute | Estimated optimizer/gradient/activation memory, GPU topology and measured throughput |
| Validation | Unit tests, single-device correctness, distributed correctness, recovery and quality suite |

No expert counts, top-k values, layer ratios, or expert widths are assigned to the 1B–250B tiers in this ADR. Those values require an explicit architecture decision and resource analysis.

## Acceptance gates

A future preset update is acceptable only when all of the following are true:

- The matrix covers every maintained scale tier and preserves the 250B total-parameter definition.
- Config validation rejects inconsistent MoE settings and unsupported execution strategies.
- Formula-derived total and active counts match the actual instantiated model for each preset.
- Tests cover dense and MoE accounting, mixed layer placement if introduced, routing top-k, overflow semantics, and checkpoint/config round-trips.
- Resource estimates clearly separate static theoretical values, estimated activations, and measured peaks.
- Multi-GPU and multi-node claims are backed by execution evidence on the declared topology.
- Future 250B scaling remains a separate planning topic until architecture, data rights/provenance, distributed recovery, context, measured resource/throughput and operational gates are satisfied.

## Current disposition

**No scale preset is changed by this ADR.** The existing 1B–250B presets remain dense planning configurations and must not be described as the definitive MoE architecture. The former experimental first-training pipeline is retired and must not be restored as an active path. The 250B target remains future, locked, untrained, and unverified.

## Next design work

1. Produce a parameter-budget worksheet using the exact current accounting functions and clearly labelled assumptions.
2. Decide whether the target is a fully sparse MoE stack or a mixed dense/MoE layer schedule.
3. Select expert counts, top-k, shared experts, and expert widths only after comparing total/active parameter budgets and expected routing/compute costs.
4. Resolve capacity overflow semantics before enabling capacity in any scale preset.
5. Update implementation and presets only after the matrix is reviewed and internally consistent.
