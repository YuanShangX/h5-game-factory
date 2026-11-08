"""Atomically allocate an unused creative-game idea from a CSV file.

The allocator is intentionally small and dependency-free so it can be called by
several AI workers at the same time::

    python tools/creative_game_allocator.py
    python tools/creative_game_allocator.py "D:\\path\\创意玩法清单.csv"

Each invocation holds an inter-process lock while it reads the CSV, chooses the
first row whose ``调用次数`` is exactly ``0``, increments that value, and
atomically replaces the CSV.  The JSON object printed to stdout contains only
the updated row's ``序号`` and ``创意描述`` fields.  When no zero-count row
remains, the process prints ``null`` and still exits successfully.

The source CSV may be UTF-8 (with or without BOM) or GB18030/GBK.  The current
project CSV is GBK, so this is detected and preserved on write.
"""

from __future__ import annotations

import argparse
import codecs
import csv
import hashlib
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import time


COUNT_COLUMN = "调用次数"
ID_COLUMN = "序号"
DESCRIPTION_COLUMN = "创意描述"
DEFAULT_CSV = (
    Path(__file__).resolve().parents[1] / "玩法清单" / "创意玩法清单.csv"
)


class AllocatorError(RuntimeError):
    """Base class for expected allocator failures."""


class CsvFormatError(AllocatorError):
    """Raised when the input does not have the expected CSV structure."""


class LockTimeoutError(AllocatorError):
    """Raised when another allocator keeps the lock for too long."""


class _FileLock:
    """A process and thread safe lock.

    Windows uses a named kernel mutex, which is released automatically if a
    worker crashes.  POSIX uses an atomic lock directory and a five-minute
    stale grace period for the uncommon hard-crash case.
    """

    _thread_guard = threading.Lock()
    _thread_locks: dict[str, threading.Lock] = {}

    def __init__(self, target: Path, timeout: float = 30.0) -> None:
        self.target = target
        self.lock_path = target.with_name(target.name + ".allocator.lock")
        self.timeout = max(0.0, timeout)
        self._thread_lock: threading.Lock | None = None
        self._locked = False
        self._mutex_handle = None
        self._kernel32 = None

    def __enter__(self) -> "_FileLock":
        key = os.path.normcase(str(self.lock_path.resolve()))
        with self._thread_guard:
            self._thread_lock = self._thread_locks.setdefault(key, threading.Lock())

        acquired = self._thread_lock.acquire(timeout=self.timeout)
        if not acquired:
            raise LockTimeoutError(
                f"Timed out waiting for allocator lock: {self.lock_path}"
            )

        try:
            if os.name == "nt":
                self._acquire_windows_mutex()
            else:
                self._acquire_directory()
            return self
        except Exception:
            self._release_thread()
            raise

    def _acquire_windows_mutex(self) -> None:
        import ctypes

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel32.CreateMutexW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_wchar_p]
        kernel32.CreateMutexW.restype = ctypes.c_void_p
        kernel32.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
        kernel32.WaitForSingleObject.restype = ctypes.c_ulong
        kernel32.ReleaseMutex.argtypes = [ctypes.c_void_p]
        kernel32.ReleaseMutex.restype = ctypes.c_int
        kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
        kernel32.CloseHandle.restype = ctypes.c_int

        canonical_target = os.path.normcase(str(self.target.resolve()))
        digest = hashlib.sha256(canonical_target.encode("utf-8")).hexdigest()
        name = f"Local\\H5GameCreativeAllocator-{digest}"
        handle = kernel32.CreateMutexW(None, False, name)
        if not handle:
            error = ctypes.get_last_error()
            raise AllocatorError(f"Cannot create Windows allocator mutex ({error})")

        timeout_ms = min(int(self.timeout * 1000), 0xFFFFFFFF)
        result = kernel32.WaitForSingleObject(handle, timeout_ms)
        if result in (0x00000000, 0x00000080):  # WAIT_OBJECT_0 / WAIT_ABANDONED
            self._kernel32 = kernel32
            self._mutex_handle = handle
            self._locked = True
            return

        kernel32.CloseHandle(handle)
        if result == 0x00000102:  # WAIT_TIMEOUT
            raise LockTimeoutError(
                f"Timed out waiting for allocator mutex: {self.target}"
            )
        raise AllocatorError(f"Cannot wait for Windows allocator mutex (0x{result:x})")

    def _acquire_directory(self) -> None:
        deadline = time.monotonic() + self.timeout
        while True:
            try:
                self.lock_path.mkdir()
                self._locked = True
                return
            except FileExistsError:
                if self._is_stale():
                    self._remove_stale_lock()
                    continue
                if time.monotonic() >= deadline:
                    raise LockTimeoutError(
                        f"Timed out waiting for allocator lock: {self.lock_path}"
                    )
                time.sleep(min(0.05, max(0.001, deadline - time.monotonic())))

    def _is_stale(self) -> bool:
        """Return true for a lock directory abandoned for five minutes."""

        try:
            age = time.time() - self.lock_path.stat().st_mtime
        except OSError:
            return False
        # Allocation is normally a sub-second operation.  A five-minute grace
        # period prevents a live, slow worker from being evicted while still
        # allowing eventual recovery after a hard process or machine failure.
        return age > 300

    def _remove_stale_lock(self) -> None:
        try:
            self.lock_path.rmdir()
        except (FileNotFoundError, OSError):
            # Another waiter may have removed it or the owner may have released
            # it between the stale check and this cleanup attempt.
            pass

    def _release_thread(self) -> None:
        if self._thread_lock is not None:
            self._thread_lock.release()
            self._thread_lock = None

    def __exit__(self, exc_type, exc_value, traceback) -> None:
        try:
            if self._locked:
                if self._mutex_handle is not None:
                    self._kernel32.ReleaseMutex(self._mutex_handle)
                    self._kernel32.CloseHandle(self._mutex_handle)
                    self._mutex_handle = None
                else:
                    try:
                        self.lock_path.rmdir()
                    except (FileNotFoundError, OSError):
                        # A waiter may have reclaimed an old lock directory, or
                        # a process may have been interrupted during cleanup.
                        pass
        finally:
            self._locked = False
            self._release_thread()


def _detect_encoding(raw: bytes) -> str:
    """Find an encoding that decodes the file and exposes the expected header."""

    candidates: list[str] = []
    if raw.startswith(codecs.BOM_UTF8):
        candidates.append("utf-8-sig")
    elif raw.startswith(codecs.BOM_UTF16_LE) or raw.startswith(codecs.BOM_UTF16_BE):
        candidates.extend(("utf-16",))
    candidates.extend(("utf-8", "gb18030"))

    seen: set[str] = set()
    for encoding in candidates:
        if encoding in seen:
            continue
        seen.add(encoding)
        try:
            text = raw.decode(encoding)
        except UnicodeDecodeError:
            continue
        try:
            header = next(csv.reader(io.StringIO(text, newline="")))
        except (csv.Error, StopIteration):
            continue
        if COUNT_COLUMN in header:
            return encoding

    raise CsvFormatError(
        f"Could not decode {COUNT_COLUMN!r} header as UTF-8 or GB18030/GBK"
    )


def _line_terminator(text: str) -> str:
    if "\r\n" in text:
        return "\r\n"
    if "\r" in text:
        return "\r"
    return "\n"


def _read_rows(path: Path) -> tuple[str, str, list[str], list[dict[str, str]]]:
    try:
        raw = path.read_bytes()
    except OSError as exc:
        raise AllocatorError(f"Cannot read CSV {path}: {exc}") from exc

    encoding = _detect_encoding(raw)
    text = raw.decode(encoding)
    try:
        reader = csv.DictReader(io.StringIO(text, newline=""))
        fieldnames = reader.fieldnames
        if not fieldnames or COUNT_COLUMN not in fieldnames:
            raise CsvFormatError(f"CSV is missing the {COUNT_COLUMN!r} column")

        rows: list[dict[str, str]] = []
        for row in reader:
            if row is None:
                continue
            if None in row:
                raise CsvFormatError("CSV contains a row with too many columns")
            if any(value is None for value in row.values()):
                raise CsvFormatError("CSV contains a row with too few columns")
            rows.append({name: row[name] for name in fieldnames})
    except csv.Error as exc:
        raise CsvFormatError(f"Invalid CSV syntax in {path}: {exc}") from exc

    return encoding, _line_terminator(text), list(fieldnames), rows


def _write_rows(
    path: Path,
    encoding: str,
    line_terminator: str,
    fieldnames: list[str],
    rows: list[dict[str, str]],
) -> None:
    output = io.StringIO(newline="")
    writer = csv.DictWriter(
        output,
        fieldnames=fieldnames,
        lineterminator=line_terminator,
        extrasaction="raise",
    )
    writer.writeheader()
    writer.writerows(rows)
    payload = output.getvalue().encode(encoding)

    temporary_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="wb",
            prefix=f".{path.name}.",
            suffix=".tmp",
            dir=path.parent,
            delete=False,
        ) as temporary:
            temporary_path = Path(temporary.name)
            temporary.write(payload)
            temporary.flush()
            os.fsync(temporary.fileno())

        os.replace(temporary_path, path)
        temporary_path = None
    finally:
        if temporary_path is not None:
            try:
                temporary_path.unlink()
            except FileNotFoundError:
                pass


def allocate_one(
    csv_path: str | os.PathLike[str] | None = None,
    *,
    lock_timeout: float = 30.0,
) -> dict[str, object]:
    """Reserve and return one row whose call count is exactly ``0``.

    The returned envelope is stable for both Python callers and the CLI::

        {
          "allocated": true,
          "source": "...absolute path...",
          "row_index": 1,
          "previous_call_count": 0,
          "call_count": 1,
          "row": {"序号": "16", "创意描述": "...", "调用次数": "1"}
        }

    ``allocated`` is false when the file has no exact-zero row left.  No write
    occurs in that case.
    """

    path = Path(csv_path) if csv_path is not None else DEFAULT_CSV
    path = path.expanduser().resolve()
    if not path.is_file():
        raise AllocatorError(f"CSV does not exist: {path}")

    with _FileLock(path, timeout=lock_timeout):
        encoding, terminator, fieldnames, rows = _read_rows(path)
        for index, row in enumerate(rows, start=1):
            value = row[COUNT_COLUMN]
            # Deliberately strict: blank, "00", "0.0", and other values are
            # not eligible.  Only the CSV value 0 (with surrounding whitespace)
            # can be allocated, as requested.
            if value.strip() != "0":
                continue

            row[COUNT_COLUMN] = "1"
            _write_rows(path, encoding, terminator, fieldnames, rows)
            return {
                "allocated": True,
                "source": str(path),
                "row_index": index,
                "previous_call_count": 0,
                "call_count": 1,
                "row": {name: row[name] for name in fieldnames},
            }

    return {
        "allocated": False,
        "source": str(path),
        "row_index": None,
        "previous_call_count": None,
        "call_count": None,
        "row": None,
    }


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Atomically claim the first creative-game CSV row with 调用次数=0."
    )
    parser.add_argument(
        "csv_path",
        nargs="?",
        type=Path,
        default=DEFAULT_CSV,
        help=f"CSV path (default: {DEFAULT_CSV})",
    )
    parser.add_argument(
        "--lock-timeout",
        type=float,
        default=30.0,
        help="Seconds to wait for another allocator (default: 30)",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    # Emit machine-readable UTF-8 even when Python inherits a GBK Windows
    # console encoding.  This keeps Chinese row fields intact for AI callers.
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            reconfigure(encoding="utf-8")

    args = _build_parser().parse_args(argv)
    try:
        result = allocate_one(args.csv_path, lock_timeout=args.lock_timeout)
    except (AllocatorError, OSError, UnicodeError, csv.Error) as exc:
        print(
            json.dumps(
                {"allocated": False, "source": str(args.csv_path), "error": str(exc)},
                ensure_ascii=False,
            ),
            file=sys.stderr,
        )
        return 2

    # The command-line contract intentionally returns only the two fields an AI
    # worker needs.  Allocation metadata remains available from allocate_one()
    # for callers that import the module directly.
    if result["allocated"]:
        row = result["row"]
        output = {
            ID_COLUMN: row[ID_COLUMN],
            DESCRIPTION_COLUMN: row[DESCRIPTION_COLUMN],
        }
    else:
        output = None
    print(json.dumps(output, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
