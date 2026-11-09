from __future__ import annotations
import math, random
from typing import List
from .config import AtomicModelConfig

Vector = List[float]
Matrix = List[Vector]


def zeros(r: int, c: int) -> Matrix:
    return [[0.0] * c for _ in range(r)]


def randn_matrix(r: int, c: int, scale: float) -> Matrix:
    # Box-Muller using stdlib random; deterministic via config.set_seed()
    out = zeros(r, c)
    for i in range(r):
        j = 0
        while j < c:
            u1 = max(1e-12, random.random())
            u2 = max(1e-12, random.random())
            z0 = math.sqrt(-2.0 * math.log(u1)) * math.cos(2 * math.pi * u2)
            z1 = math.sqrt(-2.0 * math.log(u1)) * math.sin(2 * math.pi * u2)
            out[i][j] = z0 * scale
            j += 1
            if j < c:
                out[i][j] = z1 * scale
                j += 1
    return out


def matvec(m: Matrix, v: Vector) -> Vector:
    return [sum(a * b for a, b in zip(row, v)) for row in m]


def add(a: Vector, b: Vector) -> Vector:
    return [x + y for x, y in zip(a, b)]


def softmax(xs: Vector) -> Vector:
    m = max(xs) if xs else 0.0
    ex = [math.exp(x - m) for x in xs]
    s = sum(ex) or 1.0
    return [x / s for x in ex]


def layer_norm(x: Vector, eps: float = 1e-5) -> Vector:
    mean = sum(x) / len(x)
    var = sum((v - mean) ** 2 for v in x) / len(x)
    inv = 1.0 / math.sqrt(var + eps)
    return [(v - mean) * inv for v in x]


def gelu(x: float) -> float:
    return 0.5 * x * (1.0 + math.tanh(math.sqrt(2.0 / math.pi) * (x + 0.044715 * (x ** 3))))


class AtomicNativeDecoder:
    """Tiny pure-Python decoder-only reference model from random initialization.
    Purpose: prove native architecture/init/checkpoint/eval contracts without pretrained weights.
    Not a production-speed trainer; training uses simple SGD on last-token logits for tiny tests.
    """

    def __init__(self, cfg: AtomicModelConfig):
        cfg.validate()
        cfg.set_seed()
        self.cfg = cfg
        scale = 0.02
        self.tok_emb = randn_matrix(cfg.vocab_size, cfg.d_model, scale)
        self.pos_emb = randn_matrix(cfg.context_length, cfg.d_model, scale)
        self.blocks = []
        for _ in range(cfg.n_layers):
            self.blocks.append({
                "wq": randn_matrix(cfg.d_model, cfg.d_model, scale),
                "wk": randn_matrix(cfg.d_model, cfg.d_model, scale),
                "wv": randn_matrix(cfg.d_model, cfg.d_model, scale),
                "wo": randn_matrix(cfg.d_model, cfg.d_model, scale),
                "w1": randn_matrix(cfg.d_ff, cfg.d_model, scale),
                "w2": randn_matrix(cfg.d_model, cfg.d_ff, scale),
            })
        self.lm_head = randn_matrix(cfg.vocab_size, cfg.d_model, scale)

    def forward_logits_last(self, ids: List[int]) -> Vector:
        ids = ids[-self.cfg.context_length :]
        xs = [add(self.tok_emb[i % self.cfg.vocab_size], self.pos_emb[p]) for p, i in enumerate(ids)]
        # Minimal causal self-attention approximation per block for reference correctness tests.
        for b in self.blocks:
            ys = []
            for t, x in enumerate(xs):
                q = matvec(b["wq"], layer_norm(x))
                ctx = [0.0] * self.cfg.d_model
                scores = []
                keys = [matvec(b["wk"], layer_norm(xs[j])) for j in range(t + 1)]
                for k in keys:
                    scores.append(sum(qi * ki for qi, ki in zip(q, k)) / math.sqrt(self.cfg.d_model))
                att = softmax(scores)
                for j, a in enumerate(att):
                    v = matvec(b["wv"], layer_norm(xs[j]))
                    ctx = [c + a * vv for c, vv in zip(ctx, v)]
                ys.append(add(x, matvec(b["wo"], ctx)))
            xs = ys
            ys = []
            for x in xs:
                h = [gelu(v) for v in matvec(b["w1"], layer_norm(x))]
                ys.append(add(x, matvec(b["w2"], h)))
            xs = ys
        return matvec(self.lm_head, layer_norm(xs[-1]))

    def loss_next_token(self, ids: List[int], target: int) -> float:
        logits = self.forward_logits_last(ids)
        probs = softmax(logits)
        return -math.log(max(1e-12, probs[target % self.cfg.vocab_size]))

    def sgd_step_last(self, ids: List[int], target: int, lr: float = 0.01) -> float:
        # Very small gradient step on lm_head row for target vs predicted distribution (reference/demo only).
        logits = self.forward_logits_last(ids)
        probs = softmax(logits)
        t = target % self.cfg.vocab_size
        x = layer_norm(add(self.tok_emb[ids[-1] % self.cfg.vocab_size], self.pos_emb[min(len(ids)-1, self.cfg.context_length-1)]))
        for i in range(self.cfg.vocab_size):
            g = probs[i] - (1.0 if i == t else 0.0)
            row = self.lm_head[i]
            for j in range(self.cfg.d_model):
                row[j] -= lr * g * x[j]
        return -math.log(max(1e-12, probs[t]))

    def state_dict(self):
        return {"config": self.cfg.__dict__, "tok_emb": self.tok_emb, "pos_emb": self.pos_emb, "blocks": self.blocks, "lm_head": self.lm_head, "native_random_init": True}

    @classmethod
    def from_state_dict(cls, state):
        cfg = AtomicModelConfig(**state["config"])
        cfg.validate()
        m = cls.__new__(cls)
        m.cfg = cfg
        m.tok_emb = state["tok_emb"]
        m.pos_emb = state["pos_emb"]
        m.blocks = state["blocks"]
        m.lm_head = state["lm_head"]
        return m
