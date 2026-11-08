#!/usr/bin/env python3
from __future__ import annotations
import argparse, os
from pathlib import Path

def main():
    try:
        from PIL import Image
    except ImportError:
        raise SystemExit("Pillow is required: pip install Pillow")
    ap=argparse.ArgumentParser(description="Loss-conscious image optimization for H5 assets")
    ap.add_argument("root")
    ap.add_argument("--max-dimension",type=int,default=2048)
    ap.add_argument("--jpeg-quality",type=int,default=86)
    ap.add_argument("--dry-run",action="store_true")
    args=ap.parse_args()
    root=Path(args.root); before=after=0; changed=0
    for p in root.rglob("*"):
        if not p.is_file() or p.suffix.lower() not in {".png",".jpg",".jpeg"}: continue
        old=p.stat().st_size; before+=old
        im=Image.open(p)
        w,h=im.size
        scale=min(1.0,args.max_dimension/max(w,h))
        if scale<1:
            im=im.resize((max(1,int(w*scale)),max(1,int(h*scale))),Image.Resampling.LANCZOS)
        if not args.dry_run:
            if p.suffix.lower()==".png": im.save(p,optimize=True)
            else:
                if im.mode not in ("RGB","L"): im=im.convert("RGB")
                im.save(p,quality=args.jpeg_quality,optimize=True,progressive=True)
            new=p.stat().st_size
        else: new=old
        after+=new
        if new!=old or scale<1:
            changed+=1; print(f"{p}: {old} -> {new} bytes, {w}x{h} -> {im.size[0]}x{im.size[1]}")
    print(f"files changed: {changed}; total {before} -> {after} bytes")
if __name__=="__main__": main()
