"""Local inference for native AXYRON ATOMIC 2 checkpoints."""

from __future__ import annotations

try:
    import torch
except ImportError as exc:  # pragma: no cover
    raise ImportError("PyTorch is required: install training/native/requirements-optional.txt") from exc

from .config import AtomicModelConfig
from .torch_model import AtomicTorchDecoder
from .torch_train import read_training_checkpoint, resolve_device


def load_inference_checkpoint(path, tokenizer, device="cpu"):
    record = read_training_checkpoint(path)
    payload = record["payload"]
    if payload.get("tokenizer_hash") != tokenizer.hash():
        raise ValueError("inference_tokenizer_hash_mismatch")
    config = AtomicModelConfig.from_dict(payload["config"])
    resolved = resolve_device(device)
    model = AtomicTorchDecoder(config).to(resolved)
    model.load_state_dict(payload["model_state"])
    model.eval()
    return model, {
        "checkpoint_sha256": record["checkpoint_sha256"],
        "integrity_verified": record["integrity_verified"],
        "authenticity_verified": record["authenticity_verified"],
        "corpus_verified": record.get("corpus_verified", False),
        "training": record.get("training", {}),
        "step": int(payload["step"]),
        "config_hash": config.config_hash(),
        "tokenizer_hash": payload["tokenizer_hash"],
        "corpus_hash": payload["corpus_hash"],
        "device": resolved,
    }


@torch.no_grad()
def generate_text(model, tokenizer, prompt, *, max_new_tokens=32, temperature=1.0,
                  top_k=None, top_p=None, device=None, seed=None, eos_token_id=None):
    if not isinstance(prompt, str) or not prompt:
        raise ValueError("prompt_must_be_nonempty_string")
    resolved = resolve_device(device or str(next(model.parameters()).device))
    ids = tokenizer.encode(prompt)
    if not ids:
        raise ValueError("prompt_tokenization_empty")
    context = ids[-model.config.context_length:]
    input_ids = torch.tensor([context], dtype=torch.long, device=resolved)
    rng_state = torch.random.get_rng_state()
    try:
        if seed is not None:
            if not isinstance(seed, int) or isinstance(seed, bool) or seed < 0:
                raise ValueError("invalid_inference_seed")
            torch.manual_seed(seed)
        output = model.generate(input_ids, max_new_tokens=max_new_tokens,
                                temperature=temperature, top_k=top_k, top_p=top_p,
                                eos_token_id=eos_token_id)
    finally:
        torch.random.set_rng_state(rng_state)
    generated = output[0, len(context):].tolist()
    return {
        "prompt": prompt,
        "text": tokenizer.decode(generated),
        "generated_tokens": generated,
        "prompt_tokens": len(context),
        "max_new_tokens": max_new_tokens,
        "temperature": float(temperature),
        "top_k": top_k,
        "top_p": top_p,
    }
