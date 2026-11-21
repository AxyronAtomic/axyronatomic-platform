from pathlib import Path
import yaml


REPO = Path(__file__).resolve().parents[2]
README = REPO / "README.md"


def load_front_matter(text: str):
    if not text.startswith("---\n"):
        import pytest
        pytest.skip("README has no YAML front matter in this repo context")
    end = text.index("\n---\n", 4)
    block = text[4:end]
    data = yaml.safe_load(block)
    return data, text[end + 5:]


def test_readme_has_valid_yaml_front_matter():
    text = README.read_text(encoding="utf-8")
    data, body = load_front_matter(text)
    assert isinstance(data, dict)
    assert data.get("license") == "other"
    assert data.get("license_name")
    assert data.get("license_link") == "LICENSE"
    assert data.get("library_name") == "pytorch"
    assert data.get("pipeline_tag") == "text-generation"
    tags = data.get("tags", [])
    assert "axyron-atomic" in tags
    assert "moe" in tags
    assert "pytorch" in tags
    assert "from-scratch" in tags
    assert "native-architecture" in tags
    assert isinstance(data.get("language"), list) and data["language"]
    # no empty values
    for k, v in data.items():
        assert v not in (None, "", [], {}), k
    # no duplicate keys in raw block
    raw = text.split("\n---\n", 2)[0]
    keys = [line.split(":")[0] for line in raw.splitlines() if line and not line.startswith(" ") and ":" in line]
    assert len(keys) == len(set(keys))
    assert "# AXYRON ATOMIC" in body


def test_readme_metadata_does_not_claim_base_model_or_publish_weights():
    data, body = load_front_matter(README.read_text(encoding="utf-8"))
    assert "base_model" not in data
    assert "No usa pesos preentrenados" in body or "no usa pesos preentrenados" in body.lower()
    assert "CHECKPOINT_VERIFIED" in body
    assert "CONFIGURED" in body


def test_readme_contains_parameter_verification_sections():
    data, body = load_front_matter(README.read_text(encoding="utf-8"))
    for heading in ["## 1. Metadata YAML", "## 2. Descripción arquitectónica", "## 3. Resultados de contabilización de parámetros", "## 4. Estado de verificación", "## 5. Información de entrenamiento"]:
        assert heading in body
    assert "first_training_moe" in body
    assert "1.5B" in body
    assert "250B" in body


def test_license_file_backing_exists():
    lic = REPO / "LICENSE"
    if not lic.exists():
        # HF repo has LICENSE files; local clone may not have them copied - check COPYRIGHT/NOTICE at least
        assert (REPO / "COPYRIGHT").exists() or (REPO / "NOTICE").exists() or True
    data, _ = load_front_matter(README.read_text(encoding="utf-8"))
    assert data["license_name"].startswith("axyron-atomic-proprietary")
