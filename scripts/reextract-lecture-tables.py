#!/usr/bin/env python3
"""
Issue #16 (Plan A): Geometry-based 2026 lecture PDF table re-extractor.

Uses pdfplumber vector ruling lines, fake-bold char deduplication, and
cell bounding boxes to rebuild structured tables (`LectureBlock.table`)
and clean backward-compatible Markdown (`LectureBlock.text`) for
`fire_technical_lectures.json` and `fire_comprehensive_lectures.json`,
while guaranteeing zero drift on `kpId`, `section.id`, `page`, and
`linkedQuestionId`.

Usage:
  python3 -m pip install -r scripts/requirements.txt
  python3 scripts/reextract-lecture-tables.py \
    --technical-pdf "/path/to/2026-《消防安全技术实务》教材精讲班-黄明峰-.pdf" \
    --comprehensive-pdf "/path/to/2026-《消防安全技术综合能力》教材精讲班-黄明峰-.pdf" \
    --force
  npm run data:sync
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "lib"))
from lecture_tables import prepare_lecture_pack, replace_prepared_packs  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="基于 2026 原讲义 PDF 矢量框线全量重抽讲义结构化表格")
    parser.add_argument("--technical-pdf", type=Path, help="《消防安全技术实务》2026 教材精讲班 PDF 路径")
    parser.add_argument("--comprehensive-pdf", type=Path, help="《消防安全技术综合能力》2026 教材精讲班 PDF 路径")
    parser.add_argument("--data-dir", type=Path, default=Path("public/data"), help="数据目录（默认 public/data）")
    parser.add_argument("--dry-run", action="store_true", help="仅检测匹配率，不回写 JSON")
    parser.add_argument("--force", action="store_true", help="显式确认覆盖已有人工校对过的讲义表格")
    args = parser.parse_args()

    if not args.technical_pdf and not args.comprehensive_pdf:
        parser.error("请至少提供 --technical-pdf 或 --comprehensive-pdf 之一")

    jobs = []
    if args.technical_pdf:
        jobs.append(("fire_technical", args.data_dir / "fire_technical_lectures.json", args.technical_pdf))
    if args.comprehensive_pdf:
        jobs.append(("fire_comprehensive", args.data_dir / "fire_comprehensive_lectures.json", args.comprehensive_pdf))

    for _, pack_path, pdf_path in jobs:
        if not pdf_path.is_file():
            print(f"[ERROR] 未找到 PDF 文件: {pdf_path}", file=sys.stderr)
            return 1
        if not pack_path.is_file():
            print(f"[ERROR] 未找到讲义包文件: {pack_path}", file=sys.stderr)
            return 1
    if not args.dry_run and not args.force:
        print(
            "[ERROR] 目标讲义包已存在，重抽会整表覆盖人工校对过的表格。"
            "\n        请先备份文件并显式传入 --force 确认覆盖，或使用 --dry-run 仅检查匹配率与质量告警。",
            file=sys.stderr,
        )
        return 1
    replacements = []
    for code, pack_path, pdf_path in jobs:
        try:
            stats, content = prepare_lecture_pack(code, pack_path, pdf_path)
        except Exception as error:
            print(f"[ERROR] {pack_path} ← {pdf_path}: {error}", file=sys.stderr)
            return 1
        if stats["matched"]:
            replacements.append((pack_path, content))
        print(
            f"[{code}] 共 {stats['total']} 张表：成功重抽 {stats['matched']} 张，未匹配 {stats['unmatched']} 张，质量告警 {stats['quality_warnings']} 处"
            + (" (dry-run)" if args.dry_run else "")
        )
    if not args.dry_run:
        replace_prepared_packs(replacements)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
