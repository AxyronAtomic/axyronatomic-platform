"""Long-context architecture support and honest verification harness.

What is implemented:

* RoPE with linear and NTK-aware dynamic scaling (in ``torch_model``);
* declared context capacity separate from the training sequence length;
* incremental KV cache whose logits are checked against the full forward pass;
* a progressive probe that attempts real forward passes at 8K/16K/32K/64K/125K
  and records per-length state, time and (on CUDA) measured peak memory.

What is *not* claimed: passing a forward pass proves the architecture can execute
at that length on that hardware. It does not prove that a random-initialized
model can retrieve information or stay coherent over 125K tokens. Capability
evaluation requires a trained model and independent benchmarks, and is reported
as NOT_EVALUATED / NOT_VERIFIABLE here.
"""
from __future__ import annotations

import time
from dataclasses import dataclass, asdict

try:
    import torch
except ImportError as exc:  # pragma: no cover
    raise ImportError("PyTorch is required for long-context probes") from exc

PROGRESSIVE_CONTEXTS = (8_192, 16_384, 32_768, 65_536, 125_000)
TARGET_CONTEXT = 125_000


def progressive_lengths(target: int = TARGET_CONTEXT, start: int = 8_192) -> list[int]:
    if target < start:
        raise ValueError("target_context_must_be_at_least_start")
    lengths = []
    value = start
    while value < target:
        lengths.append(value)
        value *= 2
    lengths.append(target)
    return lengths


def rope_attention_span_warning(context_length: int) -> str | None:
    if context_length >= 32_768:
        return (
            "quadratic attention memory dominates; a verified efficient-attention kernel "
            "(or distributed sequence parallelism) is required before claiming feasibility"
        )
    if context_length >= 8_192:
        return "attention memory grows quadratically; measure real peak memory before scaling"
    return None


@dataclass
class ContextProbeResult:
    context_length: int
    state: str
    seconds: float | None = None
    peak_memory_gib: float | None = None
    error: str | None = None
    capability_evaluated: bool = False
    note: str = ""

    def to_dict(self) -> dict:
        return asdict(self)


def _peak_memory_gib(device: str) -> float | None:
    if device.startswith("cuda") and torch.cuda.is_available():
        return float(torch.cuda.max_memory_allocated()) / (1024 ** 3)
    return None


def _context_exceeds(model, length: int) -> bool:
    configured = getattr(getattr(model, "config", None), "effective_max_context_length", None)
    return configured is not None and length > configured


def probe_context_lengths(model, *, lengths: list[int] | None = None, device: str = "cpu",
                          cpu_max_length: int = 8_192, allow_partial_tokens: bool = False) -> dict:
    """Attempt a real forward pass at each context length.

    On CPU, lengths above ``cpu_max_length`` are recorded as
    NOT_VERIFIABLE_ON_CPU instead of pretending to run them.
    """
    lengths = lengths or progressive_lengths()
    device = str(device)
    if device.startswith("cuda") and torch.cuda.is_available():
        torch.cuda.reset_peak_memory_stats()
    results: list[ContextProbeResult] = []
    vocab_size = int(model.config.vocab_size)
    was_training = model.training
    model.eval()
    try:
        for length in lengths:
            if not isinstance(length, int) or isinstance(length, bool) or length < 1:
                results.append(ContextProbeResult(length, "INVALID_LENGTH"))
                continue
            if _context_exceeds(model, length):
                results.append(ContextProbeResult(
                    length, "EXCEEDS_CONFIGURED_MAX",
                    note=f"configured max={model.config.effective_max_context_length}",
                ))
                continue
            if not device.startswith("cuda") and length > cpu_max_length:
                results.append(ContextProbeResult(
                    length, "NOT_VERIFIABLE_ON_CPU",
                    note=f"cpu probe limited to {cpu_max_length} tokens to avoid exhausting host memory",
                ))
                continue
            try:
                torch.manual_seed(1234)
                if length <= 1_000_000:
                    ids = torch.randint(0, vocab_size, (1, length), dtype=torch.long, device=device)
                else:
                    raise ValueError("context_too_large_for_probe")
                started = time.time()
                with torch.no_grad():
                    logits, _ = model(ids)
                elapsed = time.time() - started
                if not torch.isfinite(logits[:, -1, :]).all().item():
                    results.append(ContextProbeResult(length, "NON_FINITE_OUTPUT", seconds=elapsed))
                    continue
                results.append(ContextProbeResult(
                    length, "VERIFIED_FORWARD", seconds=elapsed,
                    peak_memory_gib=_peak_memory_gib(device),
                    note="architecture executed a forward pass; model capability not evaluated",
                ))
            except torch.cuda.OutOfMemoryError as exc:
                results.append(ContextProbeResult(length, "CUDA_OOM", error=str(exc)[:500]))
                if torch.cuda.is_available():
                    torch.cuda.empty_cache()
            except (RuntimeError, ValueError) as exc:
                text = str(exc)
                state = "OOM_OR_RESOURCE_LIMIT" if "out of memory" in text.lower() or "memory" in text.lower() else "ERROR"
                results.append(ContextProbeResult(length, state, error=text[:500]))
    finally:
        model.train(was_training)
    verified = [r.context_length for r in results if r.state == "VERIFIED_FORWARD"]
    return {
        "format": "atomic-long-context-probe-v1",
        "device": device,
        "configured_max_context_length": getattr(model.config, "effective_max_context_length", None),
        "position_encoding": getattr(model.config, "position_encoding", None),
        "rope_scaling_type": getattr(model.config, "rope_scaling_type", None),
        "results": [r.to_dict() for r in results],
        "max_verified_forward_length": max(verified) if verified else None,
        "capability_evaluated": False,
        "capability_claim": "NOT_EVALUATED",
        "disclaimer": (
            "VERIFIED_FORWARD means the architecture executed on this hardware. It is not evidence "
            "of long-context quality, retrieval or coherence; those require a trained model and a "
            "held-out long-context benchmark."
        ),
        "warning": rope_attention_span_warning(max(verified) if verified else 0),
    }


def kv_cache_equivalence(model, input_ids) -> dict:
    """Verify cached decoding matches the full forward pass (real correctness check)."""
    if input_ids.ndim != 2 or input_ids.shape[1] < 2:
        raise ValueError("kv_cache_input_must_have_at_least_two_tokens")
    was_training = model.training
    model.eval()
    try:
        with torch.no_grad():
            context_length = input_ids.shape[1]
            full_logits, _ = model(input_ids)
            prefill_logits, cache = model.forward_with_cache(
                input_ids[:, :-1], use_cache=True, rope_context_length=context_length,
            )
            next_logits, _ = model.forward_with_cache(
                input_ids[:, -1:], past_key_values=cache, use_cache=True,
                rope_context_length=context_length,
            )
        # Prefill logits for the last prefilled token must match the full pass at the same position.
        prefill_delta = float((prefill_logits[:, -1, :] - full_logits[:, -2, :]).abs().max().item())
        next_delta = float((next_logits[:, -1, :] - full_logits[:, -1, :]).abs().max().item())
        tolerance = 1e-4
        return {
            "format": "atomic-kv-cache-equivalence-v1",
            "prefill_max_abs_delta": prefill_delta,
            "next_token_max_abs_delta": next_delta,
            "tolerance": tolerance,
            "verified": prefill_delta <= tolerance and next_delta <= tolerance,
        }
    finally:
        model.train(was_training)


def passkey_retrieval_harness(model, tokenizer, *, context_length: int, device: str = "cpu",
                              seed: int = 7) -> dict:
    """Build a passkey-retrieval example and score it.

    With a randomly initialized model the expected result is failure; the harness
    exists so a trained checkpoint can be measured later. It never reports a
    capability claim for an untrained model.
    """
    if context_length < 64:
        raise ValueError("passkey_context_too_short")
    if context_length > model.config.effective_max_context_length:
        raise ValueError("passkey_context_exceeds_model_max")
    key = f"KEY-{seed}-{context_length}"
    filler = "the archive records routine entries and neutral observations. "
    prompt = (
        f"{filler * max(1, context_length // 20)}The secret key is {key}. "
        f"{filler * max(1, context_length // 20)}Question: what is the secret key? Answer: "
    )
    ids = tokenizer.encode(prompt)
    if len(ids) > context_length:
        ids = ids[:context_length]
    tensor = torch.tensor(ids, dtype=torch.long, device=device).unsqueeze(0)
    was_training = model.training
    model.eval()
    try:
        with torch.no_grad():
            output = model.generate(tensor, max_new_tokens=16, temperature=1.0, top_k=1)
        text = tokenizer.decode(output[0].tolist())
    finally:
        model.train(was_training)
    return {
        "format": "atomic-passkey-harness-v1",
        "context_length": len(ids),
        "key": key,
        "prediction_tail": text[-200:],
        "retrieval_success": key in text,
        "capability_claim": "NOT_CLAIMED_RANDOM_INITIALIZATION",
        "note": "A failure on a random-init model is expected and is not a benchmark result.",
    }
