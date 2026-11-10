from __future__ import annotations
import argparse, json
from .config import AtomicModelConfig
from .tokenizer import ByteBPETokenizer
from .torch_train import train_native

def read_lines(path):
    with open(path, encoding='utf-8') as f:
        return [line.rstrip('\n') for line in f if line.strip()]

def main(argv=None):
    p=argparse.ArgumentParser(prog='atomic-native-torch')
    p.add_argument('--train-file',required=True)
    p.add_argument('--validation-file')
    p.add_argument('--tokenizer')
    p.add_argument('--tokenizer-out',default='./atomic2-tokenizer.json')
    p.add_argument('--out-dir',default='./out-atomic2')
    p.add_argument('--vocab-size',type=int,default=2048)
    p.add_argument('--context-length',type=int,default=512)
    p.add_argument('--layers',type=int,default=6)
    p.add_argument('--width',type=int,default=256)
    p.add_argument('--heads',type=int,default=8)
    p.add_argument('--ff-width',type=int,default=1024)
    p.add_argument('--dropout',type=float,default=0.0)
    p.add_argument('--seed',type=int,default=42)
    p.add_argument('--steps',type=int,default=1000)
    p.add_argument('--batch-size',type=int,default=16)
    p.add_argument('--learning-rate',type=float,default=3e-4)
    p.add_argument('--resume')
    a=p.parse_args(argv)
    train_texts=read_lines(a.train_file)
    val_texts=read_lines(a.validation_file) if a.validation_file else []
    tok=ByteBPETokenizer.load(a.tokenizer) if a.tokenizer else ByteBPETokenizer.train(train_texts,a.vocab_size)
    if not a.tokenizer: tok.save(a.tokenizer_out)
    cfg=AtomicModelConfig(vocab_size=len(tok),context_length=a.context_length,n_layers=a.layers,d_model=a.width,n_heads=a.heads,d_ff=a.ff_width,dropout=a.dropout,seed=a.seed,init='random_normal')
    cfg.validate()
    result=train_native(cfg,tok,train_texts,val_texts,output_dir=a.out_dir,steps=a.steps,batch_size=a.batch_size,learning_rate=a.learning_rate,resume=a.resume)
    print(json.dumps({k:v for k,v in result.items() if k!='model'},ensure_ascii=False))

if __name__=='__main__': main()
