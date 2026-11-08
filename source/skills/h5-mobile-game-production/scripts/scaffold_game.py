#!/usr/bin/env python3
from __future__ import annotations
import argparse, json, re, shutil, sys
from pathlib import Path

NAME_RE=re.compile(r"^[A-Za-z0-9-]+$")

def main():
    ap=argparse.ArgumentParser(description="Create a compliant H5 game skeleton")
    ap.add_argument("--name",required=True,help="A-Za-z0-9- only")
    ap.add_argument("--output",required=True)
    ap.add_argument("--force",action="store_true")
    args=ap.parse_args()
    if not NAME_RE.fullmatch(args.name): raise SystemExit("name must match ^[A-Za-z0-9-]+$")
    here=Path(__file__).resolve().parent.parent
    src=here/"templates/h5-game-skeleton"
    dst=Path(args.output).resolve()/args.name
    if dst.exists():
        if not args.force: raise SystemExit(f"destination exists: {dst}")
        shutil.rmtree(dst)
    shutil.copytree(src,dst)
    # Replace Template-Game in text files.
    for p in dst.rglob("*"):
        if p.is_file() and p.suffix.lower() in {".html",".css",".js",".json",".md"}:
            t=p.read_text("utf-8",errors="ignore").replace("Template-Game",args.name)
            p.write_text(t,"utf-8")
    print(dst)
if __name__=="__main__": main()
