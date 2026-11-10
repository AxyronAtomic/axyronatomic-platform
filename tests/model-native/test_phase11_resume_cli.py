import json, os, subprocess, sys, tempfile, unittest
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
class T(unittest.TestCase):
    def test_resume_cli(self):
        with tempfile.TemporaryDirectory() as td:
            txt=os.path.join(td,"t.txt"); open(txt,"w",encoding="utf-8").write("AXYRON nativo\n")
            env=dict(os.environ); env["PYTHONPATH"]=os.path.join(ROOT,"training","native")
            subprocess.check_call([sys.executable,"-m","atomic_native.cli","train-tokenizer","--text-file",txt,"--out",os.path.join(td,"tok.json"),"--vocab-size","260"],cwd=ROOT,env=env)
            subprocess.check_call([sys.executable,"-m","atomic_native.cli","train-tiny","--text-file",txt,"--tokenizer",os.path.join(td,"tok.json"),"--out-dir",os.path.join(td,"o"),"--steps","2"],cwd=ROOT,env=env)
            r=subprocess.run([sys.executable,"-m","atomic_native.cli","resume","--checkpoint",os.path.join(td,"o","checkpoint-last.json")],cwd=ROOT,env=env,capture_output=True,text=True)
            self.assertEqual(r.returncode,0,r.stderr+r.stdout)
            j=json.loads(r.stdout.strip().splitlines()[-1])
            self.assertTrue(j["ok"]); self.assertEqual(j["model_name"],"AXYRON ATOMIC — Autonomous Evolution Engine")
if __name__=="__main__": unittest.main()
