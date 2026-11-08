"""Independent three-gate H5 Judge. This module never edits the game under review."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
FINGERPRINT_FIELDS = [
    "input_model", "primary_verbs", "spatial_model", "object_relationships",
    "objective", "failure_pressure", "resource_relationships", "core_loop", "progression",
]
VIEWPORTS = {"320x568", "360x640", "375x667", "390x700", "430x760", "428x926"}


def read(path: Path) -> str:
    return path.read_text(encoding="utf-8-sig") if path.exists() else ""


def issue(code: str, message: str, evidence: str, reproduce: str, retest: str) -> dict:
    return {"code": code, "message": message, "evidence": evidence, "reproduce": reproduce, "retest": retest}


def gate_status(blockers: list, failures: list, unverified: list) -> str:
    if blockers:
        return "BLOCKER"
    if failures:
        return "FAIL"
    if unverified:
        return "UNVERIFIED"
    return "PASS"


def tokens(value) -> set[str]:
    return set(re.findall(r"[a-z0-9_-]+|[\u3400-\u9fff]", json.dumps(value, ensure_ascii=False).lower()))


def fingerprint_score(a: dict, b: dict) -> tuple[float, int, dict]:
    field_scores = {}
    for key in FINGERPRINT_FIELDS:
        left, right = tokens(a.get(key, "")), tokens(b.get(key, ""))
        field_scores[key] = len(left & right) / len(left | right) if left and right else 0
    return round(sum(field_scores.values()) / len(field_scores), 3), sum(v >= 0.8 for v in field_scores.values()), field_scores


def run_originality_db(fp: Path, game_id: str) -> dict:
    command = [
        sys.executable, "-m", "tools.gameplay_allocator.originality_cli", "check",
        "--file", str(fp), "--game-id", game_id, "--limit", "8",
    ]
    process = subprocess.run(command, cwd=ROOT, text=True, capture_output=True, timeout=30)
    try:
        payload = json.loads(process.stdout.strip())
    except json.JSONDecodeError:
        payload = {"status": "error", "error": (process.stderr or process.stdout)[-2000:]}
    payload["exit_code"] = process.returncode
    return payload


def originality(root: Path) -> dict:
    fp = root / "gameplay-fingerprint.json"
    failures, unverified, blockers = [], [], []
    if not fp.exists():
        failures.append(issue("fingerprint_missing", "Missing gameplay-fingerprint.json", str(fp), "List the game root.", "Create and reserve a complete structural fingerprint, then rerun the Judge."))
        return {"status": "FAIL", "blockers": blockers, "failures": failures, "unverified": unverified, "matches": []}
    try:
        current = json.loads(read(fp))
    except Exception as error:
        blockers.append(issue("fingerprint_invalid", f"Invalid gameplay fingerprint: {error}", str(fp), "Parse gameplay-fingerprint.json.", "Repair JSON and rerun originality checks."))
        return {"status": "BLOCKER", "blockers": blockers, "failures": failures, "unverified": unverified, "matches": []}
    missing = [key for key in FINGERPRINT_FIELDS if not current.get(key)]
    if missing:
        failures.append(issue("fingerprint_fields", "Missing structural fields: " + ", ".join(missing), str(fp), "Inspect required fingerprint fields.", "Complete every structural field and rerun similarity checks."))
    game_id = str(current.get("game_id") or current.get("name") or root.name)
    digest = hashlib.sha256(json.dumps({k: current.get(k, "") for k in FINGERPRINT_FIELDS}, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
    matches = []
    registry = ROOT / "knowledge" / "game_design" / "gameplay-registry.jsonl"
    if registry.exists():
        for line_number, line in enumerate(read(registry).splitlines(), 1):
            try:
                other = json.loads(line)
            except json.JSONDecodeError:
                unverified.append(issue("registry_invalid", f"Invalid registry row {line_number}", str(registry), "Parse the JSONL registry.", "Repair the row and rerun originality."))
                continue
            other_id = str(other.get("game_id") or other.get("name") or "")
            if other_id == game_id:
                continue
            score, high, fields = fingerprint_score(current, other)
            matches.append({"game_id": other_id, "name": other.get("name", ""), "path": other.get("path", ""), "score": score, "high_fields": high, "field_scores": fields})
    matches.sort(key=lambda item: item["score"], reverse=True)
    local_blocking = [item for item in matches if item["score"] >= 0.75 or item["high_fields"] >= 4]
    if local_blocking:
        best = local_blocking[0]
        failures.append(issue("local_similarity", f"Structural similarity threshold exceeded by {best['game_id']} (score={best['score']}, high_fields={best['high_fields']})", str(registry), "Compare the nine structural fields.", "Rewrite the core decisions and reserve a new fingerprint."))
    db_check = run_originality_db(fp, game_id)
    if db_check.get("status") == "fail":
        best = (db_check.get("blocking_matches") or [{}])[0]
        failures.append(issue("mysql_similarity", f"MySQL originality registry rejected the design against {best.get('game_id', 'unknown')}", "original_gameplay_registry", "Run originality_cli check with this fingerprint.", "Redesign, reserve a new fingerprint and rerun."))
    elif db_check.get("status") != "ok":
        unverified.append(issue("mysql_unavailable", f"MySQL originality evidence unavailable: {db_check.get('error', 'unknown error')}", "original_gameplay_registry", "Run originality_cli check.", "Restore the registry connection and rerun."))
    return {
        "status": gate_status(blockers, failures, unverified),
        "fingerprint_sha256": digest,
        "game_id": game_id,
        "matches": matches[:5],
        "database_check": db_check,
        "blockers": blockers,
        "failures": failures,
        "unverified": unverified,
    }


def has_evidence(text: str, terms: tuple[str, ...]) -> bool:
    lower = text.lower()
    return any(term.lower() in lower for term in terms)


def detected_stage_ids(text: str) -> set[int]:
    found = set()
    for pattern in (r"(?:level|stage|round)\s*[-#：:]?\s*(\d+)", r"第\s*(\d+)\s*关"):
        found.update(int(value) for value in re.findall(pattern, text, re.IGNORECASE))
    # Numbered content-matrix rows are authored stage declarations too.
    for section in re.split(r'^##\s+',text,flags=re.MULTILINE):
        if section.lower().startswith('content matrix'):
            found.update(int(v) for v in re.findall(r'^\s*\|\s*(\d+)\s*\|',section,re.MULTILINE))
    return found


def completeness(root: Path) -> dict:
    design = root / "DESIGN.md"
    text = read(design)
    failures, unverified, blockers = [], [], []
    if not text:
        failures.append(issue("design_missing", "Missing DESIGN.md", str(design), "List the game root.", "Write the full design record and rerun completeness."))
        return {"status": "FAIL", "detected_stages": 0, "blockers": blockers, "failures": failures, "unverified": unverified}
    if len(text) < 1200:
        failures.append(issue("design_short", "DESIGN.md is too short to prove a complete product", str(design), "Measure non-binary design text.", "Document concrete systems, content matrix and completion paths."))
    required = {
        "core_loop": ("核心循环", "core loop", "micro loop"),
        "replayability": ("可玩性", "replayability", "meaningful decision"),
        "rules": ("完整规则", "rules", "rule set"),
        "content_matrix": ("内容矩阵", "content matrix"),
        "items": ("道具", "items", "abilities", "upgrades", "modules"),
        "success": ("成功条件", "success condition", "win condition"),
        "failure": ("失败条件", "failure condition", "lose condition"),
        "completion_paths": ("通关路径", "completion path", "solvability record", "legal path"),
        "replay": ("再次游玩", "replay", "play again"),
    }
    for key, terms in required.items():
        if not has_evidence(text, terms):
            failures.append(issue(f"design_{key}", f"Missing design evidence: {key}", str(design), f"Search DESIGN.md for {', '.join(terms)}.", "Add concrete, implementation-matched evidence and rerun."))
    stages = detected_stage_ids(text)
    endless = has_evidence(text, ("content mode: endless", "无尽模式"))
    if len(stages) < 5 and not endless:
        failures.append(issue("stage_depth", f"Fewer than five authored stages/milestones detected ({len(stages)})", str(design), "Parse Level/Stage/Round headings and matrix rows.", "Author at least five decision-changing milestones and legal paths."))
    matrix_rows = len(re.findall(r"^\s*\|\s*(?:level|stage|round|关卡)?\s*\d+\s*\|", text, re.IGNORECASE | re.MULTILINE))
    if not endless and matrix_rows < 5:
        failures.append(issue("content_matrix_rows", f"Content matrix has fewer than five stage rows ({matrix_rows})", str(design), "Count numbered Markdown table rows.", "Add a five-row matrix covering pressure, layout, interactions and path."))
    return {"status": gate_status(blockers, failures, unverified), "detected_stages": len(stages), "content_matrix_rows": matrix_rows, "blockers": blockers, "failures": failures, "unverified": unverified}


def validate_visual_review(root: Path, path: Path) -> tuple[list, list, list, dict | None]:
    failures, unverified, blockers = [], [], []
    if not path.exists():
        unverified.append(issue("visual_review_missing", "Missing independent visual-review.json", str(path), "List the game root.", "Inspect fresh Judge screenshots and write the review record."))
        return blockers, failures, unverified, None
    try:
        data = json.loads(read(path))
    except Exception as error:
        blockers.append(issue("visual_review_invalid", f"Invalid visual review JSON: {error}", str(path), "Parse visual-review.json.", "Repair the evidence record and rerun."))
        return blockers, failures, unverified, None
    for key in ("reviewer", "reviewed_at", "screenshots", "viewports", "screens", "findings"):
        if key not in data:
            unverified.append(issue("visual_review_field", f"visual-review.json missing {key}", str(path), "Inspect required evidence fields.", "Add the field after reviewing actual screenshots."))
    if data.get("reviewer_role") != "independent-judge":
        unverified.append(issue("visual_reviewer_role", "Visual review is not marked as independent-judge", str(path), "Inspect reviewer_role.", "Have a separate Judge inspect fresh screenshots."))
    screenshots = data.get("screenshots", []) if isinstance(data.get("screenshots"), list) else []
    if not screenshots:
        unverified.append(issue('visual_screenshots_empty','No actual screenshots reviewed',str(path),'Read screenshots.','Review actual captures.'))
    capture_map = {}
    if (root/'qa-scenarios.json').exists():
        try:
            capture_file=Path(data['capture_manifest'])
            raw=capture_file.read_bytes()
            capture=json.loads(raw)
            from tools.qa.evidence import content_hash
            if hashlib.sha256(raw).hexdigest()!=data.get('capture_manifest_sha256') or capture.get('content_sha256')!=content_hash(root): raise ValueError('stale capture manifest')
            capture_map={str(Path(s['file']).resolve()):s for s in capture['screenshots']}
        except (KeyError,ValueError,OSError) as e:
            unverified.append(issue('visual_capture_binding',str(e),str(path),'Verify capture manifest.','Use the current Harness capture manifest.'))
    actual_viewports=set(); actual_screens=set()
    for value in screenshots:
        candidate = Path(value.get('file','') if isinstance(value,dict) else value)
        if not candidate.is_absolute():
            candidate = root / candidate
        if not candidate.is_file():
            unverified.append(issue("visual_screenshot_missing", f"Reviewed screenshot does not exist: {value}", str(path), "Resolve every screenshot path.", "Review and reference fresh existing screenshots."))
        elif (root/'qa-scenarios.json').exists():
            record=capture_map.get(str(candidate.resolve()),{})
            sha=hashlib.sha256(candidate.read_bytes()).hexdigest()
            if not isinstance(value,dict) or value.get('sha256')!=sha or record.get('sha256')!=sha:
                unverified.append(issue('visual_image_binding','Screenshot does not match capture evidence',str(candidate),'Check image SHA256.','Review fresh captured images.'))
            else:
                actual_viewports.add(record.get('viewport')); actual_screens.add(record.get('screen'))
    if (root/'qa-scenarios.json').exists() and (not VIEWPORTS.issubset(actual_viewports) or not {'home','play','complex','lose','final'}.issubset(actual_screens)):
        unverified.append(issue('visual_capture_coverage','Actual captures do not cover required views/states',str(path),'Check capture records.','Inspect required views and states.'))
    if not VIEWPORTS.issubset(set(data.get("viewports", []))):
        unverified.append(issue("visual_viewports", "Visual review does not cover all six production viewports", str(path), "Compare viewports with MOBILE_REQUIREMENTS.md.", "Inspect all six sizes and update the record."))
    findings = data.get("findings", [])
    if not isinstance(findings, list):
        blockers.append(issue("visual_findings_invalid", "Visual findings must be an array", str(path), "Parse findings.", "Repair the evidence format."))
    elif findings:
        failures.append(issue("visual_findings", f"Independent review contains {len(findings)} unresolved finding(s)", str(path), "Read each finding and its screenshot.", "Fix every finding and conduct a fresh independent review."))
    required_screens = {"home", "play", "complex", "lose", "final"}
    if not required_screens.issubset(set(data.get("screens", []))):
        unverified.append(issue("visual_states", "Visual review misses one or more required states", str(path), "Compare screens with home/play/complex/lose/final.", "Capture and inspect every required state."))
    return blockers, failures, unverified, data


def run_harness(root: Path, evidence_dir: Path) -> dict:
    harness_dir = evidence_dir / "harness"
    command = ["node", str(ROOT / "tools/harness/run-harness.mjs"), "--root", str(root), "--marker", root.name, "--out", str(harness_dir)]
    process = subprocess.run(command, cwd=ROOT, text=True, capture_output=True, timeout=240)
    verdict_path = harness_dir / "harness-verdict.json"
    gate_path = harness_dir / "gate-report.json"
    result = {"harness_exit": process.returncode, "verdict_path": str(verdict_path), "gate_path": str(gate_path), "stdout": process.stdout[-3000:], "stderr": process.stderr[-3000:]}
    if verdict_path.exists():
        try:
            result["verdict"] = json.loads(read(verdict_path))
        except json.JSONDecodeError as error:
            result["parse_error"] = str(error)
        gate = subprocess.run(["node", str(ROOT / "tools/harness/gate.mjs"), str(verdict_path)], cwd=ROOT, text=True, capture_output=True, timeout=60)
        result["gate_exit"] = gate.returncode
        try:
            result["gate"] = json.loads(gate.stdout)
            gate_path.write_text(json.dumps(result["gate"], ensure_ascii=False, indent=2), encoding="utf-8")
        except json.JSONDecodeError:
            result["gate_raw"] = gate.stdout[-5000:]
    return result


def run_package_audit(root: Path, evidence_dir: Path) -> dict:
    output = evidence_dir / "package-audit.json"
    command = ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(ROOT / "tools/Test-GamePackage.ps1"), "-GameRoot", str(root), "-OutputFile", str(output)]
    process = subprocess.run(command, cwd=ROOT, text=True, capture_output=True, timeout=120)
    result = {"exit_code": process.returncode, "report_path": str(output), "stdout": process.stdout[-3000:], "stderr": process.stderr[-3000:]}
    if output.exists():
        try:
            result["report"] = json.loads(read(output))
        except json.JSONDecodeError as error:
            result["parse_error"] = str(error)
    return result


def product(root: Path, harness: dict | None, package: dict, visual_review_path: Path) -> dict:
    failures, unverified, blockers = [], [], []
    index = root / "index.html"
    if not index.exists():
        blockers.append(issue("entry_missing", "Missing index.html", str(index), "Open the package root.", "Restore the sole root entry and rerun all product checks."))
    html = read(index)
    if html and not any(value in html for value in ("window.render_game_to_text", "window.__gameTest")):
        blockers.append(issue("hooks_missing", "Missing deterministic test hooks", str(index), "Search runtime source for window.__gameTest.", "Implement GameTest v3 and rerun Harness."))
    if re.search(r"[\u3400-\u9fff]", re.sub(r"<!--.*?-->|/\*.*?\*/", "", html, flags=re.DOTALL)):
        failures.append(issue("cjk_source", "Player runtime source contains CJK text; confirm no player-visible leakage", str(index), "Search executable strings in index.html.", "Replace player-visible strings with English and rerun browser text scan."))
    for required in ("manifest.json", "asset_map.json", "game_config.json", "icon.png", "cover/poster.jpg"):
        if not (root / required).exists():
            blockers.append(issue("package_file_missing", f"Missing required package file: {required}", str(root / required), "List the package root.", "Add the official file and rerun package audit."))
    visual_b, visual_f, visual_u, visual = validate_visual_review(root, visual_review_path)
    if (root/'qa-scenarios.json').exists():
        from tools.qa.evidence import content_hash
        current_hash=content_hash(root)
        if visual and visual.get('content_sha256')!=current_hash:
            visual_u.append(issue('visual_stale','Visual review does not match current game content',str(visual_review_path),'Compare content hash.','Review fresh screenshots for this build.'))
        if harness and harness.get('verdict',{}).get('content_sha256')!=current_hash:
            unverified.append(issue('harness_stale','Harness does not match current game content',str(root),'Compare content hash.','Run the Harness again.'))
    blockers.extend(visual_b); failures.extend(visual_f); unverified.extend(visual_u)
    package_report = package.get("report")
    if not package_report:
        unverified.append(issue("package_unverified", "Official package scanner did not produce readable evidence", package.get("report_path", ""), "Run Test-GamePackage.ps1.", "Repair the package/scanner and rerun."))
    elif package_report.get("status") != "PASS":
        failures.append(issue("package_fail", f"Package scanner reported {len(package_report.get('failures', []))} hard failure(s)", package.get("report_path", ""), "Read package-audit.json failures.", "Repair all package failures and rerun the scanner."))
    if harness is None:
        unverified.append(issue("harness_not_run", "Browser Harness was not requested", "tools/harness", "Run Judge with --harness.", "Run fresh six-viewport, input, audio, offline and flow evidence."))
    else:
        verdict = harness.get("verdict")
        gate = harness.get("gate")
        if not verdict:
            blockers.append(issue("harness_missing", "Harness did not produce a readable verdict", harness.get("verdict_path", ""), "Run run-harness.mjs.", "Repair the runtime/harness and rerun."))
        elif verdict.get("harnessError") or verdict.get("pageErrors") or verdict.get("consoleErrors") or verdict.get("failedRequests"):
            blockers.append(issue("runtime_error", "Harness found runtime, console, page or resource errors", harness.get("verdict_path", ""), "Open harness-verdict.json error arrays.", "Fix all runtime/resource errors and rerun from a clean page."))
        if not gate:
            unverified.append(issue("gate_missing", "Harness gate report is unreadable", harness.get("gate_path", ""), "Run gate.mjs on the fresh verdict.", "Regenerate gate evidence."))
        elif gate.get("verdict") != "PASS":
            failures.append(issue("harness_gate", f"Harness gate failed with {len(gate.get('hardFails', []))} hard failures and {len(gate.get('evidenceGaps', []))} evidence gaps", harness.get("gate_path", ""), "Read gate hardFails and evidenceGaps.", "Repair and rerun the complete Harness; do not reuse old screenshots."))
    return {
        "status": gate_status(blockers, failures, unverified),
        "blockers": blockers,
        "failures": failures,
        "unverified": unverified,
        "visual_review": visual,
        "package_audit": package,
        "harness": harness,
    }


def resolve_outputs(value: str) -> tuple[Path, Path, Path]:
    requested = Path(value).resolve()
    if requested.suffix.lower() == ".json":
        return requested.parent, requested, requested.with_suffix(".md")
    return requested, requested / "judge-report.json", requested / "judge-report.md"


def markdown(report: dict) -> str:
    lines = [f"# H5 Judge Report: {Path(report['root']).name}", "", f"Overall: **{report['status']}**", "", f"Generated: {report['generated_at']}", ""]
    for name, gate in report["gates"].items():
        lines.extend([f"## {name.replace('_', ' ').title()}: {gate['status']}", ""])
        entries = [("BLOCKER", gate.get("blockers", [])), ("FAIL", gate.get("failures", [])), ("UNVERIFIED", gate.get("unverified", []))]
        if all(not values for _, values in entries):
            lines.extend(["- PASS: all required evidence is present.", ""])
        for label, values in entries:
            for item in values:
                lines.extend([
                    f"- {label} `{item['code']}`: {item['message']}",
                    f"  - Evidence: `{item['evidence']}`",
                    f"  - Reproduce: {item['reproduce']}",
                    f"  - Retest: {item['retest']}",
                ])
        lines.append("")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--harness", action="store_true")
    parser.add_argument('--harness-evidence',help='Existing Harness verdict; accepted only for the current game content hash')
    parser.add_argument("--visual-review", help="Independent visual review JSON outside the release package; defaults to <out>/visual-review.json")
    args = parser.parse_args()
    root = Path(args.root).resolve()
    evidence, json_out, md_out = resolve_outputs(args.out)
    evidence.mkdir(parents=True, exist_ok=True)
    harness = run_harness(root, evidence) if args.harness else None
    if args.harness_evidence:
        from tools.qa.evidence import content_hash
        verdict_path=Path(args.harness_evidence).resolve()
        verdict=json.loads(read(verdict_path))
        if verdict.get('content_sha256')!=content_hash(root): raise ValueError('stale Harness evidence')
        process=subprocess.run(['node',str(ROOT/'tools/harness/gate.mjs'),str(verdict_path)],cwd=ROOT,text=True,capture_output=True,timeout=60)
        harness={'verdict':verdict,'verdict_path':str(verdict_path),'gate':json.loads(process.stdout),'gate_exit':process.returncode,'gate_path':str(verdict_path.parent/'gate-report.json')}
    package = run_package_audit(root, evidence)
    visual_review_path = Path(args.visual_review).resolve() if args.visual_review else evidence / "visual-review.json"
    report = {
        "schema": "h5-judge/v2",
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "root": str(root),
        "gates": {},
    }
    from tools.qa.evidence import content_hash
    report['content_sha256']=content_hash(root)
    report["gates"]["originality"] = originality(root)
    report["gates"]["completeness"] = completeness(root)
    report["gates"]["product_quality"] = product(root, harness, package, visual_review_path)
    statuses = [gate["status"] for gate in report["gates"].values()]
    report["status"] = "BLOCKER" if "BLOCKER" in statuses else "FAIL" if "FAIL" in statuses else "UNVERIFIED" if "UNVERIFIED" in statuses else "PASS"
    json_out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    md_out.write_text(markdown(report), encoding="utf-8")
    print(json.dumps({"status": report["status"], "json": str(json_out), "markdown": str(md_out)}, ensure_ascii=False))
    return 0 if report["status"] == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
