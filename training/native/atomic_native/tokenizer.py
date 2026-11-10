from __future__ import annotations

import json
import os
from collections import Counter
from .config import stable_json, sha256_text


class ByteBPETokenizer:
    """Deterministic byte-level BPE trained only on supplied text."""
    FORMAT = "atomic-byte-bpe-v1"

    def __init__(self, merges=None):
        self.merges = [tuple(pair) for pair in (merges or [])]
        self._ranks = {pair: i for i, pair in enumerate(self.merges)}
        self.vocab = {bytes([i]): i for i in range(256)}
        for left, right in self.merges:
            token = left + right
            if token not in self.vocab:
                self.vocab[token] = len(self.vocab)
        self._id_to_token = {value: token for token, value in self.vocab.items()}

    @classmethod
    def train(cls, texts, vocab_size=512):
        if vocab_size < 256:
            raise ValueError("vocab_size_must_be_at_least_256")
        sequences = [[bytes([b]) for b in text.encode("utf-8")] for text in texts if text]
        merges = []
        for _ in range(vocab_size - 256):
            counts = Counter()
            for sequence in sequences:
                counts.update(zip(sequence, sequence[1:]))
            if not counts:
                break
            pair, frequency = min(counts.items(), key=lambda item: (-item[1], item[0]))
            if frequency < 2:
                break
            merges.append(pair)
            merged = pair[0] + pair[1]
            updated = []
            for sequence in sequences:
                output = []
                i = 0
                while i < len(sequence):
                    if i + 1 < len(sequence) and (sequence[i], sequence[i + 1]) == pair:
                        output.append(merged)
                        i += 2
                    else:
                        output.append(sequence[i])
                        i += 1
                updated.append(output)
            sequences = updated
        return cls(merges)

    def encode(self, text):
        sequence = [bytes([b]) for b in text.encode("utf-8")]
        while len(sequence) > 1:
            candidates = [(self._ranks[(sequence[i], sequence[i + 1])], i)
                          for i in range(len(sequence) - 1)
                          if (sequence[i], sequence[i + 1]) in self._ranks]
            if not candidates:
                break
            _, index = min(candidates)
            sequence[index:index + 2] = [sequence[index] + sequence[index + 1]]
        return [self.vocab[token] for token in sequence]

    def decode(self, ids):
        raw = b"".join(self._id_to_token[int(token_id)] for token_id in ids)
        return raw.decode("utf-8", errors="replace")

    def __len__(self):
        return len(self.vocab)

    def hash(self):
        payload = {"format": self.FORMAT, "merges": [[a.hex(), b.hex()] for a, b in self.merges]}
        return sha256_text(stable_json(payload))

    def save(self, path):
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        payload = {"format": self.FORMAT, "merges": [[a.hex(), b.hex()] for a, b in self.merges],
                   "tokenizer_hash": self.hash()}
        with open(path, "w", encoding="utf-8") as stream:
            json.dump(payload, stream, sort_keys=True)
        return self.hash()

    @classmethod
    def load(cls, path):
        with open(path, "r", encoding="utf-8") as stream:
            payload = json.load(stream)
        if payload.get("format") != cls.FORMAT:
            raise ValueError("unsupported_tokenizer_format")
        tokenizer = cls([(bytes.fromhex(a), bytes.fromhex(b)) for a, b in payload["merges"]])
        if payload.get("tokenizer_hash") != tokenizer.hash():
            raise ValueError("tokenizer_hash_mismatch")
        return tokenizer
