import sys
import unittest
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[2]
NATIVE_ROOT = REPO_ROOT / "training" / "native"
if str(NATIVE_ROOT) not in sys.path:
    sys.path.insert(0, str(NATIVE_ROOT))

from evolution_engine.identity import (  # noqa: E402
    EVOLUTION_ENGINE_NAME,
    MODEL_ID,
    MODEL_REPOSITORY_URL,
)


class EvolutionEngineIdentityTests(unittest.TestCase):
    def test_canonical_names_are_stable(self):
        self.assertEqual(
            EVOLUTION_ENGINE_NAME,
            "AxyronAtomic-v1.0-APEX-AEE",
        )
        self.assertEqual(MODEL_ID, "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE")
        self.assertEqual(
            MODEL_REPOSITORY_URL,
            "https://huggingface.co/AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE",
        )



if __name__ == "__main__":
    unittest.main()
