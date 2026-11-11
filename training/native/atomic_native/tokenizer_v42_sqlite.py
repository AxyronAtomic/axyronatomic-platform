"""Isolated SQLite-backed BPE merge learner prototype.

This module is deliberately not wired into ByteBPETokenizer.train. SQLite is
the canonical state store; V2 remains the semantic oracle and V4.1 the stable
bounded-Python-memory path.
"""
from __future__ import annotations

import os
import sqlite3
import tempfile


def learn_merges_sqlite(texts, *, vocab_size=512, special_tokens=(), max_tokens=None,
                        cache_kib=8192, fault_hook=None, verify_each_merge=False):
    """Return V2-compatible merges using a temporary SQLite node/posting index.

    The iterable is consumed once. Candidate pairs are streamed from SQLite;
    occurrence postings remain in the temporary database. This is not a claim
    of constant total memory or production readiness.
    """
    if not isinstance(vocab_size, int) or isinstance(vocab_size, bool) or not 256 <= vocab_size <= 1_000_000:
        raise ValueError("vocab_size_must_be_between_256_and_1000000")
    if max_tokens is not None and (
        not isinstance(max_tokens, int) or isinstance(max_tokens, bool) or max_tokens < 1
    ):
        raise ValueError("max_tokens_must_be_positive_integer_or_none")
    if not isinstance(cache_kib, int) or isinstance(cache_kib, bool) or cache_kib < 1:
        raise ValueError("cache_kib_must_be_positive_integer")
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

    token_bytes = [bytes([i]) for i in range(256)]
    token_ids = {token: i for i, token in enumerate(token_bytes)}
    merges = []
    tmp = tempfile.mkdtemp(prefix="atomic-bpe-v42-")
    db_path = os.path.join(tmp, "index.sqlite3")
    connection = None
    try:
        connection = sqlite3.connect(db_path)
        connection.execute("PRAGMA journal_mode=DELETE")
        # Disposable scratch DB: transactions still roll back Python-level failures; durable fsync is unnecessary.
        connection.execute("PRAGMA synchronous=OFF")
        connection.execute("PRAGMA temp_store=FILE")
        connection.execute(f"PRAGMA cache_size=-{max(1, int(cache_kib))}")
        connection.executescript("""
            CREATE TABLE nodes(
                node INTEGER PRIMARY KEY, value INTEGER NOT NULL,
                previous INTEGER NOT NULL, following INTEGER NOT NULL,
                alive INTEGER NOT NULL CHECK(alive IN (0,1))
            );
            CREATE TABLE postings(
                left_id INTEGER NOT NULL, right_id INTEGER NOT NULL,
                node INTEGER NOT NULL, PRIMARY KEY(left_id,right_id,node)
            );
            CREATE TEMP TABLE merge_work(node INTEGER PRIMARY KEY);
            CREATE TEMP TABLE rebuilt_postings(
                left_id INTEGER NOT NULL, right_id INTEGER NOT NULL,
                frequency INTEGER NOT NULL, PRIMARY KEY(left_id,right_id)
            );
        """)
        remaining = max_tokens
        next_node = 0
        with connection:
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
                rows = []
                postings = []
                for offset, byte in enumerate(raw):
                    node = next_node
                    previous = node - 1 if offset else -1
                    following = node + 1 if offset + 1 < len(raw) else -1
                    rows.append((node, byte, previous, following, 1))
                    if offset:
                        postings.append((raw[offset - 1], byte, node - 1))
                    next_node += 1
                    if len(rows) >= 4096:
                        connection.executemany("INSERT INTO nodes VALUES(?,?,?,?,?)", rows)
                        connection.executemany("INSERT INTO postings VALUES(?,?,?)", postings)
                        rows.clear()
                        postings.clear()
                if rows:
                    connection.executemany("INSERT INTO nodes VALUES(?,?,?,?,?)", rows)
                if postings:
                    connection.executemany("INSERT INTO postings VALUES(?,?,?)", postings)
                # The first node of each document has no predecessor. The last
                # node's following link is already -1, preventing cross-doc pairs.
                if remaining == 0:
                    break

        def assert_index_consistent():
            # Reconstruct and compare inside SQLite; avoid Python Counter/dict
            # allocations proportional to distinct live pairs.
            connection.execute("DELETE FROM rebuilt_postings")
            connection.execute(
                "INSERT INTO rebuilt_postings(left_id,right_id,frequency) "
                "SELECT left_node.value,right_node.value,COUNT(*) "
                "FROM nodes AS left_node "
                "JOIN nodes AS right_node ON right_node.node=left_node.following "
                "WHERE left_node.alive=1 AND right_node.alive=1 "
                "AND left_node.following>=0 "
                "GROUP BY left_node.value,right_node.value"
            )
            missing = connection.execute(
                "SELECT 1 FROM ("
                "SELECT left_id,right_id,frequency FROM rebuilt_postings "
                "EXCEPT "
                "SELECT left_id,right_id,COUNT(*) FROM postings GROUP BY left_id,right_id"
                ") LIMIT 1"
            ).fetchone()
            unexpected = connection.execute(
                "SELECT 1 FROM ("
                "SELECT left_id,right_id,COUNT(*) FROM postings GROUP BY left_id,right_id "
                "EXCEPT "
                "SELECT left_id,right_id,frequency FROM rebuilt_postings"
                ") LIMIT 1"
            ).fetchone()
            if missing or unexpected:
                raise RuntimeError("sqlite_postings_reconstruction_mismatch")

            broken_forward = connection.execute(
                "SELECT COUNT(*) FROM nodes AS left_node "
                "LEFT JOIN nodes AS right_node ON right_node.node=left_node.following "
                "WHERE left_node.alive=1 AND left_node.following>=0 "
                "AND (right_node.node IS NULL OR right_node.alive!=1 "
                "OR right_node.previous!=left_node.node)"
            ).fetchone()[0]
            broken_backward = connection.execute(
                "SELECT COUNT(*) FROM nodes AS right_node "
                "LEFT JOIN nodes AS left_node ON left_node.node=right_node.previous "
                "WHERE right_node.alive=1 AND right_node.previous>=0 "
                "AND (left_node.node IS NULL OR left_node.alive!=1 "
                "OR left_node.following!=right_node.node)"
            ).fetchone()[0]
            if broken_forward or broken_backward:
                raise RuntimeError("sqlite_node_links_reconstruction_mismatch")

        merge_budget = vocab_size - 256 - len(special_tokens)
        while len(merges) < merge_budget:
            # Stream grouped rows and retain only the winning pair.
            # Python memory no longer grows with the number of distinct pairs.
            best = None
            best_key = None
            for left, right, frequency in connection.execute(
                "SELECT left_id,right_id,COUNT(*) FROM postings "
                "GROUP BY left_id,right_id HAVING COUNT(*)>=2"
            ):
                candidate = (int(frequency), int(left), int(right))
                candidate_key = (
                    -candidate[0], token_bytes[candidate[1]],
                    token_bytes[candidate[2]], candidate[1], candidate[2]
                )
                if best_key is None or candidate_key < best_key:
                    best = candidate
                    best_key = candidate_key
            if best is None:
                break
            count, left_id, right_id = best
            merged_bytes = token_bytes[left_id] + token_bytes[right_id]
            new_id = token_ids.get(merged_bytes)
            if new_id is None:
                new_id = len(token_bytes)
                token_bytes.append(merged_bytes)
                token_ids[merged_bytes] = new_id
            merges.append((token_bytes[left_id], token_bytes[right_id]))

            with connection:
                connection.execute("DELETE FROM merge_work")
                connection.execute(
                    "INSERT INTO merge_work(node) "
                    "SELECT node FROM postings WHERE left_id=? AND right_id=? ORDER BY node",
                    (left_id, right_id),
                )
                cursor = connection.execute("SELECT node FROM merge_work ORDER BY node")
                for (node,) in cursor:
                    current = connection.execute(
                        "SELECT value,previous,following,alive FROM nodes WHERE node=?",
                        (node,),
                    ).fetchone()
                    if current is None:
                        continue
                    value, before, right, alive = current
                    if not alive or value != left_id or right < 0:
                        continue
                    right_row = connection.execute(
                        "SELECT value,following,alive FROM nodes WHERE node=?", (right,)
                    ).fetchone()
                    if right_row is None:
                        continue
                    right_value, after, right_alive = right_row
                    if not right_alive or right_value != right_id:
                        continue
                    if before >= 0:
                        before_value = connection.execute(
                            "SELECT value FROM nodes WHERE node=?", (before,)
                        ).fetchone()[0]
                        connection.execute(
                            "DELETE FROM postings WHERE left_id=? AND right_id=? AND node=?",
                            (before_value, left_id, before),
                        )
                    connection.execute(
                        "DELETE FROM postings WHERE left_id=? AND right_id=? AND node=?",
                        (left_id, right_id, node),
                    )
                    after_value = None
                    if after >= 0:
                        after_value = connection.execute(
                            "SELECT value FROM nodes WHERE node=?", (after,)
                        ).fetchone()[0]
                        connection.execute(
                            "DELETE FROM postings WHERE left_id=? AND right_id=? AND node=?",
                            (right_id, after_value, right),
                        )
                    connection.execute(
                        "UPDATE nodes SET value=?,following=? WHERE node=?",
                        (new_id, after, node),
                    )
                    connection.execute(
                        "UPDATE nodes SET alive=0 WHERE node=?", (right,)
                    )
                    if after >= 0:
                        connection.execute(
                            "UPDATE nodes SET previous=? WHERE node=?", (node, after)
                        )
                    if before >= 0:
                        connection.execute(
                            "INSERT OR IGNORE INTO postings VALUES(?,?,?)",
                            (before_value, new_id, before),
                        )
                    if after >= 0:
                        after_value = connection.execute(
                            "SELECT value FROM nodes WHERE node=?", (after,)
                        ).fetchone()[0]
                        connection.execute(
                            "INSERT OR IGNORE INTO postings VALUES(?,?,?)",
                            (new_id, after_value, node),
                        )
                    if fault_hook is not None:
                        fault_hook("after_node_merge", len(merges), node)
            if verify_each_merge:
                assert_index_consistent()

        # Always perform one independent final reconstruction.
        assert_index_consistent()
        return merges
    finally:
        if connection is not None:
            connection.close()
        try:
            os.unlink(db_path)
        except FileNotFoundError:
            pass
        try:
            os.rmdir(tmp)
        except OSError:
            pass
