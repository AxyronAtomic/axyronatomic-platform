import json
import os
import tempfile
import unittest

from atomic_native.training_budget import BudgetController, BudgetState, load_project_accumulated_spent


class BudgetLedgerHardeningTests(unittest.TestCase):
    def test_session_commit_idempotent_and_ledger_dedup(self):
        with tempfile.TemporaryDirectory() as td:
            ledger = os.path.join(td, "proj.jsonl")
            st = BudgetState(session_budget_usd=10.0, project_budget_usd=100.0, project_accumulated_spent_usd=0.0,
                             gpu_hourly_cost_usd=1.0, world_size=1, session_id="sess-1")
            ctl = BudgetController(td, st, ledger_path=ledger)
            ctl.estimate_cost_usd(3600.0)
            self.assertTrue(ctl.commit_session_final(estimated_spent_usd=ctl.state.estimated_spent_usd, status="completed", step=5))
            # duplicate commit must not create new accounting delta
            self.assertFalse(ctl.commit_session_final(estimated_spent_usd=ctl.state.estimated_spent_usd, status="completed", step=5))
            ctl.append_ledger({"event": "session_end", "status": "completed", "step": 5, "estimated_spent_usd": ctl.state.estimated_spent_usd})
            ctl.append_ledger({"event": "session_end", "status": "completed", "step": 5, "estimated_spent_usd": ctl.state.estimated_spent_usd})
            acc = load_project_accumulated_spent(ledger)
            # should count session once (approx 1.0)
            self.assertLess(acc, 1.5)
            self.assertGreater(acc, 0.5)
            with open(ledger, "r", encoding="utf-8") as f:
                lines = [json.loads(l) for l in f if l.strip()]
            ids = [l.get("event_id") for l in lines if l.get("event_id")]
            self.assertTrue(ids)

    def test_project_accumulation_across_sessions_max_total(self):
        with tempfile.TemporaryDirectory() as td:
            ledger = os.path.join(td, "proj.jsonl")
            # session 1 committed
            st1 = BudgetState(session_budget_usd=10.0, project_budget_usd=100.0, project_accumulated_spent_usd=0.0,
                              gpu_hourly_cost_usd=1.0, world_size=1, session_id="s1")
            c1 = BudgetController(os.path.join(td, "s1"), st1, ledger_path=ledger)
            c1.estimate_cost_usd(1800.0); c1.commit_session_final(status="completed", step=1)
            c1.append_ledger({"event": "session_end", "status": "completed", "estimated_spent_usd": c1.state.estimated_spent_usd})
            acc1 = load_project_accumulated_spent(ledger)
            # session 2 starts with accumulated from ledger
            st2 = BudgetState(session_budget_usd=10.0, project_budget_usd=100.0, project_accumulated_spent_usd=acc1,
                              accumulated_project_spent_usd_before_session=acc1,
                              gpu_hourly_cost_usd=1.0, world_size=1, session_id="s2")
            c2 = BudgetController(os.path.join(td, "s2"), st2, ledger_path=ledger)
            c2.estimate_cost_usd(1800.0); c2.commit_session_final(status="completed", step=2)
            c2.append_ledger({"event": "session_end", "status": "completed", "estimated_spent_usd": c2.state.estimated_spent_usd})
            acc2 = load_project_accumulated_spent(ledger)
            self.assertGreaterEqual(acc2, acc1)

    def test_budget_state_records_units_unverified(self):
        st = BudgetState(gpu_hourly_cost_usd=2.0, world_size=4)
        d = st.to_dict()
        self.assertEqual(d.get("billing_units_assumed"), 4)
        self.assertIn("cost_estimate_formula", d)
        note=str(d.get("cost_estimate_note", "")).lower()
        self.assertTrue(("unverified" in note) or ("not verified" in note), note)


if __name__ == "__main__":
    unittest.main()
