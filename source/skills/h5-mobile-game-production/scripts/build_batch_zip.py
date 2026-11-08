#!/usr/bin/env python3
from __future__ import annotations
import argparse, datetime as dt, re, shutil, subprocess, sys, tempfile, zipfile
from pathlib import Path
from _common import NAME_RE

MAX_BATCH_ZIP=40*1024*1024

def main():
    ap=argparse.ArgumentParser(description="Build a submission batch ZIP containing game folders directly")
    ap.add_argument("games",nargs="+")
    ap.add_argument("--developer-code",required=True)
    ap.add_argument("--date",required=True,help="YYYYMMDD")
    ap.add_argument("--batch",required=True,type=int)
    ap.add_argument("--output",required=True)
    ap.add_argument("--skip-audit",action="store_true")
    args=ap.parse_args()
    if not re.fullmatch(r"[A-Za-z0-9]{2}",args.developer_code): raise SystemExit("developer code must be 2 alphanumeric characters")
    try: dt.datetime.strptime(args.date,"%Y%m%d")
    except ValueError: raise SystemExit("date must be YYYYMMDD")
    if not 1<=args.batch<=99: raise SystemExit("batch must be 1..99")
    games=[Path(x).resolve() for x in args.games]
    if not 1<=len(games)<=10: raise SystemExit("batch must contain 1..10 games")
    names=[]
    for g in games:
        if not g.is_dir(): raise SystemExit(f"not a directory: {g}")
        if not NAME_RE.fullmatch(g.name): raise SystemExit(f"invalid game folder name: {g.name}")
        if g.name in names: raise SystemExit(f"duplicate game folder name: {g.name}")
        names.append(g.name)
        if any(p.suffix.lower()==".zip" for p in g.rglob("*.zip")): raise SystemExit(f"nested zip found in {g.name}")
    if not args.skip_audit:
        auditor=Path(__file__).with_name("audit_h5_package.py")
        for g in games:
            r=subprocess.run([sys.executable,str(auditor),str(g)],stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
            print(r.stdout)
            if r.returncode: raise SystemExit(f"audit failed: {g.name}")
    outdir=Path(args.output).resolve(); outdir.mkdir(parents=True,exist_ok=True)
    name=f"{args.developer_code.upper()}-{args.date}-{args.batch}-{len(games)}.zip"
    out=outdir/name
    with zipfile.ZipFile(out,"w",zipfile.ZIP_DEFLATED,compresslevel=6) as z:
        for g in games:
            for p in g.rglob("*"):
                if p.is_file(): z.write(p,Path(g.name)/p.relative_to(g))
    size=out.stat().st_size
    if size>MAX_BATCH_ZIP:
        out.unlink(missing_ok=True)
        raise SystemExit(f"batch zip would exceed conservative 40 MB limit: {size} bytes")
    print(out)
if __name__=="__main__": main()
