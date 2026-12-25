#!/usr/bin/env python3
"""从 2026 中级注册安全工程师《其他安全》讲义 PDF 抽取离线讲义包，
同步讲次考点、题目锚点，并把 PDF 页内容写入 other_safety_lectures.json。

用法:
  python -m pip install -r scripts/requirements.txt
  python scripts/extract-other-safety-lectures.py \
    --pdf /path/to/1-76.pdf \
    --pack public/data/other_safety.json \
    --output public/data/other_safety_lectures.json \
    --manifest public/data/manifest.json --force
"""

from __future__ import annotations

import argparse
import collections
import json
import math
import os
import re
import sys
import tempfile
from dataclasses import dataclass
from difflib import SequenceMatcher
from pathlib import Path
from typing import Any, Iterable

import pdfplumber
from pdfplumber.utils import extract_text

SOURCE_TITLE = "2026 中级注册安全工程师《安全生产专业实务（其他安全）》教材精讲班"
LECTURE_GROUP = "2026教材精讲班"
LECTURE_KP_BASE = 2001
EXPECTED_LECTURES = 79
EXPECTED_TABLES = 11

LECTURE_HEADING_RE = re.compile(r"^第(0-\d|\d{1,2})讲\s*(.+)$")
FOOTER_RE = re.compile(r"^\d+\s*/\s*227$")
EXAMPLE_START_RE = re.compile(
    r"^【(?:[^】]*(?:真题|例题|典型题|单项选择题|多项选择题|不定项选择题|案例分析题|案例题)[^】]*)】"
)
ANSWER_LINE_RE = re.compile(r"^(?:【(?:参考)?答案】|【解析】|【答案解析】|答案[:：]|解析[:：])")
OPTION_LINE_RE = re.compile(r"^[A-H][.．、]\s*\S+")
NOTE_START_RE = re.compile(
    r"^(?:考点注释|考点提示|冷门纠错考点|应试要求|模糊规范法|记忆口诀|口诀|备考提示|重要提示|注意[:：]|提示[:：])"
)
LIST_START_RE = re.compile(
    r"^(?:[（(]\d+[)）]|\d+[.．、）)]|\d+级[（(]|[①-⑳]|[一二三四五六七八九十]+、|考生疑问|[A-H][.．、]\s*)"
)
SECTION_START_RES = (
    re.compile(r"^知识体系[一二三四五六七八九十]+、\S+"),
    re.compile(r"^[一二三四五六七八九十]+、\S{1,32}$"),
    re.compile(r"^核心考点[、：]\S+"),
    re.compile(r"^补充规范[—\-–]\S+"),
    re.compile(r"^安全技术标准[—\-–]\S+"),
    re.compile(r"^应试思路[—\-–、：]?\S*"),
    re.compile(r"^第[一二三四五六七八九十百]+[章节]\s*\S+"),
    re.compile(r"^科目导学$"),
    re.compile(r"^考情分析$"),
    re.compile(r"^《[^》]+》[—\-–]\S+"),
)
STRONG_BREAK_RE = re.compile(
    r"^(?:【|知识体系[一二三四五六七八九十]+、|[一二三四五六七八九十]+、|（[一二三四五六七八九十]+）|"
    r"第[一二三四五六七八九十百]+[章节]|核心考点[、：]|补充规范[—\-–]|安全技术标准[—\-–]|"
    r"题型[一二三四五六七八九十]+[、：]|真题示例[—\-–]|应试思路[—\-–、：]?|科目导学$|考情分析$|"
    r"根据以上(?:场景|背景)[，,]?回答下列问题|20\d{2}[^，。]{0,20}(?:案例背景|真题)|《[^》]+》[—\-–])"
)
CHAPTER_BY_PREFIX: list[tuple[re.Pattern[str], str]] = [
    (re.compile(r"科目导学"), "导学 · 科目导学"),
    (re.compile(r"机械安全技术"), "专业安全技术 · 机械安全技术"),
    (re.compile(r"电气安全技术"), "专业安全技术 · 电气安全技术"),
    (re.compile(r"特种设备安全技术"), "专业安全技术 · 特种设备安全技术"),
    (re.compile(r"防火防爆安全技术"), "专业安全技术 · 防火防爆安全技术"),
    (re.compile(r"危险化学品安全技术"), "专业安全技术 · 危险化学品安全技术"),
    (re.compile(r"安全生产责任制及相关安全制度"), "安全生产管理 · 安全生产责任制及相关安全制度"),
    (re.compile(r"安全评价和重大危险源辨识管控"), "安全生产管理 · 安全评价和重大危险源辨识管控"),
    (re.compile(r"安全生产许可及标准化体系要求"), "安全生产管理 · 安全生产许可及标准化体系要求"),
    (re.compile(r"特殊作业及特种作业相关要求"), "安全生产管理 · 特殊作业及特种作业相关要求"),
    (re.compile(r"工伤保险及安全生产投入"), "安全生产管理 · 工伤保险及安全生产投入"),
    (re.compile(r"应急管理体系及事故调查分析"), "安全生产管理 · 应急管理体系及事故调查分析"),
    (re.compile(r"应试思路及策略分析"), "应试提升 · 应试思路及策略分析"),
    (re.compile(r"超纲及示例类考点分析"), "应试提升 · 超纲及示例类考点分析"),
]

# 将原 21 个真题主题考点指向对应讲义候选范围，再用正文相似度定位具体讲次。
TOPIC_TO_LESSONS: dict[int, set[int]] = {
    1001: set(range(1, 8)),
    1002: set(range(8, 16)),
    1003: set(range(8, 16)) | set(range(28, 33)),
    1004: set(range(28, 33)),
    1005: set(range(28, 33)) | set(range(70, 77)),
    1006: set(range(16, 28)),
    1007: set(range(16, 28)),
    1008: set(range(16, 28)),
    1009: set(range(16, 28)),
    1010: set(range(28, 35)),
    1011: set(range(28, 35)),
    1012: set(range(48, 62)) | set(range(68, 80)),
    1013: set(range(48, 62)) | set(range(68, 80)),
    1014: set(range(1, 8)) | set(range(16, 28)) | set(range(62, 64)),
    1015: set(range(35, 55)),
    1016: set(range(35, 62)),
    1017: set(range(56, 68)),
    1018: set(range(56, 68)),
    1019: set(range(41, 49)),
    1020: set(range(1, 35)) | set(range(68, 80)),
    1021: set(range(68, 80)),
}


# 仅在正文语义明确相关但未成为主锚点的题目上补充讲次考点引用；
# 这些引用用于“刷本讲真题”覆盖，不影响题目的主 lectureRef。
SECONDARY_LESSON_LINKS: dict[str, tuple[int, ...]] = {
    "other-safety|2024|Q27-S1": (42,),
    "other-safety|2022-11|Q27-S2": (43,),
    "other-safety|2026|Q26-S2": (45,),
    "other-safety|2020|Q27-S1": (45,),
    "other-safety|2023|Q26-S1": (45,),
    "other-safety|2022-11|Q26-S4": (46, 47),
    "other-safety|2022-10|Q28-S5": (47,),
    "other-safety|2021|Q26-S4": (56,),
    "other-safety|2024|Q26-S1": (56,),
    "other-safety|2022-10|Q28-S2": (59,),
    "other-safety|2023|Q27-S4": (65, 73),
    "other-safety|2023|Q28-S4": (65,),
    "other-safety|2020|Q26-S2": (65,),
    "other-safety|2025|Q25": (69, 70),
}

@dataclass
class LineItem:
    top: float
    page: int
    text: str
    size: float
    color: str


@dataclass
class TableItem:
    top: float
    bottom: float
    page: int
    text: str
    table: dict[str, Any]


Item = LineItem | TableItem


def normalize_newlines(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\r", "\n")


def clean_inline(text: str) -> str:
    text = text.replace("\x00", "").replace("\u200b", "").replace("\ufeff", "")
    text = text.replace("\u00a0", " ").replace("\u3000", " ")
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])", "", text)
    text = re.sub(r"(?<=[\u4e00-\u9fff])\s+(?=[，。；：、（）《》【】！？])", "", text)
    text = re.sub(r"(?<=[，。；：、（）《》【】！？])\s+(?=[\u4e00-\u9fff])", "", text)
    return text.strip()


def join_text(prev: str, nxt: str) -> str:
    if not prev:
        return nxt
    if not nxt:
        return prev
    if re.search(r"[A-Za-z0-9]$", prev) and re.match(r"^[A-Za-z0-9]", nxt):
        return prev + " " + nxt
    return prev + nxt


def dedupe_fake_bold_chars(chars: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """PDF 用同一字错位重绘模拟粗体；按同行同字近坐标去重，保留正常重复字。"""
    kept: list[dict[str, Any]] = []
    for ch in sorted(chars, key=lambda c: (round(float(c["top"]), 1), float(c["x0"]))):
        top = float(ch["top"])
        x0 = float(ch["x0"])
        is_duplicate = False
        for prev in reversed(kept[-48:]):
            if float(prev["top"]) < top - 2.0:
                break
            if (
                abs(float(prev["top"]) - top) <= 1.5
                and prev.get("text") == ch.get("text")
                and abs(float(prev["x0"]) - x0) <= 1.6
            ):
                is_duplicate = True
                break
        if not is_duplicate:
            kept.append(ch)
    return kept


def extract_lines(chars: list[dict[str, Any]], page_no: int) -> tuple[list[LineItem], list[dict[str, Any]]]:
    deduped = dedupe_fake_bold_chars(chars)
    rows: list[list[dict[str, Any]]] = []
    row_tops: list[float] = []
    for ch in sorted(deduped, key=lambda c: (float(c["top"]), float(c["x0"]))):
        top = float(ch["top"])
        if not rows or abs(top - row_tops[-1]) > 4.0:
            rows.append([ch])
            row_tops.append(top)
        else:
            rows[-1].append(ch)
            row_tops[-1] = sum(float(c["top"]) for c in rows[-1]) / len(rows[-1])

    lines: list[LineItem] = []
    for row_chars in rows:
        row_chars.sort(key=lambda c: float(c["x0"]))
        raw = extract_text(row_chars, x_tolerance=2.0, y_tolerance=3.5, layout=False) or ""
        text = clean_inline(raw)
        if not text:
            continue
        if "考友之家" in text and "微信" in text:
            continue
        if text == "中级注册安全工程师-其他安全" or FOOTER_RE.fullmatch(text):
            continue
        size_counter = collections.Counter(round(float(c.get("size") or 0), 1) for c in row_chars)
        dominant_size = size_counter.most_common(1)[0][0]
        top = sum(float(c["top"]) for c in row_chars) / len(row_chars)
        colors = collections.Counter(str(c.get("non_stroking_color")) for c in row_chars)
        lines.append(LineItem(top=top, page=page_no, text=text, size=dominant_size, color=colors.most_common(1)[0][0]))
    return lines, deduped


def clean_cell_text(raw: str) -> str:
    raw = normalize_newlines(raw)
    output: list[str] = []
    for line in raw.split("\n"):
        line = clean_inline(line)
        if not line:
            continue
        if not output:
            output.append(line)
        elif LIST_START_RE.match(line) or re.match(r"^[（(]\d+[)）]", line):
            output.append(line)
        else:
            output[-1] = join_text(output[-1], line)
    return "\n".join(output).strip()


def cluster_values(values: Iterable[float], tolerance: float = 2.0) -> list[float]:
    vals = sorted(values)
    if not vals:
        return []
    clusters: list[list[float]] = [[vals[0]]]
    for value in vals[1:]:
        if value - clusters[-1][-1] <= tolerance:
            clusters[-1].append(value)
        else:
            clusters.append([value])
    return [sum(c) / len(c) for c in clusters]


def chars_in_bbox(chars: list[dict[str, Any]], bbox: tuple[float, float, float, float]) -> list[dict[str, Any]]:
    x0, top, x1, bottom = bbox
    return [
        ch
        for ch in chars
        if float(ch["x0"]) >= x0 - 0.8
        and float(ch["x1"]) <= x1 + 0.8
        and float(ch["top"]) >= top - 0.8
        and float(ch["bottom"]) <= bottom + 0.8
    ]


def extract_table_items(page: Any, page_no: int, deduped_chars: list[dict[str, Any]]) -> list[TableItem]:
    items: list[TableItem] = []
    for table in page.find_tables():
        x_values: list[float] = []
        for row in table.rows:
            for cell in row.cells:
                if cell is not None:
                    x_values.extend([float(cell[0]), float(cell[2])])
        x_grid = cluster_values(x_values, 2.0)
        if len(x_grid) < 2:
            continue

        table_rows: list[dict[str, Any]] = []
        for row in table.rows:
            cells: list[dict[str, Any]] = []
            for bbox in row.cells:
                if bbox is None:
                    continue
                cell_chars = chars_in_bbox(deduped_chars, (float(bbox[0]), float(bbox[1]), float(bbox[2]), float(bbox[3])))
                raw = extract_text(cell_chars, x_tolerance=2.0, y_tolerance=3.5, layout=False) or ""
                text = clean_cell_text(raw)
                start = min(range(len(x_grid)), key=lambda i: abs(x_grid[i] - float(bbox[0])))
                end = min(range(len(x_grid)), key=lambda i: abs(x_grid[i] - float(bbox[2])))
                col_span = max(1, end - start)
                cell_data: dict[str, Any] = {"text": text}
                if col_span > 1:
                    cell_data["colSpan"] = col_span
                cells.append(cell_data)
            if cells:
                table_rows.append({"cells": cells})
        if not table_rows:
            continue

        max_cols = max(sum(int(cell.get("colSpan", 1)) for cell in row["cells"]) for row in table_rows)
        first_texts = [cell["text"] for cell in table_rows[0]["cells"]]
        first_row_widths = [int(cell.get("colSpan", 1)) for cell in table_rows[0]["cells"]]
        nonempty_first = [t for t in first_texts if t]
        has_header = (
            len(table_rows) > 1
            and max_cols >= 3
            and sum(first_row_widths) == max_cols
            and len(nonempty_first) == len(first_texts)
            and all(len(t) <= 28 for t in first_texts)
            and all(not re.search(r"[。；]$", t) for t in first_texts)
            and all(not re.match(r"^(?:\d+[.．、）)]|[（(]\d+[)）]|[①-⑳])", t) for t in first_texts)
        )
        if has_header:
            table_rows[0]["isHeader"] = True
            for cell in table_rows[0]["cells"]:
                cell["isHeader"] = True

        first_col_texts = [row["cells"][0]["text"] for row in table_rows if row["cells"]]
        key_value = (
            max_cols == 2
            and not has_header
            and all(len(t) <= 32 for t in first_col_texts)
        )

        md_lines: list[str] = []
        for idx, row in enumerate(table_rows):
            texts: list[str] = []
            for cell in row["cells"]:
                texts.append(cell["text"].replace("\n", "<br>"))
                texts.extend([""] * (int(cell.get("colSpan", 1)) - 1))
            md_lines.append("| " + " | ".join(texts) + " |")
            if idx == 0 and has_header:
                md_lines.append("| " + " | ".join("---" for _ in range(max_cols)) + " |")

        table_data: dict[str, Any] = {"rows": table_rows}
        if key_value:
            table_data["keyValue"] = True
        items.append(
            TableItem(
                top=float(table.bbox[1]),
                bottom=float(table.bbox[3]),
                page=page_no,
                text="\n".join(md_lines),
                table=table_data,
            )
        )
    return items

def extract_page_items(pdf: Any) -> list[Item]:
    items: list[Item] = []
    for page_no, page in enumerate(pdf.pages, 1):
        lines, deduped = extract_lines(page.chars, page_no)
        tables = extract_table_items(page, page_no, deduped)
        for line in lines:
            inside_table = any(
                table.top - 1.2 <= line.top <= table.bottom + 1.2
                and table.page == line.page
                for table in tables
            )
            if not inside_table:
                items.append(line)
        items.extend(tables)
    return sorted(items, key=lambda item: (item.page, item.top, 1 if isinstance(item, TableItem) else 0))


def parse_lesson_number(raw: str) -> int:
    return 0 if "-" in raw else int(raw)


def get_chapter(title: str) -> str:
    for pattern, chapter in CHAPTER_BY_PREFIX:
        if pattern.search(title):
            return chapter
    return "专业安全技术 · 其他安全综合"


def is_section_start(line: LineItem) -> bool:
    text = line.text.strip()
    if len(text) > 64 or re.search(r"[。；，]$", text):
        return False
    return any(regex.match(text) for regex in SECTION_START_RES)


SUBHEADING_RE = re.compile(
    r"^(?:[一二三四五六七八九十]+、|（[一二三四五六七八九十]+）|补充规范|核心考点|综合类考点|知识框架|"
    r"选择类考点|案例背景|典型出题方式|题型[一二三四五六七八九十]+|\d+(?:\.\d+)+[、.．]?\s+|[0-9]+[、.．]\s*)"
)


def looks_like_subheading(text: str, size: float) -> bool:
    stripped = text.strip()
    if not stripped or EXAMPLE_START_RE.match(stripped) or NOTE_START_RE.match(stripped):
        return False
    if ANSWER_LINE_RE.match(stripped) or OPTION_LINE_RE.match(stripped):
        return False
    if re.search(r"[，。；！？]$", stripped):
        return False
    if re.match(r"^\d+(?:\.\d+)*\s*[、.．]?\s*\S", stripped) and len(stripped) <= 28:
        return True
    if LIST_START_RE.match(stripped):
        return False
    return len(stripped) <= 38 and bool(SUBHEADING_RE.match(stripped))

def is_strong_break(text: str) -> bool:
    return bool(STRONG_BREAK_RE.match(text))


def new_block_reason(text: str) -> bool:
    return bool(
        EXAMPLE_START_RE.match(text)
        or NOTE_START_RE.match(text)
        or STRONG_BREAK_RE.match(text)
        or LIST_START_RE.match(text)
        or ANSWER_LINE_RE.match(text)
    )


def append_example_line(current: str, line: str) -> str:
    if OPTION_LINE_RE.match(line) or ANSWER_LINE_RE.match(line):
        return current + "\n" + line
    return join_text(current, line)

def is_strong_break(text: str) -> bool:
    return bool(STRONG_BREAK_RE.match(text))


def new_block_reason(text: str) -> bool:
    return bool(
        EXAMPLE_START_RE.match(text)
        or NOTE_START_RE.match(text)
        or STRONG_BREAK_RE.match(text)
        or LIST_START_RE.match(text)
        or ANSWER_LINE_RE.match(text)
    )


def append_example_line(current: str, line: str) -> str:
    if OPTION_LINE_RE.match(line) or ANSWER_LINE_RE.match(line):
        return current + "\n" + line
    return join_text(current, line)


def build_blocks(items: list[Item], lecture_kp_id: int, lecture_title: str) -> tuple[list[dict[str, Any]], list[str], int, int]:
    sections: list[dict[str, Any]] = []
    outline: list[str] = []
    current_section_items: list[Item] = []
    current_title = "本讲要点"

    def flush_section() -> None:
        nonlocal current_section_items
        if not current_section_items:
            return
        blocks: list[dict[str, Any]] = []
        current: dict[str, Any] | None = None
        prev_top: float | None = None
        prev_page: int | None = None
        prev_size: float | None = None

        def flush_block() -> None:
            nonlocal current
            if current and current.get("text", "").strip():
                blocks.append({
                    "kind": current["kind"],
                    "page": int(current["page"]),
                    "text": current["text"].strip(),
                })
            current = None

        for item in current_section_items:
            if isinstance(item, TableItem):
                flush_block()
                blocks.append({
                    "kind": "table",
                    "page": item.page,
                    "text": item.text,
                    "table": item.table,
                })
                prev_top = item.bottom
                prev_page = item.page
                prev_size = None
                continue

            text = item.text.strip()
            if not text:
                continue
            page_changed = prev_page is not None and prev_page != item.page
            gap = 0.0 if prev_top is None or page_changed else item.top - prev_top
            gap_threshold = max(22.0, 2.15 * max(item.size, prev_size or item.size, 11.0))
            line_is_example = bool(EXAMPLE_START_RE.match(text))
            line_is_note = bool(NOTE_START_RE.match(text))
            line_is_heading = looks_like_subheading(text, item.size)
            current_kind = current.get("kind") if current else None
            current_text = current.get("text", "") if current else ""
            answer_seen = current_kind == "example" and bool(
                re.search(r"\n【?(?:参考)?答案】|\n【解析】|\n【答案解析】|\n答案[:：]|\n解析[:：]", current_text)
            )
            explanation_seen = current_kind == "example" and "\n【解析】" in current_text
            answer_line = bool(ANSWER_LINE_RE.match(text))
            current_ends_sentence = bool(re.search(r"[。！？；）】]$", current_text))

            should_break = current is None or line_is_example
            if current is not None and not should_break:
                if current_kind == "heading":
                    should_break = True
                elif current_kind == "example":
                    if line_is_note or (is_strong_break(text) and not answer_line):
                        should_break = True
                    elif page_changed:
                        should_break = answer_seen and not answer_line
                    elif gap > gap_threshold:
                        should_break = answer_seen and not answer_line
                    elif answer_seen and not answer_line and (line_is_heading or LIST_START_RE.match(text) and explanation_seen):
                        should_break = True
                else:
                    should_break = (
                        line_is_note
                        or line_is_heading
                        or new_block_reason(text)
                        or (not page_changed and gap > gap_threshold)
                        or (page_changed and current_kind == "note")
                        or (page_changed and current_ends_sentence)
                    )

            if should_break and current is not None:
                flush_block()

            if current is None:
                if line_is_example:
                    kind = "example"
                elif line_is_note:
                    kind = "note"
                elif line_is_heading:
                    kind = "heading"
                else:
                    kind = "text"
                current = {"kind": kind, "page": item.page, "text": text}
            else:
                if current.get("kind") == "example":
                    current["text"] = append_example_line(current["text"], text)
                else:
                    current["text"] = join_text(current["text"], text)

            prev_top = item.top
            prev_page = item.page
            prev_size = item.size

        flush_block()
        if blocks:
            page_start = min(int(block["page"]) for block in blocks)
            page_end = max(int(block["page"]) for block in blocks)
            section = {
                "id": f"s{len(sections) + 1}",
                "title": current_title or "本讲要点",
                "pageStart": page_start,
                "pageEnd": page_end,
                "blocks": blocks,
            }
            sections.append(section)
            if section["title"] not in outline:
                outline.append(section["title"])
        current_section_items = []

    for item in items:
        if isinstance(item, LineItem) and is_section_start(item):
            if current_section_items:
                flush_section()
            current_title = item.text.strip()
            continue
        current_section_items.append(item)

    flush_section()
    if not sections:
        first_item = items[0]
        sections.append({
            "id": "s1",
            "title": "本讲要点",
            "pageStart": int(first_item.page),
            "pageEnd": int(items[-1].page),
            "blocks": [{"kind": "text", "page": int(first_item.page), "text": lecture_title}],
        })
        outline.append("本讲要点")
    return sections, outline[:10], min(s["pageStart"] for s in sections), max(s["pageEnd"] for s in sections)

def extract_lectures(items: list[Item]) -> list[dict[str, Any]]:
    buckets: list[dict[str, Any]] = []
    current: dict[str, Any] | None = None
    for item in items:
        if isinstance(item, LineItem):
            match = LECTURE_HEADING_RE.match(item.text.strip())
            if match:
                current = {
                    "heading": f"第{match.group(1)}讲 {match.group(2).strip()}",
                    "raw_no": match.group(1),
                    "lesson_no": parse_lesson_number(match.group(1)),
                    "page": item.page,
                    "items": [],
                }
                buckets.append(current)
                continue
        if current is not None:
            current["items"].append(item)

    if len(buckets) != EXPECTED_LECTURES:
        raise RuntimeError(f"期望抽取 {EXPECTED_LECTURES} 讲，实际 {len(buckets)} 讲")

    lectures: list[dict[str, Any]] = []
    for idx, bucket in enumerate(buckets, 1):
        kp_id = LECTURE_KP_BASE + idx - 1
        title = bucket["heading"]
        chapter = get_chapter(title)
        sections, outline, page_start, page_end = build_blocks(bucket["items"], kp_id, title)
        lectures.append({
            "kpId": kp_id,
            "code": f"other_safety.lecture2026.lesson{idx:03d}",
            "lessonNo": bucket["lesson_no"],
            "title": title,
            "chapter": chapter,
            "pageStart": page_start,
            "pageEnd": page_end,
            "outline": outline,
            "sections": sections,
        })
    return lectures


def make_lecture_kp(lecture: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": lecture["kpId"],
        "code": lecture["code"],
        "title": lecture["title"],
        "kind": "section",
        "group": LECTURE_GROUP,
        "sourceTitle": SOURCE_TITLE,
        "pageStart": lecture["pageStart"],
        "pageEnd": lecture["pageEnd"],
        "chapter": lecture["chapter"],
        "outline": lecture["outline"],
    }


def normalize_match_text(text: str) -> str:
    text = re.sub(r"^【[^】]+】", "", text.strip())
    text = re.sub(r"[（(]\s*[)）]", "", text)
    text = re.sub(r"（\d{4}年?）|\(20\d{2}\)", "", text)
    return re.sub(r"[^0-9A-Za-z\u4e00-\u9fff]+", "", text).lower()


def lecture_text(lecture: dict[str, Any]) -> str:
    chunks: list[str] = []
    for section in lecture["sections"]:
        for block in section["blocks"]:
            chunks.append(block.get("text", ""))
    return "\n".join(chunks)


def tokenize(text: str) -> set[str]:
    norm = re.sub(r"[^0-9A-Za-z\u4e00-\u9fff]+", "", text or "").lower()
    tokens: set[str] = set(re.findall(r"[a-z0-9]{2,}", norm))
    for chunk in re.findall(r"[\u4e00-\u9fff]+", norm):
        if len(chunk) == 1:
            continue
        for size in (2, 3, 4):
            for i in range(0, len(chunk) - size + 1):
                tokens.add(chunk[i : i + size])
    return tokens


def question_text(question: dict[str, Any]) -> str:
    pieces = [question.get("stem", "")]
    for option in question.get("options", []):
        pieces.append(option.get("text", ""))
    pieces.extend([question.get("explanation", ""), question.get("referenceAnswer", "")])
    for rubric in question.get("rubric", []):
        pieces.append(rubric.get("text", ""))
    return "\n".join(pieces)


def map_questions(pack: dict[str, Any], lectures: list[dict[str, Any]]) -> tuple[int, int]:
    topic_kps = [kp for kp in pack["knowledgePoints"] if kp.get("group") != LECTURE_GROUP]
    pack["knowledgePoints"] = [make_lecture_kp(lecture) for lecture in lectures] + topic_kps
    lecture_by_no = {lecture["lessonNo"]: lecture for lecture in lectures if lecture["lessonNo"] > 0}
    lecture_by_kp = {lecture["kpId"]: lecture for lecture in lectures}

    # 先清理旧讲义考点和旧反向链接，确保重复运行幂等。
    for question in pack["questions"]:
        question["kpIds"] = [kp_id for kp_id in question.get("kpIds", []) if kp_id in TOPIC_TO_LESSONS]
        question.pop("lectureRef", None)
    for lecture in lectures:
        for section in lecture["sections"]:
            for block in section["blocks"]:
                block.pop("linkedQuestionId", None)

    docs = {lecture["kpId"]: tokenize(lecture_text(lecture)) for lecture in lectures}
    doc_freq = collections.Counter(token for tokens in docs.values() for token in tokens)
    doc_count = len(lectures)
    idf = {token: math.log((doc_count + 1) / (freq + 0.5)) + 1.0 for token, freq in doc_freq.items()}

    def cosine_score(q_tokens: set[str], target_tokens: set[str]) -> float:
        if not q_tokens or not target_tokens:
            return 0.0
        shared = q_tokens & target_tokens
        if not shared:
            return 0.0
        return sum(idf.get(token, 1.0) for token in shared) / math.sqrt(len(q_tokens) * len(target_tokens))

    block_refs: list[dict[str, Any]] = []
    blocks_by_lecture: dict[int, list[dict[str, Any]]] = collections.defaultdict(list)
    for lecture in lectures:
        for section in lecture["sections"]:
            for block_index, block in enumerate(section["blocks"]):
                if block.get("kind") == "heading":
                    continue
                ref = {
                    "lec": lecture,
                    "sec": section,
                    "block": block,
                    "blockIndex": block_index,
                    "key": (lecture["kpId"], section["id"], block_index),
                    "textNorm": normalize_match_text(block.get("text", "")),
                }
                block_refs.append(ref)
                blocks_by_lecture[lecture["kpId"]].append(ref)

    norm_stems = {
        int(question["id"]): normalize_match_text(question.get("stem", ""))
        for question in pack["questions"]
    }
    exact_refs_by_question: dict[int, list[dict[str, Any]]] = {}
    for question in pack["questions"]:
        qid = int(question["id"])
        stem_norm = norm_stems[qid]
        if len(stem_norm) < 8:
            exact_refs_by_question[qid] = []
        else:
            exact_refs_by_question[qid] = [ref for ref in block_refs if stem_norm in ref["textNorm"]]

    used_blocks: set[tuple[int, str, int]] = set()
    verbatim_map: dict[int, tuple[int, str, int, str]] = {}
    case_fallback: dict[int, tuple[int, str, int, str]] = {}

    def assign_verbatim(question: dict[str, Any], ref: dict[str, Any]) -> None:
        qid = int(question["id"])
        ref["block"]["linkedQuestionId"] = qid
        used_blocks.add(ref["key"])
        verbatim_map[qid] = (
            ref["lec"]["kpId"],
            ref["sec"]["id"],
            int(ref["block"]["page"]),
            ref["sec"]["title"],
        )

    # 同一案例的小问通常成组出现在案例背景后的题干区。先按案例成组寻找同讲兄弟题，
    # 避免通用短问（如“分析事故直接原因”）或错误主题标签把同案例小问拆散到多个讲次。
    case_groups: dict[str, list[dict[str, Any]]] = collections.defaultdict(list)
    for question in pack["questions"]:
        if question.get("caseId"):
            case_groups[question["caseId"]].append(question)

    for case_id in sorted(case_groups):
        group = case_groups[case_id]
        group_ids = [int(question["id"]) for question in group]
        matched_by_lecture: dict[int, set[int]] = collections.defaultdict(set)
        for qid in group_ids:
            for ref in exact_refs_by_question[qid]:
                matched_by_lecture[ref["lec"]["kpId"]].add(qid)
        if not matched_by_lecture:
            continue
        expected_kp, matched_ids = max(
            matched_by_lecture.items(),
            key=lambda item: (
                len(item[1]),
                sum(len(norm_stems[qid]) for qid in item[1]),
                -lecture_by_kp[item[0]]["lessonNo"],
            ),
        )
        if len(matched_ids) < 2 or len(matched_ids) * 2 < len(group_ids):
            continue

        def sibling_hits(ref: dict[str, Any]) -> int:
            return sum(
                1
                for qid in group_ids
                if len(norm_stems[qid]) >= 8 and norm_stems[qid] in ref["textNorm"]
            )

        lecture_refs = blocks_by_lecture[expected_kp]
        main_ref = max(
            lecture_refs,
            key=lambda ref: (sibling_hits(ref), -int(ref["block"]["page"]), -ref["blockIndex"]),
        )
        for question in group:
            qid = int(question["id"])
            candidates = [
                ref
                for ref in exact_refs_by_question[qid]
                if ref["lec"]["kpId"] == expected_kp and ref["key"] not in used_blocks
            ]
            if candidates:
                chosen = max(
                    candidates,
                    key=lambda ref: (
                        sibling_hits(ref),
                        1 if ref["block"].get("kind") == "example" else 0,
                        -int(ref["block"]["page"]),
                        -ref["blockIndex"],
                    ),
                )
                assign_verbatim(question, chosen)
            else:
                case_fallback[qid] = (
                    expected_kp,
                    main_ref["sec"]["id"],
                    int(main_ref["block"]["page"]),
                    main_ref["sec"]["title"],
                )

    # 对非案例题目做全内容块精确匹配；只有讲次唯一时才视为原文收录，避免通用短句误配。
    for question in pack["questions"]:
        qid = int(question["id"])
        if qid in verbatim_map or qid in case_fallback:
            continue
        matches = exact_refs_by_question[qid]
        if not matches:
            continue
        match_lectures = {ref["lec"]["kpId"] for ref in matches}
        if len(match_lectures) != 1:
            continue
        available = [ref for ref in matches if ref["key"] not in used_blocks]
        if not available:
            continue
        chosen = max(
            available,
            key=lambda ref: (
                1 if ref["block"].get("kind") == "example" else 0,
                -int(ref["block"]["page"]),
                -ref["blockIndex"],
            ),
        )
        assign_verbatim(question, chosen)

    # 保留对 example 块首行的近似匹配，用于讲义的轻微改写题（例如 2021 年安全标志题）。
    example_pairs: list[tuple[float, dict[str, Any], dict[str, Any]]] = []
    for ref in block_refs:
        block = ref["block"]
        if block.get("kind") != "example":
            continue
        first_line = block.get("text", "").split("\n", 1)[0]
        ex_norm = normalize_match_text(first_line)
        if len(ex_norm) < 10:
            continue
        for question in pack["questions"]:
            qid = int(question["id"])
            if qid in verbatim_map or qid in case_fallback:
                continue
            q_norm = norm_stems[qid]
            if len(q_norm) < 10:
                continue
            ratio = SequenceMatcher(None, ex_norm, q_norm).ratio()
            contains = 0.0
            shorter = min(len(ex_norm), len(q_norm))
            if shorter >= 10 and (ex_norm in q_norm or q_norm in ex_norm):
                contains = shorter / max(len(ex_norm), len(q_norm))
            score = max(ratio, contains * 0.96)
            if score >= 0.82:
                example_pairs.append((score, question, ref))
    example_pairs.sort(key=lambda item: item[0], reverse=True)
    for score, question, ref in example_pairs:
        qid = int(question["id"])
        if qid in verbatim_map or qid in case_fallback or ref["key"] in used_blocks:
            continue
        assign_verbatim(question, ref)

    all_lesson_nos = set(range(1, 77))
    topic_count = 0
    for question in pack["questions"]:
        qid = int(question["id"])
        existing_topics = [kp_id for kp_id in question.get("kpIds", []) if kp_id in TOPIC_TO_LESSONS]

        if qid in verbatim_map:
            kp_id, section_id, page, section_title = verbatim_map[qid]
            question["kpIds"] = [kp_id] + existing_topics
            question["lectureRef"] = {
                "kpId": kp_id,
                "page": page,
                "sectionId": section_id,
                "sectionTitle": section_title,
                "matchType": "verbatim",
            }
            continue

        if qid in case_fallback:
            kp_id, section_id, page, section_title = case_fallback[qid]
            question["kpIds"] = [kp_id] + existing_topics
            question["lectureRef"] = {
                "kpId": kp_id,
                "page": page,
                "sectionId": section_id,
                "sectionTitle": section_title,
                "matchType": "topic",
            }
            topic_count += 1
            continue

        q_tokens = tokenize(question_text(question))
        candidate_nos: set[int] = set()
        for topic_id in existing_topics:
            candidate_nos |= TOPIC_TO_LESSONS.get(topic_id, set())
        if not candidate_nos:
            candidate_nos = set(all_lesson_nos)

        best_lecture: dict[str, Any] | None = None
        best_score = -1.0
        for lesson_no in sorted(candidate_nos):
            lecture = lecture_by_no.get(lesson_no)
            if not lecture:
                continue
            score = cosine_score(q_tokens, docs[lecture["kpId"]])
            if score > best_score:
                best_score = score
                best_lecture = lecture
        if best_lecture is None:
            best_lecture = lecture_by_no[1]

        best_section = best_lecture["sections"][0]
        best_section_score = -1.0
        for section in best_lecture["sections"]:
            sec_text = "\n".join(block.get("text", "") for block in section["blocks"])
            sec_score = cosine_score(q_tokens, tokenize(sec_text))
            if sec_score > best_section_score:
                best_section_score = sec_score
                best_section = section

        content_blocks = [block for block in best_section["blocks"] if block.get("kind") != "heading"]
        if not content_blocks:
            content_blocks = best_section["blocks"]
        best_block = max(
            content_blocks,
            key=lambda block: (
                cosine_score(q_tokens, tokenize(block.get("text", ""))),
                -int(block.get("page", best_section["pageStart"])),
            ),
        )
        page = int(best_block.get("page", best_section["pageStart"]))
        question["kpIds"] = [best_lecture["kpId"]] + existing_topics
        question["lectureRef"] = {
            "kpId": best_lecture["kpId"],
            "page": page,
            "sectionId": best_section["id"],
            "sectionTitle": best_section["title"],
            "matchType": "topic",
        }
        topic_count += 1

    for question in pack["questions"]:
        for lesson_no in SECONDARY_LESSON_LINKS.get(question["sourceKey"], ()):
            lecture = lecture_by_no.get(lesson_no)
            if lecture and lecture["kpId"] not in question["kpIds"]:
                question["kpIds"].append(lecture["kpId"])

    return len(verbatim_map), topic_count


def atomic_write_lf(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(normalize_newlines(text))
        os.replace(tmp_name, path)
    finally:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)


def main() -> int:
    parser = argparse.ArgumentParser(description="抽取 2026 注安其他安全 PDF 讲义并同步题目锚点")
    parser.add_argument("--pdf", type=Path, required=True, help="其他安全讲义 PDF 路径")
    parser.add_argument("--pack", type=Path, default=Path("public/data/other_safety.json"))
    parser.add_argument("--output", type=Path, default=Path("public/data/other_safety_lectures.json"))
    parser.add_argument("--manifest", type=Path, default=Path("public/data/manifest.json"))
    parser.add_argument("--dry-run", action="store_true", help="仅抽取统计，不回写文件")
    parser.add_argument("--force", action="store_true", help="显式确认覆盖已有输出")
    args = parser.parse_args()

    if not args.pdf.is_file():
        print(f"[ERROR] 未找到 PDF: {args.pdf}", file=sys.stderr)
        return 1
    targets = [args.output, args.pack, args.manifest]
    existing = [str(path) for path in targets if path.exists()]
    if not args.dry_run and existing and not args.force:
        print("[ERROR] 目标文件已存在，请传入 --force 确认覆盖: " + ", ".join(existing), file=sys.stderr)
        return 1

    with pdfplumber.open(args.pdf) as pdf:
        items = extract_page_items(pdf)
    lectures = extract_lectures(items)
    table_count = sum(1 for lecture in lectures for section in lecture["sections"] for block in section["blocks"] if block["kind"] == "table")
    if table_count != EXPECTED_TABLES:
        print(f"[ERROR] 期望 {EXPECTED_TABLES} 张结构化表格，实际 {table_count} 张", file=sys.stderr)
        return 1
    example_count = sum(1 for lecture in lectures for section in lecture["sections"] for block in section["blocks"] if block["kind"] == "example")
    section_count = sum(len(lecture["sections"]) for lecture in lectures)

    pack = json.loads(args.pack.read_text(encoding="utf-8"))
    verbatim_count, topic_count = map_questions(pack, lectures)
    lecture_pack = {
        "schemaVersion": 1,
        "subjectCode": "other_safety",
        "sourceTitle": SOURCE_TITLE,
        "lectures": lectures,
    }

    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    subject = next((item for item in manifest.get("subjects", []) if item.get("code") == "other_safety"), None)
    if subject is None:
        print("[ERROR] manifest.json 中未找到 other_safety", file=sys.stderr)
        return 1
    subject["lectureFile"] = "data/other_safety_lectures.json"

    print(
        f"lectures={len(lectures)} sections={section_count} tables={table_count} examples={example_count} "
        f"verbatim={verbatim_count} topic={topic_count} kps={len(pack['knowledgePoints'])}"
    )
    per_lecture = collections.Counter()
    for question in pack["questions"]:
        ref = question.get("lectureRef")
        if ref:
            per_lecture[ref["kpId"]] += 1
    print("questions_per_lecture:", " ".join(f"{lec['lessonNo']}:{per_lecture[lec['kpId']]}" for lec in lectures if per_lecture[lec["kpId"]]))

    if not args.dry_run:
        atomic_write_lf(args.output, json.dumps(lecture_pack, ensure_ascii=False, indent=2) + "\n")
        atomic_write_lf(args.pack, json.dumps(pack, ensure_ascii=False, indent=2) + "\n")
        atomic_write_lf(args.manifest, json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())