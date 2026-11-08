from __future__ import annotations
import json, os, re, shutil, tempfile, zipfile
from pathlib import Path

FORBIDDEN_DIRS = {"node_modules", ".git", "screenshots", "screenshot", "test", "tests", "qa", "evidence"}
FORBIDDEN_EXTS = {".exe", ".dll", ".so", ".dylib", ".swf", ".bat", ".sh", ".map"}
FORBIDDEN_FILES = {".DS_Store", "Thumbs.db"}
ALLOWED_CATEGORIES = {"casual","arcade","puzzle","action","rpg","sim","sports","other"}
ALLOWED_ASSET_TYPES = {"image","audio","animation"}
NAME_RE = re.compile(r"^[A-Za-z0-9-]+$")
SEMVER_RE = re.compile(r"^\d+\.\d+\.\d+$")


def load_json(path: Path):
    with path.open("r", encoding="utf-8-sig") as f:
        return json.load(f)


def dir_size(root: Path, exclude_top: set[str] | None = None) -> int:
    exclude_top = exclude_top or set()
    total = 0
    for p in root.rglob("*"):
        if not p.is_file():
            continue
        rel = p.relative_to(root)
        if rel.parts and rel.parts[0] in exclude_top:
            continue
        total += p.stat().st_size
    return total


def human_bytes(n: int) -> str:
    units = ["B","KB","MB","GB"]
    v = float(n)
    for u in units:
        if v < 1024 or u == units[-1]:
            return f"{v:.2f} {u}"
        v /= 1024
    return f"{n} B"


def extract_if_zip(path: Path):
    if path.is_dir():
        return path, None
    if path.suffix.lower() != ".zip":
        raise ValueError("Input must be a game directory or .zip")
    td = Path(tempfile.mkdtemp(prefix="h5audit_"))
    with zipfile.ZipFile(path) as z:
        z.extractall(td)
    children = [p for p in td.iterdir() if p.name not in {"__MACOSX"}]
    if len(children) == 1 and children[0].is_dir():
        return children[0], td
    return td, td


def png_size(path: Path):
    with path.open("rb") as f:
        sig = f.read(24)
    if len(sig) >= 24 and sig[:8] == b"\x89PNG\r\n\x1a\n":
        return int.from_bytes(sig[16:20], "big"), int.from_bytes(sig[20:24], "big")
    return None


def read_text_files(root: Path):
    out = []
    for ext in ("*.html", "*.js", "*.css"):
        for p in root.rglob(ext):
            try:
                out.append((p, p.read_text("utf-8", errors="ignore")))
            except Exception:
                pass
    return out
