#!/usr/bin/env python3
from __future__ import annotations
import argparse, shutil, subprocess, sys
from pathlib import Path

def run(cmd, required=False):
    print("\n$ "+" ".join(map(str,cmd)))
    r=subprocess.run(cmd,text=True)
    if required and r.returncode: return r.returncode
    return r.returncode

def main():
    ap=argparse.ArgumentParser(description="Run the reusable H5 static QA suite")
    ap.add_argument("root")
    ap.add_argument("--with-browser",action="store_true")
    ap.add_argument("--report")
    args=ap.parse_args(); root=Path(args.root).resolve(); here=Path(__file__).resolve().parent
    audit=[sys.executable,str(here/"audit_h5_package.py"),str(root)]
    if args.report: audit += ["--report",args.report]
    code=run(audit,required=True)
    if code: return code
    js=run([sys.executable,str(here/"js_syntax_check.py"),str(root)])
    if js==1: return 1
    if args.with_browser:
        sm=run([sys.executable,str(here/"smoke_test.py"),str(root)])
        if sm==1: return 1
    print("\nQA suite finished. Manual gameplay QA is still required.")
    return 0
if __name__=="__main__": sys.exit(main())
