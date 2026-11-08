#!/usr/bin/env python3
from __future__ import annotations
import argparse, json, sys
from pathlib import Path
from _common import load_json, ALLOWED_ASSET_TYPES

def main():
    ap=argparse.ArgumentParser(); ap.add_argument("root"); args=ap.parse_args(); root=Path(args.root)
    p=root/"asset_map.json"
    try: data=load_json(p)
    except Exception as e: print("FAIL",e); return 1
    assets=data.get("assets") if isinstance(data,dict) else None
    if not isinstance(assets,list): print("FAIL assets must be array"); return 1
    ids=set(); bad=0
    for i,a in enumerate(assets):
        miss=[k for k in ("id","url","type","subtype","aspect_ratio","prompt") if not isinstance(a,dict) or k not in a or a.get(k) in (None,"")]
        if miss: print(f"FAIL #{i} missing {miss}"); bad+=1; continue
        if a["id"] in ids: print(f"FAIL duplicate id {a['id']}"); bad+=1
        ids.add(a["id"])
        if a["type"] not in ALLOWED_ASSET_TYPES: print(f"FAIL #{i} type {a['type']}"); bad+=1
        if not (root/a["url"]).exists(): print(f"FAIL #{i} missing file {a['url']}"); bad+=1
    print(f"checked {len(assets)} entries; errors={bad}")
    return 1 if bad else 0
if __name__=="__main__": sys.exit(main())
