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
            "AXYRON ATOMIC — Autonomous Evolution Engine",
        )
        self.assertEqual(MODEL_ID, "AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine")
        self.assertEqual(
            MODEL_REPOSITORY_URL,
            "https://huggingface.co/AxyronAtomic/AXYRON-ATOMIC-Autonomous-Evolution-Engine",
        )

    def test_progressive_plan_carries_canonical_identity(self):
        from t4_progressive.config import default_plan

        plan = default_plan()
        self.assertEqual(plan["evolution_engine_name"], EVOLUTION_ENGINE_NAME)
        self.assertEqual(plan["model_id"], MODEL_ID)
        self.assertEqual(plan["hf_repo_id"], MODEL_ID)


if __name__ == "__main__":
    unittest.main()
