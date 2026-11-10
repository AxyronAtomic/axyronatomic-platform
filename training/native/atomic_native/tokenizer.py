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
        if not isinstance(vocab_size, int) or isinstance(vocab_size, bool) or not 256 <= vocab_size <= 1_000_000:
            raise ValueError("vocab_size_must_be_between_256_and_1000000")
        if not isinstance(texts, (list, tuple)):
            raise ValueError("texts_must_be_a_sequence")
        for text in texts:
            if not isinstance(text, str):
                raise ValueError("tokenizer_training_texts_must_be_strings")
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
        if not isinstance(text, str):
            raise ValueError("encode_input_must_be_string")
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
        pieces = []
        for token_id in ids:
            if not isinstance(token_id, int) or isinstance(token_id, bool):
                raise ValueError("decode_ids_must_be_integers")
            token = self._id_to_token.get(token_id)
            if token is None:
                raise ValueError(f"unknown_token_id:{token_id}")
            pieces.append(token)
        raw = b"".join(pieces)
        return raw.decode("utf-8", errors="replace")

    def __len__(self):
        return len(self.vocab)

    @property
    def vocab_size(self):
        return len(self.vocab)

    def token_bytes(self, token_id):
        if token_id not in self._id_to_token:
            raise ValueError(f"unknown_token_id:{token_id}")
        return self._id_to_token[token_id]

    def hash(self):
        payload = {"format": self.FORMAT, "merges": [[a.hex(), b.hex()] for a, b in self.merges]}
        return sha256_text(stable_json(payload))

    def save(self, path):
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        payload = {"format": self.FORMAT, "vocab_size": len(self.vocab),
                   "merges": [[a.hex(), b.hex()] for a, b in self.merges],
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
        if payload.get("vocab_size") != len(tokenizer):
            raise ValueError("tokenizer_vocab_size_mismatch")
        return tokenizer
