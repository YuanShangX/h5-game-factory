"""Cross-language content hashes bind evidence to the exact game under review."""
import hashlib
from pathlib import Path

def content_hash(root):
    root=Path(root).resolve()
    if not root.is_dir(): raise ValueError('game root is not a directory')
    rows=[]
    for p in sorted(root.rglob('*'),key=lambda p:p.relative_to(root).as_posix()):
        if p.is_file() and not any(x in {'.git','node_modules','__pycache__'} for x in p.relative_to(root).parts):
            rows.append(p.relative_to(root).as_posix()+'\0'+hashlib.sha256(p.read_bytes()).hexdigest()+'\n')
    return hashlib.sha256(''.join(rows).encode('utf-8')).hexdigest()
