#!/usr/bin/env python3
"""Generate SHA-256 manifest for files/directories (read-only scan).
Outputs JSON to stdout. No file contents printed except hashes/sizes/paths/metadata.
"""
import argparse, hashlib, json, os, sys, datetime
from pathlib import Path

def sha256_file(p: Path, chunk=1024*1024):
    h = hashlib.sha256()
    with p.open('rb') as f:
        for b in iter(lambda: f.read(chunk), b''):
            h.update(b)
    return h.hexdigest()

def iter_files(paths):
    for base in paths:
        bp = Path(base)
        if bp.is_file():
            yield bp
        elif bp.is_dir():
            for root, dirs, files in os.walk(bp):
                dirs.sort(); files.sort()
                for name in files:
                    yield Path(root)/name

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('paths', nargs='+')
    ap.add_argument('--label', default='')
    ap.add_argument('--classification', default='unclassified')
    ap.add_argument('--base', default=os.getcwd())
    args = ap.parse_args()
    base = Path(args.base).resolve()
    entries = []
    total = 0
    for p in iter_files(args.paths):
        try:
            rp = p.resolve()
            rel = str(rp.relative_to(base)) if str(rp).startswith(str(base)) else str(rp)
            st = rp.stat()
            digest = sha256_file(rp)
            entries.append({
                'path': rel,
                'size': st.st_size,
                'sha256': digest,
                'mtime_utc': datetime.datetime.fromtimestamp(st.st_mtime, datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
            })
            total += st.st_size
        except Exception as e:
            entries.append({'path': str(p), 'error': str(e)})
    out = {
        'generated_at_utc': datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
        'label': args.label,
        'classification': args.classification,
        'base': str(base),
        'file_count': len([e for e in entries if 'sha256' in e]),
        'total_bytes': total,
        'files': entries,
    }
    json.dump(out, sys.stdout, indent=2, sort_keys=False)
    sys.stdout.write('\n')

if __name__ == '__main__':
    main()
