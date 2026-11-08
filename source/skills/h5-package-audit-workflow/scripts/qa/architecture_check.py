"""Cheap guard against the production architecture drifting back into one giant prompt."""
from __future__ import annotations
import json, sys
from pathlib import Path
ROOT=Path(__file__).resolve().parents[2]
def main():
    errors=[]
    for name in ("rules","knowledge","assets","reusable","legacy"):
        if not (ROOT/name).exists(): errors.append(f"missing {name}/")
    skills=ROOT/".agents"/"skills"
    required={"h5-game-orchestrator","gameplay-design","game-feel","ui-design","image-generation","asset-pipeline","audio-design","mobile-adaptation","offline-web","h5-implementation","debugging","qa-validation","knowledge-management"}
    found={p.name for p in skills.iterdir() if p.is_dir()} if skills.exists() else set()
    errors.extend(f"missing active skill: {x}" for x in sorted(required-found))
    managed = required | {"game-ui-ux", "h5-image-assets"}
    for p in skills.glob("*/SKILL.md"):
        if p.parent.name not in managed: continue
        if p.stat().st_size>12*1024: errors.append(f"skill exceeds 12KB: {p.relative_to(ROOT)}")
        if "TODO" in p.read_text(encoding="utf-8-sig"): errors.append(f"unfinished placeholder: {p.relative_to(ROOT)}")
    for p in (ROOT/"rules").glob("*.md"):
        if p.stat().st_size>20*1024: errors.append(f"rule is tutorial-sized: {p.relative_to(ROOT)}")
    result={"status":"ok" if not errors else "fail","errors":errors,"active_skills":len(found)}; print(json.dumps(result,ensure_ascii=False)); return 0 if not errors else 1
if __name__=="__main__": sys.exit(main())
