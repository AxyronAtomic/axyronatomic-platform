from __future__ import annotations

from array import array

import heapq
import json
import os
from collections import Counter, defaultdict
from atomic_native.config import stable_json, sha256_text


class ByteBPETokenizer:
    """Deterministic byte-level BPE trained only on supplied text.

    The merge learner is incremental: pair counts and pair positions are
    maintained as tokens are merged, so training does not rescan the whole
    corpus for every merge. Special tokens are opt-in; old artifacts without
    them keep their original hash and token ids.
    """
    FORMAT = "atomic-byte-bpe-v1"
    SPECIAL_TOKEN_CONTRACT = {
        "bos": "<|bos|>",
        "eos": "<|eos|>",
        "pad": "<|pad|>",
        "document_separator": "\n\n",
        "default": "no special ids unless special_tokens is passed to train()/load()",
    }

    def __init__(self, merges=None, special_tokens=()):
        self.merges = [tuple(pair) for pair in (merges or [])]
        self.special_tokens = tuple(special_tokens)
        if len(set(self.special_tokens)) != len(self.special_tokens):
            raise ValueError("special_tokens_must_be_unique")
        if any(not isinstance(name, str) or not name for name in self.special_tokens):
            raise ValueError("special_tokens_must_be_non_empty_strings")
        self.vocab = {bytes([i]): i for i in range(256)}
        self._pair_merge = {}
        self._merge_rank = {}
        for rank, (left, right) in enumerate(self.merges):
            left_id = self.vocab[left]
            right_id = self.vocab[right]
            token = left + right
            if token not in self.vocab:
                self.vocab[token] = len(self.vocab)
            new_id = self.vocab[token]
            self._pair_merge[(left_id, right_id)] = new_id
            self._merge_rank[(left_id, right_id)] = rank
        self._id_to_token = {value: token for token, value in self.vocab.items()}
        self._special_ids = {
            name: len(self.vocab) + index for index, name in enumerate(self.special_tokens)
        }
        self._id_to_special = {value: name for name, value in self._special_ids.items()}

    @classmethod
    def train(cls, texts, vocab_size=512, special_tokens=(), max_tokens=None):
        if not isinstance(vocab_size, int) or isinstance(vocab_size, bool) or not 256 <= vocab_size <= 1_000_000:
            raise ValueError("vocab_size_must_be_between_256_and_1000000")
        if max_tokens is not None and (
            not isinstance(max_tokens, int) or isinstance(max_tokens, bool) or max_tokens < 1
        ):
            raise ValueError("max_tokens_must_be_positive_integer_or_none")
        if isinstance(texts, (str, bytes)):
            raise ValueError("texts_must_be_a_sequence_of_strings")
        try:
            text_iterator = iter(texts)
        except TypeError as exc:
            raise ValueError("texts_must_be_a_sequence_of_strings") from exc
        special_tokens = tuple(special_tokens)
        if len(set(special_tokens)) != len(special_tokens):
            raise ValueError("special_tokens_must_be_unique")
        if any(not isinstance(name, str) or not name for name in special_tokens):
            raise ValueError("special_tokens_must_be_non_empty_strings")
        if 256 + len(special_tokens) > vocab_size:
            raise ValueError("vocab_size_too_small_for_special_tokens")
        merge_budget = vocab_size - 256 - len(special_tokens)

        token_bytes = [bytes([i]) for i in range(256)]
        token_ids = {token: index for index, token in enumerate(token_bytes)}
        values = array("i")
        previous = array("i")
        following = array("i")
        alive = bytearray()
        pair_counts: Counter = Counter()
        pair_nodes: dict[tuple[int, int], set[int]] = defaultdict(set)
        remaining = max_tokens

        while remaining is None or remaining > 0:
            try:
                text = next(text_iterator)
            except StopIteration:
                break
            if not isinstance(text, str):
                raise ValueError("tokenizer_training_texts_must_be_strings")
            if not text:
                continue
            ids = list(text.encode("utf-8"))
            if remaining is not None:
                ids = ids[:remaining]
                remaining -= len(ids)
            start = len(values)
            for offset, byte in enumerate(ids):
                node = len(values)
                values.append(byte)
                previous.append(node - 1 if offset else -1)
                following.append(node + 1 if offset + 1 < len(ids) else -1)
                alive.append(1)
            for node in range(start, len(values) - 1):
                pair = (values[node], values[node + 1])
                pair_counts[pair] += 1
                pair_nodes[pair].add(node)

        heap: list[tuple] = []

        def push(pair: tuple[int, int]) -> None:
            count = pair_counts.get(pair, 0)
            if count:
                heapq.heappush(
                    heap,
                    (-count, token_bytes[pair[0]], token_bytes[pair[1]], pair[0], pair[1]),
                )

        for pair in list(pair_counts):
            push(pair)

        def decrement(pair: tuple[int, int], node: int) -> None:
            count = pair_counts.get(pair, 0) - 1
            if count <= 0:
                pair_counts.pop(pair, None)
            else:
                pair_counts[pair] = count
                push(pair)
            nodes = pair_nodes.get(pair)
            if nodes is not None:
                nodes.discard(node)
                if not nodes:
                    pair_nodes.pop(pair, None)

        def increment(pair: tuple[int, int], node: int) -> None:
            pair_counts[pair] += 1
            pair_nodes[pair].add(node)
            push(pair)

        merges: list[tuple[bytes, bytes]] = []
        while heap and len(merges) < merge_budget:
            negative_count, left_bytes, right_bytes, left_id, right_id = heapq.heappop(heap)
            pair = (left_id, right_id)
            if pair_counts.get(pair, 0) != -negative_count or -negative_count < 2:
                continue
            merged_bytes = left_bytes + right_bytes
            if merged_bytes in token_ids:
                new_id = token_ids[merged_bytes]
            else:
                new_id = len(token_bytes)
                token_bytes.append(merged_bytes)
                token_ids[merged_bytes] = new_id
            merges.append((left_bytes, right_bytes))
            for node in sorted(list(pair_nodes.get(pair, ()))):
                if not alive[node] or values[node] != left_id:
                    continue
                right = following[node]
                if right == -1 or not alive[right] or values[right] != right_id:
                    continue
                before = previous[node]
                after = following[right]
                if before != -1:
                    decrement((values[before], left_id), before)
                decrement((left_id, right_id), node)
                if after != -1:
                    decrement((right_id, values[after]), right)
                values[node] = new_id
                following[node] = after
                if after != -1:
                    previous[after] = node
                alive[right] = 0
                if before != -1:
                    increment((values[before], new_id), before)
                if after != -1:
                    increment((new_id, values[after]), node)
        return cls(merges, special_tokens=special_tokens)

    def encode(self, text):
        if not isinstance(text, str):
            raise ValueError("encode_input_must_be_string")
        values = [self.vocab[bytes([byte])] for byte in text.encode("utf-8")]
        if len(values) < 2:
            return values
        previous = [index - 1 for index in range(len(values))]
        following = [index + 1 if index + 1 < len(values) else -1 for index in range(len(values))]
        alive = [True] * len(values)
        heap: list[tuple] = []

        def push_pair(node: int) -> None:
            right = following[node]
            if right == -1 or not alive[node] or not alive[right]:
                return
            rank = self._merge_rank.get((values[node], values[right]))
            if rank is not None:
                heapq.heappush(heap, (rank, node, values[node], values[right]))

        for node in range(len(values) - 1):
            push_pair(node)
        while heap:
            _, node, left_id, right_id = heapq.heappop(heap)
            if not alive[node] or values[node] != left_id:
                continue
            right = following[node]
            if right == -1 or not alive[right] or values[right] != right_id:
                continue
            merged = self._pair_merge[(left_id, right_id)]
            values[node] = merged
            following[node] = following[right]
            if following[node] != -1:
                previous[following[node]] = node
            alive[right] = False
            if previous[node] != -1:
                push_pair(previous[node])
            push_pair(node)
        result = []
        node = 0
        while node != -1:
            if alive[node]:
                result.append(values[node])
                node = following[node]
            else:
                node = following[node]
        return result

    def encode_with_special(self, text, *, add_bos=False, add_eos=False):
        ids = self.encode(text)
        if add_bos:
            ids.insert(0, self.bos_id)
        if add_eos:
            ids.append(self.eos_id)
        return ids

    def decode(self, ids, *, skip_special_tokens=False):
        pieces = []
        for token_id in ids:
            if not isinstance(token_id, int) or isinstance(token_id, bool):
                raise ValueError("decode_ids_must_be_integers")
            if token_id in self._id_to_special:
                if not skip_special_tokens:
                    name = self._id_to_special[token_id]
                    display = self.SPECIAL_TOKEN_CONTRACT.get(name, name)
                    pieces.append(display.encode("utf-8"))
                continue
            token = self._id_to_token.get(token_id)
            if token is None:
                raise ValueError(f"unknown_token_id:{token_id}")
            pieces.append(token)
        raw = b"".join(pieces)
        return raw.decode("utf-8", errors="replace")

    def __len__(self):
        return len(self.vocab) + len(self.special_tokens)

    @property
    def vocab_size(self):
        return len(self)

    @property
    def bos_id(self):
        if "bos" not in self._special_ids:
            raise ValueError("bos_token_not_configured")
        return self._special_ids["bos"]

    @property
    def eos_id(self):
        if "eos" not in self._special_ids:
            raise ValueError("eos_token_not_configured")
        return self._special_ids["eos"]

    @property
    def pad_id(self):
        if "pad" not in self._special_ids:
            raise ValueError("pad_token_not_configured")
        return self._special_ids["pad"]

    def token_bytes(self, token_id):
        if token_id not in self._id_to_token:
            raise ValueError(f"unknown_token_id:{token_id}")
        return self._id_to_token[token_id]

    def hash(self):
        payload = {"format": self.FORMAT, "merges": [[a.hex(), b.hex()] for a, b in self.merges]}
        if self.special_tokens:
            payload["special_tokens"] = list(self.special_tokens)
        return sha256_text(stable_json(payload))

    def save(self, path):
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        payload = {"format": self.FORMAT, "vocab_size": len(self),
                   "merges": [[a.hex(), b.hex()] for a, b in self.merges],
                   "tokenizer_hash": self.hash()}
        if self.special_tokens:
            payload["special_tokens"] = list(self.special_tokens)
        with open(path, "w", encoding="utf-8") as stream:
            json.dump(payload, stream, sort_keys=True)
        return self.hash()

    @classmethod
    def load(cls, path):
        with open(path, "r", encoding="utf-8") as stream:
            payload = json.load(stream)
        if payload.get("format") != cls.FORMAT:
            raise ValueError("unsupported_tokenizer_format")
        tokenizer = cls(
            [(bytes.fromhex(a), bytes.fromhex(b)) for a, b in payload["merges"]],
            special_tokens=tuple(payload.get("special_tokens") or ()),
        )
        if payload.get("tokenizer_hash") != tokenizer.hash():
            raise ValueError("tokenizer_hash_mismatch")
        if payload.get("vocab_size") != len(tokenizer):
            raise ValueError("tokenizer_vocab_size_mismatch")
        return tokenizer

    def stats(self, texts):
        documents = tokens = octets = 0
        exact = True
        for text in texts:
            if not isinstance(text, str):
                raise ValueError("tokenizer_stats_texts_must_be_strings")
            identifiers = self.encode(text)
            documents += 1
            tokens += len(identifiers)
            octets += len(text.encode("utf-8"))
            exact = exact and self.decode(identifiers) == text
        return {
            "documents": documents,
            "tokens": tokens,
            "utf8_bytes": octets,
            "tokens_per_byte": tokens / octets if octets else 0.0,
            "roundtrip_exact": exact,
        }
