import json
import os
import sys
import tempfile
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
sys.path.insert(0, os.path.join(ROOT, "training", "native"))

from atomic_native.corpus import (
    build_manifest,
    CorpusDocument,
    validate_corpus_metadata,
    verify_manifest,
)
from atomic_native.dataset import (
    assert_no_contamination,
    ingest_jsonl,
    load_jsonl_documents,
    load_split_texts,
)


def write_jsonl(path, rows):
    with open(path, "w", encoding="utf-8") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")


class NativeDatasetTests(unittest.TestCase):
    def test_ingest_authorized_jsonl_and_isolated_splits(self):
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, "docs.jsonl")
            rows = [{"id": f"doc-{i}", "text": f"authorized native document {i} " * 3} for i in range(12)]
            write_jsonl(path, rows)
            result = ingest_jsonl(
                path, os.path.join(td, "corpus"), seed=3,
                defaults={"source": "fixture", "license": "CC-BY-4.0",
                          "provenance": "fixture://record", "authorization": "record:fixture-permission"},
            )
            self.assertEqual(result["counts"]["cleaned"], 12)
            self.assertEqual(result["counts"]["train"] + result["counts"]["validation"] + result["counts"]["test"], 12)
            self.assertTrue(os.path.exists(result["manifest_path"]))
            self.assertTrue(os.path.exists(os.path.join(td, "corpus", "train.jsonl")))
            self.assertTrue(load_split_texts(result["manifest_path"], "train"))
            self.assertTrue(load_split_texts(result["manifest_path"], "validation"))
            self.assertTrue(load_split_texts(result["manifest_path"], "test"))
            with self.assertRaisesRegex(ValueError, "invalid_corpus_split"):
                load_split_texts(result["manifest_path"], "unknown")

    def test_missing_authorization_and_license_only_are_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, "bad.jsonl")
            write_jsonl(path, [{"id": "1", "text": "text", "source": "s", "license": "MIT", "provenance": "p"}])
            with self.assertRaisesRegex(ValueError, "missing_corpus_fields"):
                load_jsonl_documents(path)
            write_jsonl(path, [{"id": "1", "text": "text", "source": "s", "license": "MIT", "provenance": "p", "authorization": "MIT"}])
            with self.assertRaisesRegex(ValueError, "authorization_must_not_be_a_license_label"):
                load_jsonl_documents(path)

    def test_authorization_reference_contract_and_metadata_separation(self):
        base = {
            "id": "doc", "text": "authorized text", "source": "fixture-source",
            "license": "CC-BY-4.0", "provenance": "fixture://record",
            "authorization": "record:fixture-permission",
        }
        validate_corpus_metadata(base)
        for authorization in ("written permission", "none", "record:", "unknown:reference", "record:ab"):
            with self.subTest(authorization=authorization):
                record = dict(base, authorization=authorization)
                with self.assertRaises(ValueError):
                    validate_corpus_metadata(record)
        for field, value, error in (
            ("source", "record:fixture-permission", "authorization_must_not_repeat_source"),
            ("provenance", "record:fixture-permission", "authorization_must_not_repeat_provenance"),
        ):
            with self.subTest(field=field):
                record = dict(base)
                record[field] = value
                with self.assertRaisesRegex(ValueError, error):
                    validate_corpus_metadata(record)
        with self.assertRaisesRegex(ValueError, "license_and_source_must_be_distinct"):
            validate_corpus_metadata(dict(base, source="CC-BY-4.0"))
        with self.assertRaisesRegex(ValueError, "license_and_provenance_must_be_distinct"):
            validate_corpus_metadata(dict(base, provenance="CC-BY-4.0"))
        with self.assertRaisesRegex(ValueError, "source_and_provenance_must_be_distinct"):
            validate_corpus_metadata(dict(base, provenance="fixture-source"))

    def test_duplicate_ids_and_texts_are_handled(self):
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, "docs.jsonl")
            rows = [
                {"id": "a", "text": "same authorized text", "source": "s", "license": "MIT", "provenance": "p", "authorization": "record:fixture-permission"},
                {"id": "b", "text": "same authorized text", "source": "s", "license": "MIT", "provenance": "p", "authorization": "record:fixture-permission"},
                {"id": "c", "text": "different authorized text", "source": "s", "license": "MIT", "provenance": "p", "authorization": "record:fixture-permission"},
            ]
            write_jsonl(path, rows)
            result = ingest_jsonl(path, os.path.join(td, "corpus"))
            self.assertEqual(result["counts"]["cleaned"], 2)
            rows.append({"id": "a", "text": "another text", "source": "s", "license": "MIT", "provenance": "p", "authorization": "record:fixture-permission"})
            write_jsonl(path, rows)
            with self.assertRaisesRegex(ValueError, "duplicate_corpus_document_id"):
                ingest_jsonl(path, os.path.join(td, "corpus2"))

    def test_invalid_jsonl_and_contamination_are_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            path = os.path.join(td, "bad.jsonl")
            with open(path, "w", encoding="utf-8") as handle:
                handle.write("{not-json}\n")
            with self.assertRaisesRegex(ValueError, "invalid_jsonl_line"):
                load_jsonl_documents(path)
        docs = [CorpusDocument(str(i), f"authorized document {i}", "s", "MIT", "p", "record:fixture-permission") for i in range(6)]
        manifest = build_manifest(docs, seed=2)
        verify_manifest(manifest)
        tampered = json.loads(json.dumps(manifest))
        tampered["validation"][0]["text"] = tampered["train"][0]["text"]
        with self.assertRaises(ValueError):
            assert_no_contamination(tampered)


if __name__ == "__main__":
    unittest.main()
