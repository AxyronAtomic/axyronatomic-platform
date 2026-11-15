"""Production incremental ByteBPE merge learner.

The live corpus is represented by compact linked-list arrays. Pair occurrence
postings are updated only at boundaries affected by each merge, avoiding a
full-corpus recount for every vocabulary entry. Pair candidates are processed
in corpus order to preserve deterministic, non-overlapping merge semantics.
"""
from __future__ import annotations

import heapq
from array import array


# vocab_size is capped at 1,000,000, so each token ID fits in 20 bits.
# A packed integer avoids allocating a two-element tuple for every pair key.
_PAIR_BITS = 20
_PAIR_MASK = (1 << _PAIR_BITS) - 1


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
    alive = bytearray()
    # Intrusive doubly-linked postings: each live edge position belongs to
    # exactly one pair, avoiding a Python set entry per corpus position.
    posting_previous = array("i")
    posting_following = array("i")
    # pair -> [head node, tail node, occurrence count]
    pair_positions = {}
    remaining = max_tokens

    def add_posting(pair, node):
        entry = pair_positions.get(pair)
        if entry is None:
            pair_positions[pair] = [node, node, 1]
            posting_previous[node] = -1
            posting_following[node] = -1
            return
        tail = entry[1]
        posting_previous[node] = tail
        posting_following[node] = -1
        posting_following[tail] = node
        entry[1] = node
        entry[2] += 1

    def remove_posting(pair, node):
        entry = pair_positions.get(pair)
        if entry is None:
            return False
        before = posting_previous[node]
        after = posting_following[node]
        if before >= 0:
            posting_following[before] = after
        else:
            entry[0] = after
        if after >= 0:
            posting_previous[after] = before
        else:
            entry[1] = before
        posting_previous[node] = -1
        posting_following[node] = -1
        entry[2] -= 1
        if entry[2] == 0:
            pair_positions.pop(pair, None)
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
        for offset, byte in enumerate(raw):
            node = len(values)
            values.append(byte)
            previous.append(node - 1 if offset else -1)
            following.append(node + 1 if offset + 1 < len(raw) else -1)
            alive.append(1)
            posting_previous.append(-1)
            posting_following.append(-1)
            if offset:
                add_posting(_pair_key(raw[offset - 1], byte), node - 1)
        if remaining == 0:
            break

    merges = []
    if not values:
        return merges

    # Heap entries are invalidated by per-pair versions. Pair bytes provide the
    # exact same deterministic tie-break ordering as V2.
    versions = {}
    heap = []

    def publish(pair):
        positions = pair_positions.get(pair)
        version = versions.get(pair, 0) + 1
        versions[pair] = version
        count = positions[2] if positions else 0
        if count >= 2:
            left, right = pair >> _PAIR_BITS, pair & _PAIR_MASK
            heapq.heappush(
                heap,
                (-count, token_bytes[left], token_bytes[right], left, right, version),
            )

    for pair in pair_positions:
        publish(pair)

    merge_budget = vocab_size - 256 - len(special_tokens)
    while len(merges) < merge_budget:
        best = None
        while heap:
            neg_count, _, _, left_id, right_id, version = heapq.heappop(heap)
            pair = _pair_key(left_id, right_id)
            positions = pair_positions.get(pair)
            if versions.get(pair) == version and positions and positions[2] == -neg_count:
                best = pair
                break
        if best is None:
            break

        left_id, right_id = best >> _PAIR_BITS, best & _PAIR_MASK
        merged_bytes = token_bytes[left_id] + token_bytes[right_id]
        new_id = token_ids.get(merged_bytes)
        if new_id is None:
            new_id = len(token_bytes)
            token_bytes.append(merged_bytes)
            token_ids[merged_bytes] = new_id
        merges.append((token_bytes[left_id], token_bytes[right_id]))

        # Snapshot candidate positions in corpus order, exactly matching the
        # left-to-right non-overlapping merge pass used by V2.
        posting = pair_positions.get(best)
        candidates = array("i")
        if posting is not None:
            candidate = posting[0]
            while candidate >= 0:
                candidates.append(candidate)
                candidate = posting_following[candidate]
        # New/updated edges can be inserted into a posting after older edges;
        # sort the snapshot by original node index to preserve V2 left-to-right
        # non-overlapping semantics. The postings themselves remain compact.
        candidates = sorted(candidates)
        touched = set()

        def remove_edge(node):
            if node < 0 or not alive[node]:
                return
            right = following[node]
            if right < 0 or not alive[right]:
                return
            pair = _pair_key(values[node], values[right])
            if remove_posting(pair, node):
                touched.add(pair)

        def add_edge(node):
            if node < 0 or not alive[node]:
                return
            right = following[node]
            if right < 0 or not alive[right]:
                return
            pair = _pair_key(values[node], values[right])
            add_posting(pair, node)
            touched.add(pair)

        for node in candidates:
            if not alive[node] or values[node] != left_id:
                continue
            right = following[node]
            if right < 0 or not alive[right] or values[right] != right_id:
                continue

            before = previous[node]
            after = following[right]

            # Remove the three old local edges before changing links.
            remove_edge(before)
            remove_edge(node)
            remove_edge(right)

            values[node] = new_id
            following[node] = after
            if after >= 0:
                previous[after] = node
            alive[right] = 0
            previous[right] = -1
            following[right] = -1

            # Add the at-most-two new boundary edges.
            add_edge(before)
            add_edge(node)

        # Publish each changed pair once per merge, not once per node.
        for pair in touched:
            publish(pair)

    return merges
