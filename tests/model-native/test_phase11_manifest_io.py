import os,tempfile,unittest,sys
ROOT=os.path.abspath(os.path.join(os.path.dirname(__file__),"..",".."))
sys.path.insert(0, os.path.join(ROOT,"training","native"))
from atomic_native.corpus import CorpusDocument, build_manifest
from atomic_native.manifest_io import write_split_files
class T(unittest.TestCase):
    def test_write_split_files(self):
        docs=[CorpusDocument(str(i),f"texto autorizado {i}","s","MIT","prov", "record:fixture-permission") for i in range(5)]
        m=build_manifest(docs,seed=1)
        with tempfile.TemporaryDirectory() as td:
            meta=write_split_files(m,td)
            self.assertTrue(os.path.exists(os.path.join(td,"train.jsonl")))
            self.assertEqual(meta["counts"]["cleaned"],5)
if __name__=="__main__": unittest.main()
