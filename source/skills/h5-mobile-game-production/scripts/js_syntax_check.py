#!/usr/bin/env python3
from __future__ import annotations
import argparse, shutil, subprocess, sys
from pathlib import Path

def main():
    ap=argparse.ArgumentParser(description="Run node --check over JavaScript files")
    ap.add_argument("root")
    args=ap.parse_args(); node=shutil.which("node")
    if not node:
        print("WARN: node not installed; JavaScript syntax not checked")
        return 2
    bad=0
    for p in Path(args.root).rglob("*.js"):
        r=subprocess.run([node,"--check",str(p)],capture_output=True,text=True)
        if r.returncode:
            bad+=1; print(f"FAIL {p}\n{r.stderr or r.stdout}")
        else: print(f"PASS {p}")
    sys.exit(1 if bad else 0)
if __name__=="__main__": main()
