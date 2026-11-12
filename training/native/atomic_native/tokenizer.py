from __future__ import annotations

from array import array

import heapq
import json
import mmap
import os
import struct
import tempfile
from collections import Counter
from .config import stable_json, sha256_text


class ByteBPETokenizer:
    """Deterministic byte-level BPE trained only on supplied text.

    Training stores per-position corpus state (values/previous/following/alive)
    in memory-mapped temporary files and recomputes pair counts by deterministic
    scans per merge. This avoids retaining per-token Python objects and pair
    occurrence postings in process RAM; RAM is bounded by fixed working buffers
    and OS page cache behavior, while temporary disk usage grows with ingested
    training corpus bytes. Special tokens are opt-in; old artifacts without
    them keep their original hash and token ids.
    """
    _INGEST_CHUNK_BYTES = 65536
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
        tmpdir = tempfile.mkdtemp(prefix="atomic-bpe-train-")
        paths = {
            "values": os.path.join(tmpdir, "values.i32"),
            "previous": os.path.join(tmpdir, "previous.i32"),
            "following": os.path.join(tmpdir, "following.i32"),
            "alive": os.path.join(tmpdir, "alive.u8"),
            "document_end": os.path.join(tmpdir, "document_end.u8"),
        }
        files = {}
        mmaps = {}
        values_mv = previous_mv = following_mv = alive_mv = document_end_mv = None
        try:
            remaining = max_tokens
            total = 0
            chunk = cls._INGEST_CHUNK_BYTES
            for key in ("values", "previous", "following", "alive", "document_end"):
                files[key] = open(paths[key], "w+b")
            buf_v = array("i")
            buf_p = array("i")
            buf_f = array("i")
            buf_a = bytearray()
            buf_end = bytearray()
            def flush_bufs():
                if not buf_v:
                    return
                files["values"].write(buf_v.tobytes())
                files["previous"].write(buf_p.tobytes())
                files["following"].write(buf_f.tobytes())
                files["alive"].write(buf_a)
                files["document_end"].write(buf_end)
                buf_v[:] = array("i")
                buf_p[:] = array("i")
                buf_f[:] = array("i")
                del buf_a[:]
                del buf_end[:]
            while remaining is None or remaining > 0:
                try:
                    text = next(text_iterator)
                except StopIteration:
                    break
                if not isinstance(text, str):
                    raise ValueError("tokenizer_training_texts_must_be_strings")
                if not text:
                    continue
                raw = text.encode("utf-8")
                if remaining is not None:
                    raw = raw[:remaining]
                    remaining -= len(raw)
                last_node = -1
                for byte in raw:
                    node = total
                    buf_v.append(byte)
                    buf_p.append(node - 1)
                    buf_f.append(node + 1)
                    buf_a.append(1)
                    buf_end.append(0)
                    last_node = node
                    total += 1
                    if len(buf_v) >= chunk:
                        files["values"].write(buf_v.tobytes())
                        files["previous"].write(buf_p.tobytes())
                        files["following"].write(buf_f.tobytes())
                        files["alive"].write(buf_a)
                        files["document_end"].write(buf_end)
                        buf_v = array("i"); buf_p = array("i"); buf_f = array("i")
                        buf_a = bytearray(); buf_end = bytearray()
                if last_node >= 0:
                    buffer_start = total - len(buf_end)
                    if last_node >= buffer_start:
                        buf_end[last_node - buffer_start] = 1
                    else:
                        files["document_end"].seek(last_node)
                        files["document_end"].write(b"\x01")
                        files["document_end"].seek(0, os.SEEK_END)
            if buf_v:
                files["values"].write(buf_v.tobytes())
                files["previous"].write(buf_p.tobytes())
                files["following"].write(buf_f.tobytes())
                files["alive"].write(buf_a)
                files["document_end"].write(buf_end)
            if total > 0:
                files["following"].flush()
                files["following"].seek((total - 1) * 4)
                files["following"].write(struct.pack("<i", -1))
            for key in files:
                files[key].flush()

            if total == 0:
                return cls([], special_tokens=special_tokens)

            for key, itemsize in (("values", 4), ("previous", 4), ("following", 4), ("alive", 1), ("document_end", 1)):
                mmaps[key] = mmap.mmap(files[key].fileno(), total * itemsize, access=mmap.ACCESS_WRITE)
            values_mv = memoryview(mmaps["values"]).cast("i")
            previous_mv = memoryview(mmaps["previous"]).cast("i")
            following_mv = memoryview(mmaps["following"]).cast("i")
            alive_mv = memoryview(mmaps["alive"]).cast("B")
            document_end_mv = memoryview(mmaps["document_end"]).cast("B")

            merges = []
            for _ in range(merge_budget):
                pair_counts = Counter()
                node = 0
                while node != -1 and not alive_mv[node]:
                    node = following_mv[node]
                head = node
                while node != -1:
                    nxt = following_mv[node]
                    if nxt != -1 and alive_mv[nxt] and not document_end_mv[node]:
                        pair_counts[(values_mv[node], values_mv[nxt])] += 1
                        node = nxt
                    else:
                        node = nxt
                if not pair_counts:
                    break
                best_key = None
                best_pair = None
                for pair, count in pair_counts.items():
                    if count < 2:
                        continue
                    li, ri = pair
                    key = (-count, token_bytes[li], token_bytes[ri], li, ri)
                    if best_key is None or key < best_key:
                        best_key = key
                        best_pair = pair
                if best_pair is None:
                    break
                left_id, right_id = best_pair
                merged_bytes = token_bytes[left_id] + token_bytes[right_id]
                if merged_bytes in token_ids:
                    new_id = token_ids[merged_bytes]
                else:
                    new_id = len(token_bytes)
                    token_bytes.append(merged_bytes)
                    token_ids[merged_bytes] = new_id
                merges.append((token_bytes[left_id], token_bytes[right_id]))
                node = head
                while node != -1:
                    if not alive_mv[node]:
                        node = following_mv[node]
                        continue
                    right = following_mv[node]
                    if right == -1 or not alive_mv[right] or document_end_mv[node]:
                        node = right
                        continue
                    if values_mv[node] == left_id and values_mv[right] == right_id:
                        after = following_mv[right]
                        values_mv[node] = new_id
                        document_end_mv[node] = document_end_mv[right]
                        document_end_mv[right] = 0
                        following_mv[node] = after
                        if after != -1:
                            previous_mv[after] = node
                        alive_mv[right] = 0
                        node = after
                    else:
                        node = right
            return cls(merges, special_tokens=special_tokens)
        finally:
            for mv in (values_mv, previous_mv, following_mv, alive_mv, document_end_mv):
                try:
                    if mv is not None:
                        mv.release()
                except Exception:
                    pass
            for mm in mmaps.values():
                try:
                    mm.close()
                except Exception:
                    pass
            for fh in files.values():
                try:
                    fh.close()
                except Exception:
                    pass
            for path in paths.values():
                try:
                    os.unlink(path)
                except FileNotFoundError:
                    pass
            try:
                os.rmdir(tmpdir)
            except OSError:
                pass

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
        directory = os.path.dirname(os.path.abspath(path)) or "."
        os.makedirs(directory, exist_ok=True)
        payload = {"format": self.FORMAT, "vocab_size": len(self),
                   "merges": [[a.hex(), b.hex()] for a, b in self.merges],
                   "tokenizer_hash": self.hash()}
        if self.special_tokens:
            payload["special_tokens"] = list(self.special_tokens)

        descriptor, temporary = tempfile.mkstemp(
            prefix=".atomic-tokenizer-", suffix=".tmp", dir=directory,
        )
        try:
            with os.fdopen(descriptor, "w", encoding="utf-8") as stream:
                json.dump(payload, stream, sort_keys=True)
                stream.write("\\n")
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary, path)
            try:
                directory_fd = os.open(directory, os.O_RDONLY)
                try:
                    os.fsync(directory_fd)
                finally:
                    os.close(directory_fd)
            except OSError:
                # Directory fsync is unavailable on some supported platforms.
                pass
        except Exception:
            try:
                os.unlink(temporary)
            except FileNotFoundError:
                pass
            raise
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
