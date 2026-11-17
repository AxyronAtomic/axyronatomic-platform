import json
import os
import tempfile
import threading
import time
import unittest
from multiprocessing import Process

from atomic_native.training_budget import BudgetController, BudgetState, load_project_accumulated_spent


def _worker_append(ledger, state_path_dir, sid, n, delay=0.0):
    st = BudgetState(session_budget_usd=10.0, project_budget_usd=100.0, project_accumulated_spent_usd=0.0,
                     gpu_hourly_cost_usd=1.0, world_size=1, session_id=sid)
    ctl = BudgetController(state_path_dir, st, ledger_path=ledger)
    for i in range(n):
        ctl.append_ledger({"event": "progress", "i": i, "estimated_spent_usd": 0.01})
        if delay:
            time.sleep(delay)
    ctl.estimate_cost_usd(3600.0)
    ctl.commit_session_final(status="completed", step=n)
    ctl.append_ledger({"event": "session_end", "status": "completed", "step": n, "estimated_spent_usd": ctl.state.estimated_spent_usd})


class BudgetDistributedConcurrencyTests(unittest.TestCase):
    def test_concurrent_thread_appends_preserve_jsonl_lines(self):
        with tempfile.TemporaryDirectory() as td:
            ledger = os.path.join(td, "proj.jsonl")
            errs = []
            def w(i):
                try:
                    st = BudgetState(gpu_hourly_cost_usd=1.0, world_size=1, session_id=f"t{i}")
                    ctl = BudgetController(os.path.join(td, f"s{i}"), st, ledger_path=ledger)
                    for j in range(20):
                        ctl.append_ledger({"event": "x", "i": j})
                except Exception as e:
                    errs.append(e)
            threads = [threading.Thread(target=w, args=(i,)) for i in range(6)]
            for t in threads: t.start()
            for t in threads: t.join()
            self.assertEqual(errs, [])
            with open(ledger, "r", encoding="utf-8") as f:
                lines = [l for l in f if l.strip()]
            self.assertEqual(len(lines), 6*20)
            for l in lines:
                json.loads(l)

    def test_repeated_session_recovery_commit_idempotent_no_double_count(self):
        with tempfile.TemporaryDirectory() as td:
            ledger = os.path.join(td, "proj.jsonl")
            sid = "same-session"
            # first run commits
            st = BudgetState(session_budget_usd=10.0, project_budget_usd=100.0, gpu_hourly_cost_usd=1.0, world_size=1, session_id=sid)
            ctl = BudgetController(os.path.join(td, "run"), st, ledger_path=ledger)
            ctl.estimate_cost_usd(3600.0)
            spent = ctl.state.estimated_spent_usd
            self.assertTrue(ctl.commit_session_final(status="interrupted", step=3, estimated_spent_usd=spent))
            ctl.append_ledger({"event": "session_end", "status": "interrupted", "step": 3, "estimated_spent_usd": spent})
            acc1 = load_project_accumulated_spent(ledger)
            # recovered/restarted controller same session_id must not recommit or inflate
            st2 = BudgetState(session_budget_usd=10.0, project_budget_usd=100.0, gpu_hourly_cost_usd=1.0, world_size=1, session_id=sid)
            ctl2 = BudgetController(os.path.join(td, "run"), st2, ledger_path=ledger)
            ctl2.estimate_cost_usd(3600.0)
            self.assertFalse(ctl2.commit_session_final(status="completed", step=4, estimated_spent_usd=ctl2.state.estimated_spent_usd))
            ctl2.append_ledger({"event": "session_end", "status": "completed", "step": 4, "estimated_spent_usd": spent})
            acc2 = load_project_accumulated_spent(ledger)
            self.assertLess(abs(acc2 - acc1), 1e-6)
            self.assertLess(acc2, 1.5)

    def test_fail_closed_budget_state_corruption_handling(self):
        # controller should not crash on corrupt previous state file and should keep safe defaults/idempotency path usable
        with tempfile.TemporaryDirectory() as td:
            out = os.path.join(td, "run"); os.makedirs(out)
            with open(os.path.join(out, "budget_session_state.json"), "w", encoding="utf-8") as f:
                f.write("{corrupt")
            st = BudgetState(session_budget_usd=1.0, gpu_hourly_cost_usd=1.0, world_size=1, session_id="s-corrupt")
            ctl = BudgetController(out, st, ledger_path=os.path.join(td, "p.jsonl"))
            ctl.estimate_cost_usd(7200.0)
            should, reasons = ctl.should_stop(ctl.state.estimated_spent_usd)
            self.assertTrue(should)
            self.assertTrue(any("session_budget" in r for r in reasons))

    def test_project_ledger_reconciliation_dedupes_unique_sessions(self):
        with tempfile.TemporaryDirectory() as td:
            ledger = os.path.join(td, "proj.jsonl")
            sids = []
            for i in range(3):
                sid = f"s{i}"; sids.append(sid)
                st = BudgetState(gpu_hourly_cost_usd=1.0, world_size=1, session_id=sid)
                ctl = BudgetController(os.path.join(td, sid), st, ledger_path=ledger)
                ctl.estimate_cost_usd(1800.0)
                ctl.commit_session_final(status="completed", step=i+1)
                ctl.append_ledger({"event": "session_end", "status": "completed", "step": i+1, "estimated_spent_usd": ctl.state.estimated_spent_usd})
                # duplicate line
                ctl.append_ledger({"event": "session_end", "status": "completed", "step": i+1, "estimated_spent_usd": ctl.state.estimated_spent_usd})
            acc = load_project_accumulated_spent(ledger)
            self.assertGreater(acc, 1.0)
            self.assertLess(acc, 2.0)  # ~1.5h total, not inflated by duplicates

    @unittest.skipUnless(os.name == "posix", "multiprocess file lock/append behavior checked on posix")
    def test_multiprocess_session_end_commits_reconcile_without_inflation(self):
        with tempfile.TemporaryDirectory() as td:
            ledger = os.path.join(td, "proj.jsonl")
            procs = []
            for i in range(3):
                p = Process(target=_worker_append, args=(ledger, os.path.join(td, f"d{i}"), f"ps{i}", 5))
                p.start(); procs.append(p)
            for p in procs:
                p.join(30)
                self.assertEqual(p.exitcode, 0)
            with open(ledger, "r", encoding="utf-8") as f:
                lines = [json.loads(l) for l in f if l.strip()]
            self.assertTrue(lines)
            acc = load_project_accumulated_spent(ledger)
            # 3 sessions * ~1h = ~3h, should be >=2.5 and <4 (no major inflation)
            self.assertGreater(acc, 2.5)
            self.assertLess(acc, 4.0)


if __name__ == "__main__":
    unittest.main()
