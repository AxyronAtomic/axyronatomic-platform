import json, os, subprocess, sys, tempfile, unittest
ROOT=os.path.abspath(os.path.join(os.path.dirname(__file__),"..",".."))
class T(unittest.TestCase):
    def test_resume_train_cli(self):
        with tempfile.TemporaryDirectory() as td:
            txt=os.path.join(td,"t.txt"); open(txt,"w",encoding="utf-8").write("AXYRON nativo desde cero\n")
            env=dict(os.environ); env["PYTHONPATH"]=os.path.join(ROOT,"training","native")
            tok=os.path.join(td,"tok.json"); out=os.path.join(td,"o")
            subprocess.check_call([sys.executable,"-m","atomic_native.cli","train-tokenizer","--text-file",txt,"--out",tok,"--vocab-size","260"],cwd=ROOT,env=env)
            subprocess.check_call([sys.executable,"-m","atomic_native.cli","train-tiny","--text-file",txt,"--tokenizer",tok,"--out-dir",out,"--steps","2"],cwd=ROOT,env=env)
            r=subprocess.run([sys.executable,"-m","atomic_native.cli","resume-train","--checkpoint",os.path.join(out,"checkpoint-last.json"),"--tokenizer",tok,"--text-file",txt,"--out-dir",os.path.join(td,"o2"),"--steps","2"],cwd=ROOT,env=env,capture_output=True,text=True)
            self.assertEqual(r.returncode,0,r.stderr+r.stdout)
            j=json.loads(r.stdout.strip().splitlines()[-1]); self.assertEqual(j["step"],4)
if __name__=="__main__": unittest.main()
