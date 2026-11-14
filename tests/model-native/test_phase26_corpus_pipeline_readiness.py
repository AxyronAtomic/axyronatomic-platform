from __future__ import annotations

import json
from pathlib import Path

from atomic_native.corpus_pipeline import PipelineConfig, build_pipeline_plan, run_corpus_pipeline
from atomic_native.data_contract import build_data_contract_report, validate_canonical_tokenizer_contract
from atomic_native.source_adapters import SourceSpec

ROOT = Path(__file__).resolve().parents[2]
CANONICAL = ROOT / "configs/training_axyron_first_real_training_v1.json"


def _write_jsonl(path: Path, rows):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n")


def _spec(source_id, domain, adapter, input_path, destination="training_pool", **flags):
    defaults = dict(
        source_name=source_id,
        authorization="record:fixture-authorization",
        version="v1",
        captured_at="2026-11-13",
        provenance_base=f"fixture://{source_id}",
        license="MIT" if domain != "cybersecurity_defensive" else "CC0-1.0",
        allow_in_training=True,
        allow_in_validation=True,
        allow_in_test=True,
        allow_in_tokenizer=True,
        allow_in_vocab_selection=True,
        allow_in_hyperparameter_tuning=True,
        notes=(),
    )
    defaults.update(flags)
    return SourceSpec(source_id=source_id, domain=domain, adapter=adapter, input_path=str(input_path), destination=destination, **defaults)


def _write_test_ingestion_authorization(tmp_path: Path, specs) -> Path:
    source_ids = sorted({spec.source_id for spec in specs})
    state = {
        "format": "axyron-source-authorization-status-v1",
        # Explicit test-only grant; production defaults remain fail-closed.
        "execution_allowed": True,
        "sources": {
            source_id: {
                "source_id": source_id,
                "investigation_completed": True,
                "legal_review_completed": True,
                "technical_review_completed": True,
                "owner_authorization": True,
                "owner_authorization_reference": "test-fixture-owner-approval",
                "owner_decision": "APPROVED",
                "snapshot_verified": True,
                "incorporation_authorized": True,
                "hard_block": False,
                "ingestion_execution_authorized": True,
                "ingestion_execution_authorization_reference": "test-fixture-ingestion-grant",
            }
            for source_id in source_ids
        },
    }
    path = tmp_path / "test-authorization-status.json"
    path.write_text(json.dumps(state, sort_keys=True), encoding="utf-8")
    return path


def _make_sources(tmp_path: Path):
    cisa_rows = []
    for i in range(12):
        cisa_rows.append({
            "id": f"cisa-{i}", "text": f"Defensive advisory record {i} for vulnerability handling and mitigation guidance.",
            "source": "CISA KEV", "license": "CC0-1.0", "provenance": f"fixture://cisa/{i}",
            "authorization": "record:cisa-fixture-auth", "domain": "cybersecurity_defensive", "group_id": f"cisa-g-{i}",
            "source_version": "2026.11.10", "capture_date": "2026-11-10",
        })
    swe_rows = []
    for i in range(12):
        swe_rows.append({
            "id": f"swe-{i}", "text": f"Software engineering example {i}: write deterministic functions and tests with clear contracts.",
            "source": "Python docs fixture", "license": "MIT", "provenance": f"fixture://swe/{i}",
            "authorization": "record:swe-fixture-auth", "domain": "software_engineering", "group_id": f"swe-g-{i}",
            "source_version": "main", "capture_date": "2026-11-13",
        })
    gsm_train_rows = []
    for i in range(12):
        gsm_train_rows.append({
            "id": f"gsm8k-train-{i}", "text": f"Problem: What is {i} + {i+1}?\nSolution: The answer is {2*i+1}. #### {2*i+1}",
            "source": "openai/gsm8k", "license": "MIT", "provenance": f"fixture://gsm8k/train/{i}",
            "authorization": "record:gsm8k-fixture-auth", "domain": "reasoning", "group_id": f"gsm-g-{i}",
            "source_version": "740312", "capture_date": "2026-11-13",
        })
    gsm_test_rows = []
    for i in range(8):
        gsm_test_rows.append({
            "id": f"gsm8k-main-test-{i}", "text": f"Problem: eval {i}\nSolution: eval answer {i}. #### {i}",
            "prompt": f"eval {i}", "completion": f"answer {i}",
            "source": "openai/gsm8k", "license": "MIT", "provenance": f"fixture://gsm8k/main/test/{i}",
            "authorization": "record:gsm8k-fixture-auth", "domain": "reasoning", "group_id": f"gsm-test-{i}",
            "source_version": "740312", "capture_date": "2026-11-13",
        })
    cisa = tmp_path / "cisa.jsonl"
    swe = tmp_path / "swe.jsonl"
    gsm_train = tmp_path / "gsm_train.jsonl"
    gsm_test = tmp_path / "gsm_test.jsonl"
    _write_jsonl(cisa, cisa_rows)
    _write_jsonl(swe, swe_rows)
    _write_jsonl(gsm_train, gsm_train_rows)
    _write_jsonl(gsm_test, gsm_test_rows)
    specs = [
        _spec("cisa-kev", "cybersecurity_defensive", "prepared_jsonl", cisa, source_name="CISA KEV", authorization="record:cisa-fixture-auth", license="CC0-1.0", version="2026.11.10"),
        _spec("python-docs-examples-fixture", "software_engineering", "prepared_jsonl", swe, source_name="Python docs", authorization="record:swe-fixture-auth", license="MIT"),
        _spec("openai-gsm8k", "reasoning", "prepared_jsonl", gsm_train, destination="train_validation_pool", source_name="openai/gsm8k", authorization="record:gsm8k-fixture-auth", license="MIT", allow_in_test=False, version="740312"),
        _spec("openai-gsm8k", "reasoning", "prepared_jsonl", gsm_test, destination="evaluation_isolated", source_name="openai/gsm8k", authorization="record:gsm8k-fixture-auth", license="MIT", allow_in_training=False, allow_in_validation=False, allow_in_test=False, allow_in_tokenizer=False, allow_in_vocab_selection=False, allow_in_hyperparameter_tuning=False, version="740312"),
    ]
    return specs


def test_canonical_config_contract_is_compatible():
    report = validate_canonical_tokenizer_contract(json.loads(CANONICAL.read_text()))
    assert report["status"] == "PASS", report
    assert report["contract"]["vocab_size"] == 8192
    assert report["contract"]["context_length"] == 512
    assert report["contract"]["max_context_length"] == 8192
    assert report["contract"]["execution_allowed"] is False


def test_pipeline_blocks_before_writing_without_execution_authorization(tmp_path):
    specs = _make_sources(tmp_path)
    out = tmp_path / "must-not-exist"
    report = run_corpus_pipeline(
        sources=specs,
        output_dir=str(out),
        config=PipelineConfig(seed=7, split_ratios=(0.8, 0.1, 0.1)),
    )
    assert report["status"] == "BLOCKED"
    assert report["execution_allowed"] is False
    assert report["mode"] == "BLOCKED_BEFORE_INGESTION"
    assert not out.exists()


def test_pipeline_plan_and_build_with_synthetic_fixtures(tmp_path):
    specs = _make_sources(tmp_path)
    cfg = PipelineConfig(seed=7, split_ratios=(0.8, 0.1, 0.1), near_dup_jaccard_threshold=1.0)
    plan = build_pipeline_plan(sources=specs, config=cfg, canonical_config_path=str(CANONICAL))
    assert plan["format"] == "axyron-corpus-pipeline-plan-v1"
    assert plan["execution_allowed"] is False
    assert len(plan["sources"]) == 4
    assert all(s["snapshot_sha256"] for s in plan["sources"])

    out = tmp_path / "out"
    auth_path = _write_test_ingestion_authorization(tmp_path, specs)
    report = run_corpus_pipeline(sources=specs, output_dir=str(out), config=cfg, canonical_config_path=str(CANONICAL), dataset_name="phase26-fixture", authorization_status_path=str(auth_path))
    assert report["format"] == "axyron-corpus-pipeline-build-report-v1"
    assert report["blockers"] == [], report
    assert report["verification"]["ok"] is True
    assert report["evaluation_isolated"]["records"] == 8
    assert report["counts"]["train"] + report["counts"]["validation"] + report["counts"]["test"] == 36
    assert report["contamination_checks"]["gsm8k_test_in_corpus_splits"] is False
    assert report["contamination_checks"]["exact_cross_split_overlap"] is False

    manifest = json.loads((out / "manifest.json").read_text())
    for split in ("train", "validation", "test"):
        path = out / manifest["splits"][split]["path"]
        with path.open() as handle:
            for line in handle:
                row = json.loads(line)
                assert "gsm8k-main-test" not in row["id"]
                assert row.get("source_version")
                assert row.get("capture_date")
    eval_path = out / manifest["evaluation_isolated"]["path"]
    eval_rows = [json.loads(line) for line in eval_path.open()]
    assert all(r["id"].startswith("gsm8k-main-test-") for r in eval_rows)

    contract = build_data_contract_report(config_path=str(CANONICAL), manifest_path=str(out / "manifest.json"))
    assert contract["canonical"]["status"] == "PASS"
    assert contract["manifest"]["status"] == "PASS", contract


def test_rejects_invalid_and_duplicates_with_rejection_log(tmp_path):
    rows = [
        {"id": "ok-1", "text": "Authorized software engineering note number one alpha.", "source": "s", "license": "MIT", "provenance": "p1", "authorization": "record:auth-1", "domain": "software_engineering", "group_id": "ga"},
        {"id": "ok-4", "text": "Authorized software engineering note number four beta.", "source": "s", "license": "MIT", "provenance": "p1b", "authorization": "record:auth-1b", "domain": "software_engineering", "group_id": "gb"},
        {"id": "ok-5", "text": "Authorized software engineering note number five gamma.", "source": "s", "license": "MIT", "provenance": "p1c", "authorization": "record:auth-1c", "domain": "software_engineering", "group_id": "gc"},
        {"id": "bad-empty", "text": "   \n  ", "source": "s", "license": "MIT", "provenance": "p2", "authorization": "record:auth-2", "domain": "software_engineering", "group_id": "gd"},
        {"id": "dup-id", "text": "Different text but duplicate id later first.", "source": "s", "license": "MIT", "provenance": "p3", "authorization": "record:auth-3", "domain": "software_engineering", "group_id": "ge"},
        {"id": "dup-id", "text": "Another text with duplicate id second.", "source": "s", "license": "MIT", "provenance": "p4", "authorization": "record:auth-4", "domain": "software_engineering", "group_id": "gf"},
        {"id": "dup-text", "text": "Authorized software engineering note number one alpha.", "source": "s", "license": "MIT", "provenance": "p5", "authorization": "record:auth-5", "domain": "software_engineering", "group_id": "gg"},
        {"id": "ok-2", "text": "Authorized cybersecurity note number two for defensive review delta.", "source": "s", "license": "MIT", "provenance": "p6", "authorization": "record:auth-6", "domain": "cybersecurity_defensive", "group_id": "gh"},
        {"id": "ok-3", "text": "Authorized reasoning note number three with deterministic content epsilon.", "source": "s", "license": "MIT", "provenance": "p7", "authorization": "record:auth-7", "domain": "reasoning", "group_id": "gi"},
    ]
    path = tmp_path / "rows.jsonl"
    _write_jsonl(path, rows)
    spec = _spec("fixture", "software_engineering", "prepared_jsonl", path, destination="training_pool", authorization="record:auth-spec")
    out = tmp_path / "out"
    auth_path = _write_test_ingestion_authorization(tmp_path, [spec])
    report = run_corpus_pipeline(sources=[spec], output_dir=str(out), config=PipelineConfig(seed=7, split_ratios=(0.6,0.2,0.2), near_dup_jaccard_threshold=1.0), authorization_status_path=str(auth_path))
    assert report["counts"]["cleaned"] >= 2
    assert report["counts"]["train"] >= 1 and report["counts"]["validation"] >= 1
    rejects = [json.loads(line) for line in (out / "rejections.jsonl").open()]
    reasons = {r["reason"] for r in rejects}
    assert "text_too_short" in reasons or "corpus_record_missing_text" in reasons or "empty" in " ".join(reasons) or any("text" in r for r in reasons)
    assert "duplicate_record_id" in reasons
    assert "duplicate_exact_text" in reasons


def test_resume_is_idempotent_without_duplicate_records(tmp_path):
    rows = []
    for i in range(20):
        rows.append({
            "id": f"r-{i}", "text": f"Deterministic resumable document {i} for pipeline continuity checks.",
            "source": "s", "license": "MIT", "provenance": f"p-{i}", "authorization": "record:auth-resume",
            "domain": "software_engineering", "group_id": f"g-{i%5}",
        })
    path = tmp_path / "rows.jsonl"
    _write_jsonl(path, rows)
    spec = _spec("fixture", "software_engineering", "prepared_jsonl", path, authorization="record:auth-resume")
    out = tmp_path / "out"
    cfg = PipelineConfig(seed=3, split_ratios=(0.8,0.1,0.1), near_dup_jaccard_threshold=1.0)
    auth_path = _write_test_ingestion_authorization(tmp_path, [spec])
    report1 = run_corpus_pipeline(sources=[spec], output_dir=str(out), config=cfg, resume=True, authorization_status_path=str(auth_path))
    counts1 = dict(report1["counts"])
    report2 = run_corpus_pipeline(sources=[spec], output_dir=str(out), config=cfg, resume=True, authorization_status_path=str(auth_path))
    assert report2["counts"] == counts1
    manifest = json.loads((out / "manifest.json").read_text())
    assert manifest["counts"]["cleaned"] == counts1["cleaned"]
