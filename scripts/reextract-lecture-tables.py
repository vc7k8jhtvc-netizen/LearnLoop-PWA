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
    --comprehensive-pdf "/path/to/2026-《消防安全技术综合能力》教材精讲班-黄明峰-.pdf"
  npm run data:sync
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
import tempfile
import unicodedata
from dataclasses import dataclass
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any

KEY_VALUE_LABELS = {
    "定义",
    "意义",
    "概念",
    "原理",
    "特点",
    "特征",
    "分类",
    "应用",
    "作用",
    "组成",
    "要求",
    "条件",
    "方法",
    "措施",
    "规定",
    "原则",
    "设置位置",
    "设置要求",
    "数量",
    "间距",
    "举例",
    "备注",
    "说明",
    "范围",
    "适用范围",
    "检查内容",
    "检查方法",
    "安装要求",
    "调试要求",
    "维护管理",
}

CAPTION_RE = re.compile(r"^(?:表\s*\d+[-—.]\d+(?:[-—.]\d+)?|附表\s*\d+)")
LIST_ITEM_START_RE = re.compile(r"^(?:\d+[.．、）)]|[（(]\d+[)）]|[①-⑩]|[A-Za-z][.．、])")
BROKEN_NUM_SPACE_RE = re.compile(r"(?<=\d)\s+(?=\d)")
CJK_SPACE_RE = re.compile(r"(?<=[\u4e00-\u9fff，。；：、（）《》【】])\s+(?=[\u4e00-\u9fff，。；：、（）《》【】])")
DOUBLE_SEMICOLON_RE = re.compile(r"[；;]{2,}")
LEADING_PUNCT_RE = re.compile(r"^[、，。；：！？）》】]")


@dataclass
class ExtractedTable:
    page: int
    bbox: tuple[float, float, float, float]
    caption: str
    table_data: dict[str, Any]
    markdown: str
    plain_text: str


def clean_cell_text(raw: str) -> str:
    if not raw:
        return ""
    lines = [ln.strip() for ln in raw.replace("\r\n", "\n").split("\n") if ln.strip()]
    if not lines:
        return ""
    merged_lines: list[str] = []
    for ln in lines:
        ln = CJK_SPACE_RE.sub("", ln)
        ln = BROKEN_NUM_SPACE_RE.sub("", ln)
        if not merged_lines:
            merged_lines.append(ln)
            continue
        if LIST_ITEM_START_RE.match(ln):
            merged_lines.append(ln)
            continue
        prev = merged_lines[-1]
        if re.search(r"[A-Za-z0-9]$", prev) and re.match(r"^[A-Za-z]", ln):
            merged_lines[-1] = prev + " " + ln
        else:
            merged_lines[-1] = prev + ln

    merged = "\n".join(merged_lines)
    merged = BROKEN_NUM_SPACE_RE.sub("", merged)
    merged = DOUBLE_SEMICOLON_RE.sub("；", merged)
    merged = merged.replace("％", "%").replace("／", "/")
    merged = re.sub(r"[ \t]{2,}", " ", merged).strip()
    return merged


def cluster_coords(values: list[float], tol: float = 2.5) -> list[float]:
    if not values:
        return []
    sorted_vals = sorted(values)
    clusters: list[list[float]] = [[sorted_vals[0]]]
    for v in sorted_vals[1:]:
        if v - clusters[-1][-1] <= tol:
            clusters[-1].append(v)
        else:
            clusters.append([v])
    return [sum(c) / len(c) for c in clusters]


def find_nearest_index(grid: list[float], value: float) -> int:
    return min(range(len(grid)), key=lambda i: abs(grid[i] - value))


def is_key_value_table(rows: list[dict[str, Any]]) -> bool:
    if not rows:
        return False
    if len(rows) == 1:
        return len(rows[0]["cells"]) >= 2
    if not all(len(r["cells"]) == 2 and r["cells"][0].get("colSpan", 1) == 1 for r in rows):
        return False
    first_col_texts = [r["cells"][0]["text"].replace("\n", "").strip() for r in rows]
    second_col_texts = [r["cells"][1]["text"].replace("\n", "").strip() for r in rows]
    if any(not t or len(t) > 22 for t in first_col_texts):
        return False
    label_hits = sum(1 for t in first_col_texts if t in KEY_VALUE_LABELS)
    avg_right_len = sum(len(t) for t in second_col_texts) / len(second_col_texts)
    if label_hits >= 1 and (len(second_col_texts[0]) >= 14 or avg_right_len >= 16):
        return True
    if len(second_col_texts[0]) >= 22 and first_col_texts[0] not in {
        "类型",
        "分类",
        "类别",
        "名称",
        "项目",
        "序号",
        "构件名称",
        "场所",
    }:
        return True
    return False


def _rem_row0_looks_like_header(rem_cells: list[dict[str, Any]], total_rows: int) -> bool:
    if len(rem_cells) < 2:
        return False
    for c in rem_cells:
        txt = c["text"].replace("\n", "").strip()
        if int(c.get("rowSpan", 1)) >= total_rows:
            return False
        if len(txt) > 18:
            return False
        if LIST_ITEM_START_RE.match(txt) or "。" in txt or "；" in txt:
            return False
    return True


def build_markdown_fallback(table_data: dict[str, Any]) -> str:
    rows = table_data["rows"]
    if not rows:
        return ""
    occupied: dict[tuple[int, int], str] = {}
    max_cols = 0
    for r_idx, row in enumerate(rows):
        c_cursor = 0
        for cell in row["cells"]:
            while (r_idx, c_cursor) in occupied:
                c_cursor += 1
            rs = int(cell.get("rowSpan", 1))
            cs = int(cell.get("colSpan", 1))
            txt = cell["text"].replace("|", "｜").replace("\n", " ").strip()
            for dr in range(rs):
                for dc in range(cs):
                    occupied[(r_idx + dr, c_cursor + dc)] = txt if (dr == 0 and dc == 0) else ""
            c_cursor += cs
            max_cols = max(max_cols, c_cursor)

    lines: list[str] = []
    if table_data.get("caption"):
        lines.append(table_data["caption"])
        lines.append("")
    if max_cols == 0:
        return "\n".join(lines).strip()

    for r_idx in range(len(rows)):
        vals = [occupied.get((r_idx, c), "") for c in range(max_cols)]
        lines.append("| " + " | ".join(vals) + " |")
        if r_idx == 0:
            lines.append("| " + " | ".join(["---"] * max_cols) + " |")
    return "\n".join(lines).strip()


def table_body_text(rows: list[dict[str, Any]]) -> str:
    return " ".join(c["text"] for row in rows for c in row["cells"] if c["text"])


def extract_caption_above(page: Any, table_bbox: tuple[float, float, float, float]) -> str:
    _, top, _, _ = table_bbox
    search_top = max(0.0, top - 28.0)
    if search_top >= top:
        return ""
    crop = page.crop((0, search_top, page.width, top))
    text = (crop.extract_text() or "").strip()
    if not text:
        return ""
    lines = [clean_cell_text(ln) for ln in text.splitlines() if ln.strip()]
    if not lines:
        return ""
    last_line = lines[-1]
    if CAPTION_RE.match(last_line) and len(last_line) <= 60:
        return last_line
    return ""


def extract_page_tables(raw_page: Any, page_no: int) -> list[ExtractedTable]:
    page = raw_page.dedupe_chars(tolerance=1.2)
    results: list[ExtractedTable] = []
    found = page.find_tables(
        table_settings={
            "vertical_strategy": "lines",
            "horizontal_strategy": "lines",
            "snap_tolerance": 3,
            "join_tolerance": 3,
            "intersection_tolerance": 3,
        }
    )
    for tbl in found:
        cell_bboxes = [c for c in tbl.cells if c is not None]
        if not cell_bboxes:
            continue
        xs = cluster_coords([c[0] for c in cell_bboxes] + [c[2] for c in cell_bboxes])
        ys = cluster_coords([c[1] for c in cell_bboxes] + [c[3] for c in cell_bboxes])
        if len(xs) < 2 or len(ys) < 2:
            continue
        total_cols = len(xs) - 1

        grid_rows: dict[int, list[tuple[int, dict[str, Any]]]] = {}
        seen_anchors: set[tuple[int, int]] = set()
        for cx0, ctop, cx1, cbot in cell_bboxes:
            r0 = find_nearest_index(ys, ctop)
            r1 = find_nearest_index(ys, cbot)
            c0 = find_nearest_index(xs, cx0)
            c1 = find_nearest_index(xs, cx1)
            row_span = max(1, r1 - r0)
            col_span = max(1, c1 - c0)
            if (r0, c0) in seen_anchors:
                continue
            seen_anchors.add((r0, c0))
            cell_crop = page.crop((cx0, ctop, cx1, cbot))
            txt = clean_cell_text(cell_crop.extract_text() or "")
            cell_obj: dict[str, Any] = {"text": txt}
            if row_span > 1:
                cell_obj["rowSpan"] = row_span
            if col_span > 1:
                cell_obj["colSpan"] = col_span
            grid_rows.setdefault(r0, []).append((c0, cell_obj))

        rows: list[dict[str, Any]] = []
        for r_idx in sorted(grid_rows.keys()):
            ordered_cells = [cell for _, cell in sorted(grid_rows[r_idx], key=lambda item: item[0])]
            if any(c["text"] for c in ordered_cells):
                rows.append({"cells": ordered_cells})

        if not rows:
            continue

        caption = extract_caption_above(page, tbl.bbox)
        # Lift full-width top merged title row into caption (e.g. "表3-3-15 洒水喷头类型和场所净空高度")
        if (
            len(rows) >= 2
            and len(rows[0]["cells"]) == 1
            and rows[0]["cells"][0].get("colSpan", 1) >= total_cols
            and len(rows[0]["cells"][0]["text"]) <= 60
        ):
            top_title = rows[0]["cells"][0]["text"].replace("\n", " ").strip()
            if top_title:
                if not caption:
                    caption = top_title
                elif top_title not in caption and caption not in top_title:
                    caption = f"{caption} {top_title}"
                elif len(top_title) > len(caption):
                    caption = top_title
                rows = rows[1:]

        # Handle full-height column-0 sidebar title (rowSpan == len(rows)) to prevent thead/tbody crossing
        sidebar_kv = False
        if (
            len(rows) >= 2
            and len(rows[0]["cells"]) >= 2
            and int(rows[0]["cells"][0].get("rowSpan", 1)) >= len(rows)
        ):
            side_title = rows[0]["cells"][0]["text"].replace("\n", " ").strip()
            rem_row0 = rows[0]["cells"][1:]
            if side_title and len(side_title) <= 40 and _rem_row0_looks_like_header(rem_row0, len(rows)):
                if not caption:
                    caption = side_title
                elif side_title not in caption:
                    caption = f"{caption} · {side_title}"
                rows[0]["cells"] = rem_row0
                total_cols = max(1, total_cols - int(rows[0]["cells"][0].get("colSpan", 1) if False else 1))
            else:
                sidebar_kv = True

        # Detect row-0 data rows (numbered lists or long prose paragraphs in 2-cell/3-cell rows)
        row0_cells = rows[0]["cells"]
        row0_is_data = (
            any(LIST_ITEM_START_RE.match(c["text"].strip()) for c in row0_cells)
            or (
                len(row0_cells) == 2
                and len(row0_cells[1]["text"]) >= 28
                and any(p in row0_cells[1]["text"] for p in ("。", "；", "，"))
            )
            or (
                not any(int(c.get("colSpan", 1)) > 1 for c in row0_cells)
                and any(int(c.get("rowSpan", 1)) > 1 for c in row0_cells)
            )
        )

        kv = sidebar_kv or row0_is_data or is_key_value_table(rows)
        table_data: dict[str, Any] = {"rows": rows}
        if caption:
            table_data["caption"] = caption
        if kv:
            table_data["keyValue"] = True
            if sidebar_kv:
                rows[0]["cells"][0]["isHeader"] = True
            elif row0_is_data and not is_key_value_table(rows):
                # Mark short non-list leading labels in col 0 as row headers only when appropriate
                if len(row0_cells) >= 2 and len(row0_cells[0]["text"]) <= 22 and not LIST_ITEM_START_RE.match(row0_cells[0]["text"].strip()):
                    for r in rows:
                        if r["cells"] and len(r["cells"][0]["text"]) <= 22 and not LIST_ITEM_START_RE.match(r["cells"][0]["text"].strip()):
                            r["cells"][0]["isHeader"] = True
            else:
                for r in rows:
                    if r["cells"]:
                        r["cells"][0]["isHeader"] = True
        else:
            header_rows = 1
            # A genuine multi-row column header must have a spanning group header (colSpan > 1) in row 0
            if len(rows) > 2 and any(int(c.get("colSpan", 1)) > 1 for c in rows[0]["cells"]):
                max_row0_span = max(int(c.get("rowSpan", 1)) for c in rows[0]["cells"])
                if max_row0_span <= min(3, len(rows) - 1):
                    header_rows = max(1, max_row0_span)
            # Ensure no cell inside header_rows crosses into tbody
            changed = True
            while changed and header_rows < len(rows):
                changed = False
                for ri in range(header_rows):
                    for c in rows[ri]["cells"]:
                        end_r = ri + int(c.get("rowSpan", 1))
                        if end_r > header_rows:
                            header_rows = end_r
                            changed = True
            if header_rows >= len(rows) or header_rows > 3:
                # Cannot cleanly split thead/tbody without crossing -> render all rows in tbody
                table_data["keyValue"] = True
                if rows[0]["cells"]:
                    rows[0]["cells"][0]["isHeader"] = True
            else:
                for ri in range(header_rows):
                    rows[ri]["isHeader"] = True
                    for c in rows[ri]["cells"]:
                        c["isHeader"] = True

        markdown = build_markdown_fallback(table_data)
        plain_text = table_body_text(rows)
        results.append(
            ExtractedTable(
                page=page_no,
                bbox=tbl.bbox,
                caption=caption,
                table_data=table_data,
                markdown=markdown,
                plain_text=plain_text,
            )
        )
    return results


def normalize_for_similarity(text: str) -> str:
    return re.sub(r"[\s|—\-:：【】表]+", "", text)


def token_overlap_score(target: str, cand: str) -> float:
    if not target or not cand:
        return 0.0
    # Use both SequenceMatcher on prefix and bigram Jaccard for robustness on long / multi-page tables
    seq = SequenceMatcher(None, target[:350], cand[:350]).ratio()
    t_bi = {target[i : i + 2] for i in range(max(0, len(target) - 1))}
    c_bi = {cand[i : i + 2] for i in range(max(0, len(cand) - 1))}
    if not t_bi or not c_bi:
        return seq
    inter = len(t_bi & c_bi)
    contain = inter / min(len(t_bi), len(c_bi))
    return max(seq, 0.55 * contain + 0.45 * (inter / len(t_bi | c_bi)))


def merge_extracted_tables(tables: list[ExtractedTable]) -> ExtractedTable:
    if len(tables) == 1:
        return tables[0]
    first = tables[0]
    merged_rows = [dict(r) for r in first.table_data["rows"]]
    # Append continuation table rows, skipping duplicated header rows if identical to row 0
    first_hdr_texts = [c["text"] for c in merged_rows[0]["cells"]] if merged_rows else []
    for nxt in tables[1:]:
        nxt_rows = nxt.table_data["rows"]
        start_idx = 0
        if nxt_rows and [c["text"] for c in nxt_rows[0]["cells"]] == first_hdr_texts:
            start_idx = 1
        for r in nxt_rows[start_idx:]:
            r_copy = dict(r)
            if not first.table_data.get("keyValue"):
                r_copy.pop("isHeader", None)
                r_copy["cells"] = [
                    {k: v for k, v in c.items() if k != "isHeader"} for c in r_copy["cells"]
                ]
            merged_rows.append(r_copy)
    merged_data: dict[str, Any] = {"rows": merged_rows}
    if first.table_data.get("caption"):
        merged_data["caption"] = first.table_data["caption"]
    if first.table_data.get("keyValue"):
        merged_data["keyValue"] = True
    return ExtractedTable(
        page=first.page,
        bbox=first.bbox,
        caption=first.caption,
        table_data=merged_data,
        markdown=build_markdown_fallback(merged_data),
        plain_text=" ".join(t.plain_text for t in tables),
    )


def caption_id(text: str) -> str:
    match = CAPTION_RE.match(unicodedata.normalize("NFKC", text).strip())
    return re.sub(r"\s+", "", match[0]).replace("—", "-") if match else ""


def column_count(table: ExtractedTable) -> int:
    return max(sum(int(c.get("colSpan", 1)) for c in r["cells"]) for r in table.table_data["rows"])


def first_row(table: ExtractedTable) -> tuple[str, ...]:
    return tuple(normalize_for_similarity(c["text"]) for c in table.table_data["rows"][0]["cells"])


def is_continuation(
    first: ExtractedTable, next_table: ExtractedTable, heights: dict[int, float], target: str
) -> bool:
    if first.bbox[3] < heights[first.page] * 0.75 or next_table.bbox[1] > heights[next_table.page] * 0.20:
        return False
    if column_count(first) != column_count(next_table):
        return False
    first_caption, next_caption = caption_id(first.caption), caption_id(next_table.caption)
    if next_caption and first_caption != next_caption:
        return False
    if not next_caption and (not any(first_row(first)) or first_row(first) != first_row(next_table)):
        return False
    continuation = normalize_for_similarity(next_table.plain_text)
    return token_overlap_score(target, continuation) >= 0.55


def prepare_lecture_pack(code: str, pack_path: Path, pdf_path: Path) -> tuple[dict[str, int], str]:
    try:
        import pdfplumber  # type: ignore
    except ImportError as exc:
        raise SystemExit("缺少依赖 pdfplumber，请先执行: pip install pdfplumber") from exc

    pack = json.loads(pack_path.read_text(encoding="utf-8-sig"))
    if pack.get("schemaVersion") != 1 or pack.get("subjectCode") != code:
        raise ValueError(f"{pack_path}: 讲义科目或版本不符")
    table_blocks: list[tuple[int, str, dict[str, Any]]] = []
    pages_needed: set[int] = set()
    for lec in pack["lectures"]:
        for sec in lec["sections"]:
            for blk in sec["blocks"]:
                if blk.get("kind") == "table":
                    table_blocks.append((lec["kpId"], sec["id"], blk))
                    p = int(blk["page"])
                    for dp in (-1, 0, 1, 2):
                        if p + dp >= 1:
                            pages_needed.add(p + dp)

    extracted_by_page: dict[int, list[ExtractedTable]] = {}
    heights: dict[int, float] = {}
    with pdfplumber.open(str(pdf_path)) as pdf:
        total_pages = len(pdf.pages)
        expected_subject = "消防安全技术实务" if code == "fire_technical" else "消防安全技术综合能力"
        metadata = pdf.metadata or {}
        title = unicodedata.normalize("NFKC", str(metadata.get("Title", "")))
        front_pages = [page.dedupe_chars(tolerance=1.2).extract_text() or "" for page in pdf.pages[:6]]
        cover = unicodedata.normalize("NFKC", "\n".join([title, *front_pages]))
        heading = re.sub(r"\s+", "", title)
        if "消防安全技术" not in heading and front_pages:
            heading = re.sub(r"\s+", "", unicodedata.normalize("NFKC", front_pages[0].partition("\n")[0]))
        filename = unicodedata.normalize("NFKC", pdf_path.stem)
        has_edition_year = re.search(r"(?<!\d)2026(?!\d)", cover) or (
            re.match(r"2026(?!\d)", filename) and str(metadata.get("CreationDate", "")).startswith("D:2026")
        )
        if expected_subject not in heading or not has_edition_year:
            raise ValueError(f"{pdf_path}: 未能从封面、文件名和元数据确认 2026 年《{expected_subject}》")
        if not table_blocks or any(not 1 <= int(blk["page"]) <= total_pages for _, _, blk in table_blocks):
            raise ValueError(f"{pdf_path}: PDF 页码与讲义表格不符")
        for pno in sorted(pages_needed):
            if 1 <= pno <= total_pages:
                page = pdf.pages[pno - 1]
                heights[pno] = page.height
                extracted_by_page[pno] = sorted(extract_page_tables(page, pno), key=lambda table: table.bbox[1])

    used: set[tuple[int, int]] = set()
    matched = 0
    unmatched = 0
    quality_warnings = 0

    for kp_id, sec_id, blk in table_blocks:
        pno = int(blk["page"])
        original_table = blk.get("table") or {}
        caption = original_table.get("caption", "")
        first_line, _, remaining_markdown = blk["text"].strip().partition("\n")
        expected_caption = caption_id(caption) or caption_id(first_line)
        if original_table.get("rows"):
            body = table_body_text(original_table["rows"])
        else:
            body = remaining_markdown if first_line == caption or expected_caption else blk["text"]
        target_norm = normalize_for_similarity(body)
        candidates: list[tuple[float, tuple[int, int], ExtractedTable]] = []

        for cand_page in (pno, pno + 1, pno - 1):
            for idx, ext in enumerate(extracted_by_page.get(cand_page, [])):
                if (cand_page, idx) in used:
                    continue
                cand_norm = normalize_for_similarity(ext.plain_text)
                if not cand_norm:
                    continue
                if expected_caption and caption_id(ext.caption) != expected_caption:
                    continue
                score = token_overlap_score(target_norm, cand_norm)
                if cand_page == pno:
                    score += 0.05
                candidates.append((score, (cand_page, idx), ext))

        exact_on_page = [
            candidate for candidate in candidates
            if candidate[1][0] == pno and candidate[2].table_data == original_table
        ]
        if len(exact_on_page) == 1:
            candidates = exact_on_page
        candidates.sort(key=lambda candidate: candidate[0], reverse=True)
        best_score = candidates[0][0] if candidates else 0
        ambiguous = len(candidates) > 1 and best_score - candidates[1][0] < 0.08
        if best_score < (0.55 if expected_caption else 0.68) or ambiguous:
            unmatched += 1
            print(f"[WARN] 保留原表: kpId={kp_id} sec={sec_id} page=P{pno} best_score={best_score:.2f}")
            continue

        _, best_key, best_ext = candidates[0]
        chosen = [best_ext]
        keys = [best_key]
        next_p = best_key[0] + 1
        if len(target_norm) > len(normalize_for_similarity(best_ext.plain_text)) * 1.25:
            next_list = extracted_by_page.get(next_p, [])
            if not next_list or (next_p, 0) in used or not is_continuation(best_ext, next_list[0], heights, target_norm):
                unmatched += 1
                print(f"[WARN] 续表无法确认，保留原表: kpId={kp_id} sec={sec_id} page=P{pno}")
                continue
            keys.append((next_p, 0))
            chosen.append(next_list[0])
        used.update(keys)
        final_ext = merge_extracted_tables(chosen)
        blk["table"] = final_ext.table_data
        blk["text"] = final_ext.markdown
        matched += 1
        for r in final_ext.table_data["rows"]:
            for c in r["cells"]:
                if LEADING_PUNCT_RE.match(c["text"]) or DOUBLE_SEMICOLON_RE.search(c["text"]):
                    quality_warnings += 1

    return {
        "total": len(table_blocks),
        "matched": matched,
        "unmatched": unmatched,
        "quality_warnings": quality_warnings,
    }, json.dumps(pack, ensure_ascii=False, indent=2, allow_nan=False) + "\n"


def replace_prepared_packs(replacements: list[tuple[Path, str]]) -> None:
    staged: list[tuple[Path, Path, Path]] = []
    replaced: list[tuple[Path, Path]] = []
    retained: set[Path] = set()
    try:
        for target, content in replacements:
            directory = Path(tempfile.mkdtemp(prefix=".learnloop-", dir=target.parent))
            backup = directory / "original"
            replacement = directory / "replacement"
            staged.append((target, backup, replacement))
            shutil.copy2(target, backup)
            replacement.write_text(content, encoding="utf-8", newline="\n")
        for target, backup, replacement in staged:
            os.replace(replacement, target)
            replaced.append((target, backup))
    except BaseException:
        for target, backup in reversed(replaced):
            try:
                os.replace(backup, target)
            except OSError as error:
                retained.add(backup.parent)
                print(f"[ERROR] 恢复 {target} 失败，请从 {backup} 恢复: {error}", file=sys.stderr)
        raise
    finally:
        for _, backup, _ in staged:
            if backup.parent not in retained:
                shutil.rmtree(backup.parent)


def main() -> int:
    parser = argparse.ArgumentParser(description="基于 2026 原讲义 PDF 矢量框线全量重抽讲义结构化表格")
    parser.add_argument("--technical-pdf", type=Path, help="《消防安全技术实务》2026 教材精讲班 PDF 路径")
    parser.add_argument("--comprehensive-pdf", type=Path, help="《消防安全技术综合能力》2026 教材精讲班 PDF 路径")
    parser.add_argument("--data-dir", type=Path, default=Path("public/data"), help="数据目录（默认 public/data）")
    parser.add_argument("--dry-run", action="store_true", help="仅检测匹配率，不回写 JSON")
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
