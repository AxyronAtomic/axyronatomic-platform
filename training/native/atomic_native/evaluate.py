from __future__ import annotations
import math


def perplexity(model, tokenizer, texts):
    nll = 0.0; count = 0
    for t in texts:
        ids = tokenizer.encode(t)
        for i in range(1, min(len(ids), model.cfg.context_length)):
            nll += model.loss_next_token(ids[:i], ids[i])
            count += 1
    return math.exp(nll / max(1, count))


def compare_checkpoints(a_metrics: dict, b_metrics: dict):
    a = float(a_metrics.get("loss", 1e9))
    b = float(b_metrics.get("loss", 1e9))
    return {"a_loss": a, "b_loss": b, "delta_b_minus_a": b - a, "regression": b > a}
