"""Production incremental ByteBPE merge learner.

The live corpus is represented by compact linked-list arrays. Pair occurrence
postings are updated only at boundaries affected by each merge, avoiding a
full-corpus recount for every vocabulary entry. Pair candidates are processed
in corpus order to preserve deterministic, non-overlapping merge semantics.

Pair metadata lives in typed arrays indexed by a compact pair slot instead of
one Python list per pair. Candidate snapshots use ``array('i')`` rather than
lists of Python integers. The posting append order keeps every pair's
occurrences in ascending node order, so snapshots are normally consumed
without sorting; an explicit ordering flag keeps a safe fallback.
"""
from __future__ import annotations

import heapq
from array import array


# vocab_size is capped at 1,000,000, so each token ID fits in 20 bits.
# A packed integer avoids allocating a two-element tuple for every pair key.
_PAIR_BITS = 20
_PAIR_MASK = (1 << _PAIR_BITS) - 1
_MAX_NODES = (1 << 31) - 1
_NEGATIVE_ONE = array("i", [-1])


def _pair_key(left: int, right: int) -> int:
    return (left << _PAIR_BITS) | right


def learn_merges_incremental(texts, *, vocab_size=512, special_tokens=(), max_tokens=None):
    """Learn deterministic V2-compatible BPE merges from a one-shot iterable."""
    if not isinstance(vocab_size, int) or isinstance(vocab_size, bool) or not 256 <= vocab_size <= 1_000_000:
        raise ValueError("vocab_size_must_be_between_256_and_1000000")
    if max_tokens is not None and (
        not isinstance(max_tokens, int) or isinstance(max_tokens, bool) or max_tokens < 1
    ):
        raise ValueError("max_tokens_must_be_positive_integer_or_none")
    if isinstance(texts, (str, bytes)):
        raise ValueError("texts_must_be_a_sequence_of_strings")
    try:
        iterator = iter(texts)
    except TypeError as exc:
        raise ValueError("texts_must_be_a_sequence_of_strings") from exc

    special_tokens = tuple(special_tokens)
    if len(set(special_tokens)) != len(special_tokens):
        raise ValueError("special_tokens_must_be_unique")
    if any(not isinstance(name, str) or not name for name in special_tokens):
        raise ValueError("special_tokens_must_be_non_empty_strings")
    if 256 + len(special_tokens) > vocab_size:
        raise ValueError("vocab_size_too_small_for_special_tokens")

    token_bytes = [bytes((i,)) for i in range(256)]
    token_ids = {token: i for i, token in enumerate(token_bytes)}
    values = array("i")
    previous = array("i")
    following = array("i")
    # Intrusive doubly-linked postings: each live edge position belongs to
    # exactly one pair, avoiding a Python set entry per corpus position.
    posting_previous = array("i")
    posting_following = array("i")
    # pair -> compact slot; per-slot key, head, tail, count, version, order.
    pair_index = {}
    pair_keys = array("q")
    pair_head = array("i")
    pair_tail = array("i")
    pair_count = array("i")
    pair_version = array("i")
    pair_mark = array("i")
    pair_ordered = bytearray()
    touched_slots = []
    epoch = 0
    remaining = max_tokens

    def add_posting(
        pair,
        node,
        pair_index=pair_index,
        pair_keys=pair_keys,
        pair_head=pair_head,
        pair_tail=pair_tail,
        pair_count=pair_count,
        pair_version=pair_version,
        pair_mark=pair_mark,
        pair_ordered=pair_ordered,
        posting_previous=posting_previous,
        posting_following=posting_following,
        touched_slots=touched_slots,
    ):
        slot = pair_index.get(pair)
        if slot is None:
            slot = len(pair_head)
            pair_index[pair] = slot
            pair_keys.append(pair)
            pair_head.append(node)
            pair_tail.append(node)
            pair_count.append(1)
            pair_version.append(0)
            pair_mark.append(0)
            pair_ordered.append(1)
            posting_previous[node] = -1
            posting_following[node] = -1
        elif pair_tail[slot] < 0:
            pair_head[slot] = node
            pair_tail[slot] = node
            pair_count[slot] = 1
            pair_ordered[slot] = 1
            posting_previous[node] = -1
            posting_following[node] = -1
        else:
            tail = pair_tail[slot]
            if node < tail:
                pair_ordered[slot] = 0
            posting_previous[node] = tail
            posting_following[node] = -1
            posting_following[tail] = node
            pair_tail[slot] = node
            pair_count[slot] += 1
        if pair_mark[slot] != epoch:
            pair_mark[slot] = epoch
            touched_slots.append(slot)

    def remove_posting(
        pair,
        node,
        pair_index=pair_index,
        pair_head=pair_head,
        pair_tail=pair_tail,
        pair_count=pair_count,
        pair_mark=pair_mark,
        pair_ordered=pair_ordered,
        posting_previous=posting_previous,
        posting_following=posting_following,
        touched_slots=touched_slots,
    ):
        slot = pair_index.get(pair)
        if slot is None:
            return False
        before = posting_previous[node]
        after = posting_following[node]
        if before >= 0:
            posting_following[before] = after
        else:
            pair_head[slot] = after
        if after >= 0:
            posting_previous[after] = before
        else:
            pair_tail[slot] = before
        posting_previous[node] = -1
        posting_following[node] = -1
        count = pair_count[slot] - 1
        pair_count[slot] = count
        if count == 0:
            pair_head[slot] = -1
            pair_tail[slot] = -1
            pair_ordered[slot] = 1
        if pair_mark[slot] != epoch:
            pair_mark[slot] = epoch
            touched_slots.append(slot)
        return True

    # Compact linked-list nodes. Each document starts and ends independently.
    for text in iterator:
        if not isinstance(text, str):
            raise ValueError("tokenizer_training_texts_must_be_strings")
        if not text:
            continue
        raw = text.encode("utf-8")
        if remaining is not None:
            raw = raw[:remaining]
            remaining -= len(raw)
        if not raw:
            if remaining == 0:
                break
            continue
        start = len(values)
        length = len(raw)
        if start + length > _MAX_NODES:
            raise ValueError("tokenizer_corpus_exceeds_int32_node_capacity")
        values.extend(raw)
        previous.append(-1)
        if length > 1:
            previous.extend(range(start, start + length - 1))
        following.extend(range(start + 1, start + length))
        following.append(-1)
        posting_previous.extend(_NEGATIVE_ONE * length)
        posting_following.extend(_NEGATIVE_ONE * length)
        view = memoryview(raw)
        left_byte = view[0]
        node = start
        for offset in range(1, length):
            byte = view[offset]
            add_posting((left_byte << _PAIR_BITS) | byte, node)
            left_byte = byte
            node += 1
        if remaining == 0:
            break

    merges = []
    if not values:
        return merges

    heap = []

    def publish_slot(
        slot,
        pair_keys=pair_keys,
        pair_version=pair_version,
        pair_count=pair_count,
        token_bytes=token_bytes,
        heap=heap,
    ):
        version = pair_version[slot] + 1
        pair_version[slot] = version
        count = pair_count[slot]
        if count >= 2:
            pair = pair_keys[slot]
            left = pair >> _PAIR_BITS
            right = pair & _PAIR_MASK
            heapq.heappush(
                heap,
                (-count, token_bytes[left], token_bytes[right], left, right, slot, version),
            )

    for slot in range(len(pair_head)):
        publish_slot(slot)

    merge_budget = vocab_size - 256 - len(special_tokens)
    while len(merges) < merge_budget:
        if len(heap) > (len(pair_head) << 2) + 4096:
            fresh = []
            for slot in range(len(pair_head)):
                count = pair_count[slot]
                if count < 2:
                    continue
                version = pair_version[slot] + 1
                pair_version[slot] = version
                pair = pair_keys[slot]
                left = pair >> _PAIR_BITS
                right = pair & _PAIR_MASK
                fresh.append(
                    (-count, token_bytes[left], token_bytes[right], left, right, slot, version)
                )
            heap[:] = fresh
            heapq.heapify(heap)

        best = -1
        best_slot = -1
        while heap:
            neg_count, _, _, left_id, right_id, slot, version = heapq.heappop(heap)
            if (
                pair_version[slot] == version
                and pair_count[slot] == -neg_count
                and -neg_count >= 2
            ):
                best = (left_id << _PAIR_BITS) | right_id
                best_slot = slot
                break
        if best < 0:
            break

        left_id = best >> _PAIR_BITS
        right_id = best & _PAIR_MASK
        merged_bytes = token_bytes[left_id] + token_bytes[right_id]
        new_id = token_ids.get(merged_bytes)
        if new_id is None:
            new_id = len(token_bytes)
            token_bytes.append(merged_bytes)
            token_ids[merged_bytes] = new_id
        merges.append((token_bytes[left_id], token_bytes[right_id]))

        candidates = array("i")
        candidate = pair_head[best_slot]
        while candidate >= 0:
            candidates.append(candidate)
            candidate = posting_following[candidate]
        if not pair_ordered[best_slot] and len(candidates) > 1:
            candidates = array("i", sorted(candidates.tolist()))

        epoch += 1
        touched_slots.clear()

        for node in candidates:
            if values[node] < 0 or values[node] != left_id:
                continue
            right = following[node]
            if right < 0 or values[right] < 0 or values[right] != right_id:
                continue

            before = previous[node]
            after = following[right]

            if before >= 0:
                remove_posting((values[before] << _PAIR_BITS) | left_id, before)
            remove_posting(best, node)
            if after >= 0:
                remove_posting((right_id << _PAIR_BITS) | values[after], right)

            values[node] = new_id
            following[node] = after
            if after >= 0:
                previous[after] = node
            values[right] = -1
            previous[right] = -1
            following[right] = -1

            if before >= 0:
                add_posting((values[before] << _PAIR_BITS) | new_id, before)
            if after >= 0:
                add_posting((new_id << _PAIR_BITS) | values[after], node)

        for slot in touched_slots:
            publish_slot(slot)

    return merges
