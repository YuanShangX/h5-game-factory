#!/usr/bin/env python3
from __future__ import annotations
import argparse, contextlib, http.server, socket, socketserver, sys, threading, time
from pathlib import Path

def free_port():
    s=socket.socket(); s.bind(("127.0.0.1",0)); p=s.getsockname()[1]; s.close(); return p

def main():
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        print("WARN: Playwright not installed. pip install playwright && playwright install chromium")
        return 2
    ap=argparse.ArgumentParser(description="Generic browser smoke test for an H5 game")
    ap.add_argument("root")
    ap.add_argument("--headful",action="store_true")
    args=ap.parse_args(); root=Path(args.root).resolve(); port=free_port()
    handler=lambda *a,**kw:http.server.SimpleHTTPRequestHandler(*a,directory=str(root),**kw)
    httpd=socketserver.TCPServer(("127.0.0.1",port),handler)
    th=threading.Thread(target=httpd.serve_forever,daemon=True); th.start()
    errors=[]
    try:
        with sync_playwright() as pw:
            try:
                browser=pw.chromium.launch(headless=not args.headful)
            except Exception as e:
                print('WARN: Playwright Chromium is not installed or cannot launch. Run: playwright install chromium')
                print(str(e).splitlines()[0])
                return 2
            page=browser.new_page(viewport={"width":390,"height":844},device_scale_factor=1)
            page.on("pageerror",lambda e: errors.append(f"pageerror: {e}"))
            page.on("console",lambda m: errors.append(f"console {m.type}: {m.text}") if m.type=="error" else None)
            page.goto(f"http://127.0.0.1:{port}/index.html",wait_until="load",timeout=15000)
            page.wait_for_timeout(1800)
            if page.locator("canvas").count()==0: errors.append("no canvas found")
            # Generic IDs used by bundled skeleton and Cloudrail reference.
            def click_if(sel):
                loc=page.locator(sel)
                if loc.count() and loc.first.is_visible(): loc.first.click(); page.wait_for_timeout(350); return True
                return False
            click_if("#playBtn")
            click_if("#pauseBtn")
            click_if("#resumeBtn")
            # If pause button lives only on canvas this still verifies boot/play.
            browser.close()
    finally:
        httpd.shutdown(); httpd.server_close()
    if errors:
        print("FAIL smoke test")
        for e in errors: print(" -",e)
        return 1
    print("PASS smoke test: launch + canvas + basic buttons; perform full manual gameplay QA separately")
    return 0
if __name__=="__main__": sys.exit(main())
