from __future__ import annotations

import hashlib
import json
import os
from collections import Counter
from .config import stable_json, sha256_text


class ByteBPETokenizer:
    """Tokenizer trained only from supplied text; IDs 0..255 are raw UTF-8 bytes.

    Merge rules are learned deterministically from the provided corpus. No remote
    vocabulary, pretrained tokenizer, or model asset is loaded.
    """
    FORMAT = "atomic-byte-bpe-v1"

    def __init__(self, merges=None):
        self.merges = [tuple(x) for x in (merges or [])]
        self._ranks = {pair: i for i, pair in enumerate(self.merges)}
        self.vocab = {bytes([i]): i for i in range(256)}
        for pair in self.merges:
            token = pair[0] + pair[1]
            if token not in self.vocab:
                self.vocab[token] = len(self.vocab)
        self._id_to_token = {v: k for k, v in self.vocab.items()}

    @classmethod
    def train(cls, texts, vocab_size=512):
        if vocab_size < 256:
            raise ValueError("vocab_size_must_be_at_least_256")
        sequences = [[bytes([b]) for b in text.encode("utf-8")] for text in texts if text]
        merges = []
        target = vocab_size - 256
        for _ in range(target):
            counts = Counter()
            for seq in sequences:
                counts.update(zip(seq, seq[1:]))
            if not counts:
                break
            # Stable tie-break makes tokenizer artifacts reproducible.
            pair, freq = min(counts.items(), key=lambda item: (-item[1], item[0]))
            if freq < 2:
                break
            merges.append((bytes([pair[0]]) if isinstance(pair[0], int) else pair[0],
                           bytes([pair[1]]) if isinstance(pair[1], int) else pair[1]))
            merged = merges[-1][0] + merges[-1][1]
            next_sequences = []
            for seq in sequences:
                out = []
                i = 0
                while i < len(seq):
                    if i + 1 < len(seq) and (seq[i], seq[i + 1]) == pair:
                        out.append(merged)
                        i += 2
                    else:
                        out.append(seq[i])
                        i += 1
                next_sequences.append(out)
            sequences = next_sequences
        return cls(merges)

    def encode(self, text):
        seq = [bytes([b]) for b in text.encode("utf-8")]
        while len(seq) > 1:
            candidates = [(self._ranks[(seq[i], seq[i+1])], i)
                          for i in range(len(seq)-1)
                          if (seq[i], seq[i+1]) in self._ranks]
            if not candidates:
                break
            _, idx = min(candidates)
            seq[idx:idx+2] = [seq[idx] + seq[idx+1]]
        return [self.vocab[token] for token in seq]

    def decode(self, ids):
        raw = b"".join(self._id_to_token[int(i)] for i in ids)
        return raw.decode("utf-8", errors="replace")

    def __len__(self):\n        return len(self.vocab)\n\n    def hash(self):
        payload = {"format": self.FORMAT, "merges": [[a.hex(), b.hex()] for a,b in self.merges]}
        return sha256_text(stable_json(payload))

    def save(self, path):
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        payload = {"format": self.FORMAT,
                   "merges": [[a.hex(), b.hex()] for a,b in self.merges],
                   "tokenizer_hash": self.hash()}
        with open(path, "w", encoding="utf-8") as f:
            json.dump(payload, f, sort_keys=True)
        return self.hash()

    @classmethod
    def load(cls, path):
        with open(path, "r", encoding="utf-8") as f:
            payload = json.load(f)
        if payload.get("format") != cls.FORMAT:
            raise ValueError("unsupported_tokenizer_format")
        tok = cls([(bytes.fromhex(a), bytes.fromhex(b)) for a,b in payload["merges"]])
        if payload.get("tokenizer_hash") != tok.hash():
            raise ValueError("tokenizer_hash_mismatch")
        return tok
