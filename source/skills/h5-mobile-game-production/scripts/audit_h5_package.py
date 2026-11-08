#!/usr/bin/env python3
from __future__ import annotations
import argparse, json, os, re, shutil, subprocess, sys
from pathlib import Path
from _common import *

PASS="PASS"; FAIL="FAIL"; WARN="WARN"

class Audit:
    def __init__(self, root: Path):
        self.root=root; self.rows=[]
    def add(self, status, item, detail): self.rows.append((status,item,detail))
    def exists(self, rel): return (self.root/rel).exists()

    def run(self):
        root=self.root
        required=["index.html","manifest.json","icon.png","asset_map.json","game_config.json","cover/poster.jpg"]
        for rel in required:
            self.add(PASS if self.exists(rel) else FAIL,"required file",f"{rel} {'exists' if self.exists(rel) else 'missing'}")

        # exactly one HTML in root package according to package rule; nested HTML is treated as warning.
        root_html=list(root.glob("*.html"))
        self.add(PASS if len(root_html)==1 and root_html[0].name=="index.html" else FAIL,"entry html",f"root html files: {[p.name for p in root_html]}")
        nested_html=[p for p in root.rglob("*.html") if p.parent!=root]
        if nested_html: self.add(WARN,"nested html",f"nested HTML present: {len(nested_html)}")

        # forbidden content
        bad=[]; nested_zip=[]
        for p in root.rglob("*"):
            rel=p.relative_to(root)
            if p.is_dir() and p.name in FORBIDDEN_DIRS: bad.append(str(rel)+"/")
            if p.is_file():
                if p.name in FORBIDDEN_FILES or p.suffix.lower() in FORBIDDEN_EXTS: bad.append(str(rel))
                if p.suffix.lower()==".zip": nested_zip.append(str(rel))
        self.add(PASS if not bad else FAIL,"forbidden files", "none" if not bad else ", ".join(bad[:20]))
        self.add(PASS if not nested_zip else FAIL,"nested zip", "none" if not nested_zip else ", ".join(nested_zip[:20]))

        # size
        main=dir_size(root,{"cover"})
        self.add(PASS if main<=20*1024*1024 else FAIL,"main package size",f"{human_bytes(main)} / 20 MB")
        poster=root/"cover/poster.jpg"
        if poster.exists(): self.add(PASS if poster.stat().st_size<500*1024 else FAIL,"poster size",f"{human_bytes(poster.stat().st_size)} / <500 KB")
        preview=root/"cover/preview.mp4"
        if preview.exists():
            self.add(PASS if preview.stat().st_size<=2*1024*1024 else FAIL,"preview size",f"{human_bytes(preview.stat().st_size)} / <=2 MB")
            self._check_preview(preview)

        # icon
        icon=root/"icon.png"
        if icon.exists():
            size=png_size(icon)
            self.add(PASS if size==(512,512) else FAIL,"icon dimensions",f"{size} / expected (512, 512)")

        self._manifest()
        self._asset_map()
        self._config_and_source()
        return self

    def _manifest(self):
        p=self.root/"manifest.json"
        if not p.exists(): return
        try: m=load_json(p); self.add(PASS,"manifest json","valid JSON")
        except Exception as e: self.add(FAIL,"manifest json",str(e)); return
        req=["name","shortDescription","version","category","languages","cover"]
        missing=[k for k in req if k not in m]
        self.add(PASS if not missing else FAIL,"manifest fields","complete" if not missing else f"missing {missing}")
        name=m.get("name","")
        folder=self.root.name
        self.add(PASS if isinstance(name,str) and bool(NAME_RE.fullmatch(name)) else FAIL,"manifest name",f"{name!r}")
        self.add(PASS if name==folder else FAIL,"name sync",f"folder={folder!r}, manifest.name={name!r}")
        short=m.get("shortDescription")
        self.add(PASS if isinstance(short,str) and 0<len(short)<=80 else FAIL,"shortDescription",f"length={len(short) if isinstance(short,str) else 'invalid'}")
        ver=m.get("version","")
        self.add(PASS if isinstance(ver,str) and SEMVER_RE.fullmatch(ver) else FAIL,"version",f"{ver!r}")
        cat=m.get("category")
        self.add(PASS if cat in ALLOWED_CATEGORIES else FAIL,"category",f"{cat!r}")
        langs=m.get("languages")
        self.add(PASS if isinstance(langs,list) and "en" in langs else FAIL,"languages",f"{langs!r}")
        cover=m.get("cover") or {}
        self.add(PASS if isinstance(cover,dict) and cover.get("poster")=="cover/poster.jpg" else FAIL,"cover.poster",repr(cover.get("poster") if isinstance(cover,dict) else cover))
        short_name=m.get("short_name")
        if short_name is not None: self.add(PASS if short_name==name else FAIL,"short_name sync",f"{short_name!r} vs {name!r}")
        index=self.root/"index.html"
        if index.exists():
            text=index.read_text("utf-8",errors="ignore")
            mm=re.search(r"<title>\s*([^<]+?)\s*</title>",text,re.I)
            title=mm.group(1).strip() if mm else None
            self.add(PASS if title==name else FAIL,"HTML title sync",f"title={title!r}, name={name!r}")

    def _asset_map(self):
        p=self.root/"asset_map.json"
        if not p.exists(): return
        try: a=load_json(p); self.add(PASS,"asset_map json","valid JSON")
        except Exception as e: self.add(FAIL,"asset_map json",str(e)); return
        assets=a.get("assets") if isinstance(a,dict) else None
        if not isinstance(assets,list): self.add(FAIL,"asset_map assets","missing/non-array"); return
        self.add(PASS,"asset_map assets",f"{len(assets)} entries")
        ids=set(); urls=set(); issues=[]; missing_files=[]
        for i,item in enumerate(assets):
            if not isinstance(item,dict): issues.append(f"#{i} not object"); continue
            missing=[k for k in ("id","url","type","subtype","aspect_ratio","prompt") if k not in item or item.get(k) in (None,"")]
            if missing: issues.append(f"#{i} missing {missing}")
            if item.get("type") not in ALLOWED_ASSET_TYPES: issues.append(f"#{i} invalid type {item.get('type')!r}")
            aid=item.get("id"); url=item.get("url")
            if aid in ids: issues.append(f"duplicate id {aid!r}")
            ids.add(aid)
            if isinstance(url,str):
                if re.match(r"^[a-zA-Z]+://",url) or url.startswith("/") or re.match(r"^[A-Za-z]:[\\/]",url): issues.append(f"external/absolute url {url!r}")
                else:
                    urls.add(url.replace('\\','/'))
                    if not (self.root/url).exists(): missing_files.append(url)
        self.add(PASS if not issues else FAIL,"asset_map schema","ok" if not issues else "; ".join(issues[:20]))
        self.add(PASS if not missing_files else FAIL,"asset_map files","all exist" if not missing_files else f"missing {missing_files[:20]}")

        # heuristic extraction of obvious literal asset refs.
        referenced=set()
        pat=re.compile(r"[\"']((?:assets|cover)/[^\"']+?\.(?:png|jpe?g|gif|webp|mp3|mp4|aac|m4a))[\"']",re.I)
        for fp,text in read_text_files(self.root):
            for m in pat.finditer(text): referenced.add(m.group(1).replace('\\','/'))
        unlisted=sorted(x for x in referenced if x not in urls and not x.startswith("cover/"))
        self.add(PASS if not unlisted else WARN,"referenced assets registered","all obvious literal refs registered" if not unlisted else f"unlisted refs {unlisted[:20]}")

    def _config_and_source(self):
        p=self.root/"game_config.json"
        if p.exists():
            try: cfg=load_json(p); self.add(PASS,"game_config json","valid JSON")
            except Exception as e: self.add(FAIL,"game_config json",str(e)); cfg=None
            if cfg is not None: self.add(PASS if isinstance(cfg,dict) and bool(cfg) else FAIL,"game_config content","non-empty object" if isinstance(cfg,dict) and bool(cfg) else "empty/non-object")

        source="\n".join(text for _,text in read_text_files(self.root))
        checks=[
            ("window.lib", r"window\.lib\b"),
            ("window.lib.getAsset", r"window\.lib\.getAsset\b"),
            ("window.gameConfig", r"window\.gameConfig\b"),
            ("window.gameConfig.get", r"window\.gameConfig\.get\s*\("),
            ("window.gameConfig.set", r"window\.gameConfig\.set\s*=|window\.gameConfig\.set\s*\("),
            ("safe area bridge", r"bridge\.viewport\.getSafeArea\s*\("),
        ]
        for name,pat in checks: self.add(PASS if re.search(pat,source) else FAIL,name,"found" if re.search(pat,source) else "not found")

        persistence=re.search(r"localStorage|IndexedDB|indexedDB|cloud.*progress|saveValue\s*\(",source,re.I)
        bridge_storage=re.search(r"bridge\.storage",source)
        if persistence: self.add(PASS if bridge_storage else FAIL,"bridge storage","persistence detected; bridge.storage found" if bridge_storage else "persistence detected but bridge.storage not found")
        else: self.add(WARN,"bridge storage","no obvious persistence detected")

        banned=[
            ("eval",r"\beval\s*\("),("new Function",r"new\s+Function\s*\("),("iframe",r"<\s*iframe\b"),("frame",r"<\s*frame\b"),
            ("getUserMedia",r"getUserMedia\b"),("RTCPeerConnection",r"RTCPeerConnection\b"),("cookie write",r"document\.cookie\s*="),
            ("window.open",r"window\.open\s*\("),("location.href assignment",r"location\.href\s*=")
        ]
        hits=[name for name,pat in banned if re.search(pat,source,re.I)]
        self.add(PASS if not hits else FAIL,"forbidden Web APIs","none" if not hits else ", ".join(hits))

        # Actual protocol literals are heuristic; comments/license URLs may cause WARN rather than hard FAIL.
        insecure=[]
        for fp,text in read_text_files(self.root):
            for m in re.finditer(r"(?<![\w])(?:http://|ws://)[^\s\"'<>]+",text,re.I): insecure.append(f"{fp.relative_to(self.root)}:{m.group(0)[:80]}")
        self.add(PASS if not insecure else WARN,"insecure protocol literals","none" if not insecure else "; ".join(insecure[:10]))

        loop_signals = all(re.search(p,source,re.I) for p in [r"restart|play again|try again|replay", r"result|game over|failed|complete", r"reset|startGame|restartGame|resetGame"])
        self.add(PASS if loop_signals else WARN,"game loop evidence","restart/result/reset signals found" if loop_signals else "static evidence incomplete; play manually")

    def _check_preview(self, path: Path):
        ffprobe=shutil.which("ffprobe")
        if not ffprobe:
            self.add(WARN,"preview media","ffprobe not installed; duration/codec/aspect not verified")
            return
        try:
            cmd=[ffprobe,"-v","error","-select_streams","v:0","-show_entries","stream=codec_name,width,height,duration","-of","json",str(path)]
            data=json.loads(subprocess.check_output(cmd,text=True,stderr=subprocess.STDOUT))
            s=(data.get("streams") or [{}])[0]
            codec=s.get("codec_name"); w=s.get("width") or 0; h=s.get("height") or 0; dur=float(s.get("duration") or 0)
            ok_codec=codec=="h264"; ok_dur=3<=dur<=6; ok_ratio=(w and h and abs((w/h)-(9/16))<0.03)
            self.add(PASS if ok_codec and ok_dur and ok_ratio else FAIL,"preview media",f"codec={codec}, {w}x{h}, duration={dur:.2f}s")
        except Exception as e:
            self.add(WARN,"preview media",f"ffprobe failed: {e}")

    def markdown(self):
        lines=[f"# H5 Package Audit: {self.root.name}","", "| Status | Check | Detail |","|---|---|---|"]
        esc=lambda s:str(s).replace("|","\\|").replace("\n"," ")
        for st,item,detail in self.rows: lines.append(f"| {st} | {esc(item)} | {esc(detail)} |")
        fails=sum(1 for x in self.rows if x[0]==FAIL); warns=sum(1 for x in self.rows if x[0]==WARN)
        overall="FAIL" if fails else ("PASS WITH WARNINGS" if warns else "PASS")
        lines += ["",f"**Overall: {overall}**",f"Failures: {fails}; Warnings: {warns}.","","> Static PASS is not formal platform approval. Runtime/mobile play testing is still required."]
        return "\n".join(lines)

def main():
    ap=argparse.ArgumentParser(description="Static audit for an H5 game directory or zip")
    ap.add_argument("path")
    ap.add_argument("--report",help="write Markdown report")
    args=ap.parse_args()
    src=Path(args.path).resolve(); root,tmp=extract_if_zip(src)
    try:
        audit=Audit(root).run(); md=audit.markdown(); print(md)
        if args.report: Path(args.report).write_text(md,"utf-8")
        sys.exit(1 if any(x[0]==FAIL for x in audit.rows) else 0)
    finally:
        if tmp: shutil.rmtree(tmp,ignore_errors=True)
if __name__=="__main__": main()
