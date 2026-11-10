from __future__ import annotations

import argparse
import json

from .inference import generate_text, load_inference_checkpoint
from .tokenizer import ByteBPETokenizer


def main(argv=None):
    parser = argparse.ArgumentParser(prog="atomic-native-infer")
    parser.add_argument("--checkpoint", required=True)
    parser.add_argument("--tokenizer", required=True)
    parser.add_argument("--prompt", required=True)
    parser.add_argument("--max-new-tokens", type=int, default=32)
    parser.add_argument("--temperature", type=float, default=1.0)
    parser.add_argument("--top-k", type=int)
    parser.add_argument("--top-p", type=float)
    parser.add_argument("--seed", type=int)
    parser.add_argument("--device", default="cpu")
    args = parser.parse_args(argv)

    tokenizer = ByteBPETokenizer.load(args.tokenizer)
    model, metadata = load_inference_checkpoint(args.checkpoint, tokenizer, device=args.device)
    result = generate_text(model, tokenizer, args.prompt,
                           max_new_tokens=args.max_new_tokens,
                           temperature=args.temperature,
                           top_k=args.top_k, top_p=args.top_p,
                           device=args.device, seed=args.seed)
    result["checkpoint"] = metadata
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
