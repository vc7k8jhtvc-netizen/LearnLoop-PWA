"""Shared helpers for PDF extraction scripts: newline normalization and atomic file writes."""

from __future__ import annotations

import os
import shutil
import sys
import tempfile
from pathlib import Path


def normalize_newlines(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\r", "\n")


def atomic_write_lf(path: Path, text: str) -> None:
    """Writes LF-normalized text to `path` via a temp file + atomic replace."""
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(normalize_newlines(text))
        os.replace(tmp_name, path)
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)


def replace_files_atomically(replacements: list[tuple[Path, str]]) -> None:
    """Replaces several files as one transaction, rolling back earlier targets if a later write fails."""
    staged: list[tuple[Path, Path, Path, bool]] = []
    replaced: list[tuple[Path, Path, bool]] = []
    retained: set[Path] = set()
    try:
        for target, content in replacements:
            target.parent.mkdir(parents=True, exist_ok=True)
            directory = Path(tempfile.mkdtemp(prefix=".learnloop-", dir=target.parent))
            backup = directory / "original"
            replacement = directory / "replacement"
            existed = target.exists()
            staged.append((target, backup, replacement, existed))
            if existed:
                shutil.copy2(target, backup)
            replacement.write_text(normalize_newlines(content), encoding="utf-8", newline="\n")
        for target, backup, replacement, existed in staged:
            os.replace(replacement, target)
            replaced.append((target, backup, existed))
    except BaseException:
        for target, backup, existed in reversed(replaced):
            try:
                if existed:
                    if not backup.exists():
                        raise OSError("backup missing")
                    os.replace(backup, target)
                else:
                    target.unlink(missing_ok=True)
            except OSError as error:
                retained.add(backup.parent)
                print(f"[ERROR] 恢复 {target} 失败，请从 {backup} 恢复: {error}", file=sys.stderr)
        raise
    finally:
        for _, backup, _, _ in staged:
            if backup.parent not in retained and backup.parent.exists():
                shutil.rmtree(backup.parent, ignore_errors=True)
