#!/usr/bin/env python3
from __future__ import annotations
import argparse
from collections import deque
from pathlib import Path

def main():
    try:
        from PIL import Image
    except ImportError:
        raise SystemExit("Pillow is required: pip install Pillow")
    ap=argparse.ArgumentParser(description="Split transparent asset sheet into connected alpha components")
    ap.add_argument("image")
    ap.add_argument("--output",required=True)
    ap.add_argument("--min-area",type=int,default=1500)
    ap.add_argument("--alpha-threshold",type=int,default=8)
    ap.add_argument("--padding",type=int,default=12)
    ap.add_argument("--prefix",default="sprite")
    args=ap.parse_args()
    im=Image.open(args.image).convert("RGBA")
    a=im.getchannel("A")
    w,h=im.size; pix=a.load(); seen=bytearray(w*h); boxes=[]
    # Down-to-earth 4-connected flood fill. Appropriate for sheets <= ~4K.
    for y in range(h):
        for x in range(w):
            idx=y*w+x
            if seen[idx] or pix[x,y]<=args.alpha_threshold: continue
            q=deque([(x,y)]); seen[idx]=1; minx=maxx=x; miny=maxy=y; area=0
            while q:
                cx,cy=q.popleft(); area+=1; minx=min(minx,cx); maxx=max(maxx,cx); miny=min(miny,cy); maxy=max(maxy,cy)
                for nx,ny in ((cx-1,cy),(cx+1,cy),(cx,cy-1),(cx,cy+1)):
                    if 0<=nx<w and 0<=ny<h:
                        j=ny*w+nx
                        if not seen[j] and pix[nx,ny]>args.alpha_threshold:
                            seen[j]=1; q.append((nx,ny))
            if area>=args.min_area: boxes.append((minx,miny,maxx+1,maxy+1,area))
    boxes.sort(key=lambda b:(b[1],b[0]))
    out=Path(args.output); out.mkdir(parents=True,exist_ok=True)
    for i,(x0,y0,x1,y1,area) in enumerate(boxes,1):
        p=args.padding
        crop=im.crop((max(0,x0-p),max(0,y0-p),min(w,x1+p),min(h,y1+p)))
        crop.save(out/f"{args.prefix}_{i:02d}.png",optimize=True)
    print(f"saved {len(boxes)} sprites to {out}")
if __name__=="__main__": main()
