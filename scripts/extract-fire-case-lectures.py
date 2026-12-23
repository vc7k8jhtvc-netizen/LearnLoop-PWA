#!/usr/bin/env python3
"""从 2026《消防安全案例分析》教材精讲班 PDF 抽取离线讲义包 fire_case_lectures.json，
并将 fire_case.json 247 道真题重映射至 62 讲义考点与 pinpoint lectureRef 锚点。

用法:
  uv run --with-requirements scripts/requirements.txt python3 scripts/extract-fire-case-lectures.py \
    --pdf /path/to/fire_case_lecture.pdf \
    --case-json public/data/fire_case.json \
    --output-lectures public/data/fire_case_lectures.json \
    --cache /tmp/fire_case_pages_cache.json \
    --force
"""

from __future__ import annotations

import argparse
from difflib import SequenceMatcher
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
from typing import Any
import unicodedata

SCRIPT_DIR = Path(__file__).resolve().parent


def _load_table_helpers():
    spec = importlib.util.spec_from_file_location("reextract_lecture_tables", SCRIPT_DIR / "reextract-lecture-tables.py")
    if spec is None or spec.loader is None:
        raise RuntimeError("无法加载 scripts/reextract-lecture-tables.py")
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


TBL = _load_table_helpers()

SOURCE_TITLE = "2026 消防安全案例分析 教材精讲班 黄明峰"
LECTURE_GROUP = "2026教材精讲班"

LECTURE_RE = re.compile(r"^第(\d{1,2})讲\s*(.+)$")
SECTION_JIE_RE = re.compile(r"^第[一二三四五六七八九十百]+节\s*\S+")
SECTION_CN_RE = re.compile(r"^[一二三四五六七八九十]+、\S+")
SUB_HEADING_RE = re.compile(r"^（[一二三四五六七八九十]+）\S+")
PART_TITLE_RE = re.compile(r"^第[一二三四五六七八九十]+篇\s*\S+")
HEADER_NOISE_RE = re.compile(
    r"^(?:一级消防工程师-消防安全案例分析|\d+\s*/\s*296|网校授课体系.*|2026年消防课程体系.*|课书题一站式备考)$"
)
CASE_WALKTHROUGH_RE = re.compile(r"^第([一二三四五六七八九十\d]+)题[（(](20\d{2})年?[)）]$")
CASE_INTRO_END_RE = re.compile(r"^根据以上(?:背景)?(?:材料|资料)[，,]回答下列问题[:：]?")
CHOICE_Q_START_RE = re.compile(r"^(\d{1,2})[.．、]\s*(.+)$")
OPTION_LINE_RE = re.compile(r"^[A-E][.．、]\s*\S+")
ANSWER_LINE_RE = re.compile(r"^【?(?:参考)?答案】[:：]?|^答案[:：]")
SUBJ_ANS_START_RE = re.compile(r"^(\d{1,2})[.．、]?\s*答[:：]?(.*)$")
NOTE_LINE_RE = re.compile(r"^(?:口诀|记忆口诀|速记|总结|提示|注意|注|备考提示)[:：]")
LIST_START_RE = re.compile(r"^(?:\d+[.．、）)]|[（(]\d+[)）]|[①-⑩]|•\s*)")

# 严格对齐 src/__tests__/structuredTable.test.ts 校验正则
LEADING_BAD_PUNCT_RE = re.compile(r"^[、，。；：！？）》】]+")
MULTI_SEMICOLON_RE = re.compile(r"[；;]{2,}")
DIGIT_SPACE_DIGIT_RE = re.compile(r"(?<=\d)\s+(?=\d)")
HEADER_NUMBERED_ROW_RE = re.compile(r"^(?:\d+[.．、）)]|（\d+）)")


def get_lecture_chapter(lesson_no: int) -> str:
    if 1 <= lesson_no <= 2:
        return "第一篇 建筑防火案例分析 · 民用建筑分类与耐火等级"
    if lesson_no == 3:
        return "第一篇 建筑防火案例分析 · 民用建筑总平面布局"
    if 4 <= lesson_no <= 5:
        return "第一篇 建筑防火案例分析 · 民用建筑平面布置与灭火救援设施"
    if 6 <= lesson_no <= 8:
        return "第一篇 建筑防火案例分析 · 民用建筑防火分区与防火分隔"
    if 9 <= lesson_no <= 12:
        return "第一篇 建筑防火案例分析 · 民用建筑安全疏散"
    if lesson_no == 13:
        return "第一篇 建筑防火案例分析 · 建筑内装修与外保温防火"
    if lesson_no == 14:
        return "第一篇 建筑防火案例分析 · 工业建筑火灾危险性与耐火等级"
    if 15 <= lesson_no <= 16:
        return "第一篇 建筑防火案例分析 · 工业建筑总平面布局"
    if lesson_no == 17:
        return "第一篇 建筑防火案例分析 · 工业建筑平面布置与防火分隔"
    if lesson_no == 18:
        return "第一篇 建筑防火案例分析 · 工业建筑安全疏散"
    if 19 <= lesson_no <= 20:
        return "第一篇 建筑防火案例分析 · 建筑防爆"
    if 21 <= lesson_no <= 24:
        return "第一篇 建筑防火案例分析 · 案例应试技巧与真题演练"
    if lesson_no == 25:
        return "第二篇 消防设施应用案例分析 · 通用要求与维护管理"
    if 26 <= lesson_no <= 33:
        return "第二篇 消防设施应用案例分析 · 消防给水与消火栓系统"
    if 34 <= lesson_no <= 38:
        return "第二篇 消防设施应用案例分析 · 自动喷水灭火系统"
    if 39 <= lesson_no <= 41:
        return "第二篇 消防设施应用案例分析 · 气体灭火系统"
    if 42 <= lesson_no <= 43:
        return "第二篇 消防设施应用案例分析 · 建筑灭火器配置"
    if 44 <= lesson_no <= 45:
        return "第二篇 消防设施应用案例分析 · 应急照明和疏散指示系统"
    if 46 <= lesson_no <= 48:
        return "第二篇 消防设施应用案例分析 · 防烟排烟系统"
    if lesson_no == 49:
        return "第二篇 消防设施应用案例分析 · 消防供配电"
    if 50 <= lesson_no <= 56:
        return "第二篇 消防设施应用案例分析 · 火灾自动报警系统"
    if 57 <= lesson_no <= 58:
        return "第二篇 消防设施应用案例分析 · 泡沫灭火系统"
    if lesson_no == 59:
        return "第三篇 消防安全管理案例分析 · 高层民用建筑消防安全管理"
    if 60 <= lesson_no <= 61:
        return "第三篇 消防安全管理案例分析 · 大型商业综合体消防安全管理"
    return "第三篇 消防安全管理案例分析 · 综合体管理与消防法律责任"


def restore_heading_space(text: str) -> str:
    return re.sub(
        r"^(第(?:\d{1,2}讲|[一二三四五六七八九十百]+节|[一二三四五六七八九十]+篇))\s*(?=\S)",
        r"\1 ",
        text,
    )


def normalize_lecture_title(title: str) -> str:
    """统一第25–62讲标题风格，剥离讲次编号后的冗余章节中文序数前缀。"""
    t = restore_heading_space(title.strip())
    t = re.sub(r"^(第\d{1,2}讲\s+)[一二三四五六七八九十]+、", r"\1", t)
    t = t.replace("、三、法律责任", "与法律责任")
    return t


def normalize_prose_text(text: str) -> str:
    if not text:
        return ""
    s = text.replace("\r\n", "\n").replace("\r", "\n")
    s = s.replace("㎡", "m²").replace("°C", "℃").replace("％", "%").replace("／", "/").replace("ｍ", "m")
    s = re.sub(r"(?<=[\d/／（(\s·或及与和、])m2(?![0-9A-Za-z])", "m²", s)
    s = re.sub(r"(?<=[\d/／（(\s·或及与和、])m3(?![0-9A-Za-z])", "m³", s)
    s = re.sub(r"(?<=\d)\s*m[²2](?![0-9A-Za-z])", "m²", s)
    s = re.sub(r"(?<=\d)\s*m[³3](?![0-9A-Za-z])", "m³", s)
    s = re.sub(r"P/Mpa\b", "P/MPa", s)
    s = re.sub(r"(?<![A-Za-z])Mpa(?![A-Za-z])", "MPa", s)
    s = re.sub(r"(?<![A-Za-z])(\d+(?:\.\d+)?)S(?![A-Za-z0-9])", r"\1s", s)
    s = re.sub(r"(?<=[\u4e00-\u9fff，。；：、（）《》【】])[ \t]+(?=[\u4e00-\u9fff，。；：、（）《》【】])", "", s)
    s = re.sub(r"[ \t]{2,}", " ", s)
    return restore_heading_space(s.strip())


def clean_table_cell_strict(raw: str) -> str:
    txt = TBL.clean_cell_text(raw)
    txt = normalize_prose_text(txt)
    txt = LEADING_BAD_PUNCT_RE.sub("", txt).strip()
    txt = MULTI_SEMICOLON_RE.sub("；", txt)
    # 消除任意跨空白的数字间隔（包含换行），确保满足 not.toMatch(/\d\s+\d/)
    txt = DIGIT_SPACE_DIGIT_RE.sub(lambda m: "、" if "\n" in m.group(0) else "", txt)
    txt = txt.replace("％", "%").replace("／", "/")
    txt = LEADING_BAD_PUNCT_RE.sub("", txt).strip()
    return txt


def build_strict_grid_rows(page: Any, tbl: Any) -> tuple[list[dict[str, Any]], int] | None:
    cell_bboxes = [c for c in tbl.cells if c is not None]
    if not cell_bboxes:
        return None
    xs = TBL.cluster_coords([c[0] for c in cell_bboxes] + [c[2] for c in cell_bboxes])
    ys = TBL.cluster_coords([c[1] for c in cell_bboxes] + [c[3] for c in cell_bboxes])
    if len(xs) < 2 or len(ys) < 2:
        return None
    num_rows = len(ys) - 1
    num_cols = len(xs) - 1

    occupied: list[list[bool]] = [[False] * num_cols for _ in range(num_rows)]
    anchors: dict[tuple[int, int], dict[str, Any]] = {}

    # 按位置顺序放入网格，严格防止重叠或越界
    ordered_bboxes = sorted(cell_bboxes, key=lambda c: (TBL.find_nearest_index(ys, c[1]), TBL.find_nearest_index(xs, c[0])))
    for cx0, ctop, cx1, cbot in ordered_bboxes:
        r0 = max(0, min(num_rows - 1, TBL.find_nearest_index(ys, ctop)))
        r1 = max(r0 + 1, min(num_rows, TBL.find_nearest_index(ys, cbot)))
        c0 = max(0, min(num_cols - 1, TBL.find_nearest_index(xs, cx0)))
        c1 = max(c0 + 1, min(num_cols, TBL.find_nearest_index(xs, cx1)))

        if occupied[r0][c0]:
            continue
        # 裁剪跨度直至矩形区域内全空闲
        max_c1 = c0 + 1
        while max_c1 < c1 and not occupied[r0][max_c1]:
            max_c1 += 1
        c1 = max_c1
        max_r1 = r0 + 1
        while max_r1 < r1 and all(not occupied[max_r1][cc] for cc in range(c0, c1)):
            max_r1 += 1
        r1 = max_r1

        for rr in range(r0, r1):
            for cc in range(c0, c1):
                occupied[rr][cc] = True

        txt = clean_table_cell_strict(page.crop((cx0, ctop, cx1, cbot)).extract_text() or "")
        cell_obj: dict[str, Any] = {"text": txt}
        if r1 - r0 > 1:
            cell_obj["rowSpan"] = r1 - r0
        if c1 - c0 > 1:
            cell_obj["colSpan"] = c1 - c0
        anchors[(r0, c0)] = cell_obj

    # 补全稀疏缺失网格，确保 100% 矩形覆盖
    for rr in range(num_rows):
        for cc in range(num_cols):
            if not occupied[rr][cc]:
                occupied[rr][cc] = True
                crop_box = (xs[cc], ys[rr], xs[cc + 1], ys[rr + 1])
                txt = clean_table_cell_strict(page.crop(crop_box).extract_text() or "")
                anchors[(rr, cc)] = {"text": txt}

    # 安全剔除整行全空且不被跨行或自身不含 rowSpan 的冗余空行
    row_has_cross_span = [False] * num_rows
    for (r0, _), cell_obj in anchors.items():
        rs = int(cell_obj.get("rowSpan", 1))
        if rs > 1:
            for rr in range(r0, r0 + rs):
                row_has_cross_span[rr] = True

    rows: list[dict[str, Any]] = []
    for rr in range(num_rows):
        row_cells = [anchors[(rr, cc)] for cc in range(num_cols) if (rr, cc) in anchors]
        if not row_cells:
            continue
        if not row_has_cross_span[rr] and not any(c["text"] for c in row_cells):
            continue
        rows.append({"cells": row_cells})

    if not rows:
        return None
    return rows, num_cols


def finalize_table_data(rows: list[dict[str, Any]], total_cols: int, caption: str) -> dict[str, Any] | None:
    if not rows:
        return None

    # 抬升通栏标题行到 caption
    if (
        len(rows) >= 2
        and len(rows[0]["cells"]) == 1
        and int(rows[0]["cells"][0].get("colSpan", 1)) >= total_cols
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

    if not rows:
        return None

    # 处理左侧全高侧栏标题
    sidebar_kv = False
    if len(rows) >= 2 and len(rows[0]["cells"]) >= 2 and int(rows[0]["cells"][0].get("rowSpan", 1)) >= len(rows):
        side_title = rows[0]["cells"][0]["text"].replace("\n", " ").strip()
        rem_row0 = rows[0]["cells"][1:]
        if side_title and len(side_title) <= 40 and TBL._rem_row0_looks_like_header(rem_row0, len(rows)):
            if not caption:
                caption = side_title
            elif side_title not in caption:
                caption = f"{caption} · {side_title}"
            rows[0]["cells"] = rem_row0
            total_cols = max(1, total_cols - int(rows[0]["cells"][0].get("colSpan", 1) if False else 1))
        else:
            sidebar_kv = True

    # 如果是 1x1 边框装饰框，交由外层转成 note/text，不做无效表格
    if len(rows) == 1 and len(rows[0]["cells"]) == 1:
        return None

    row0_cells = rows[0]["cells"]
    row0_is_data = (
        len(rows) == 1
        or any(HEADER_NUMBERED_ROW_RE.match(c["text"].strip()) for c in row0_cells)
        or (
            len(row0_cells) == 2
            and len(row0_cells[1]["text"]) >= 28
            and any(p in row0_cells[1]["text"] for p in ("。", "；", "，"))
        )
        or (not any(int(c.get("colSpan", 1)) > 1 for c in row0_cells) and any(int(c.get("rowSpan", 1)) > 1 for c in row0_cells))
    )

    kv = sidebar_kv or row0_is_data or TBL.is_key_value_table(rows)
    table_data: dict[str, Any] = {"rows": rows}
    if caption:
        table_data["caption"] = caption

    if kv:
        table_data["keyValue"] = True
        if sidebar_kv:
            rows[0]["cells"][0]["isHeader"] = True
        elif row0_is_data and not TBL.is_key_value_table(rows):
            if len(row0_cells) >= 2 and len(row0_cells[0]["text"]) <= 22 and not HEADER_NUMBERED_ROW_RE.match(row0_cells[0]["text"].strip()):
                for r in rows:
                    if r["cells"] and len(r["cells"][0]["text"]) <= 22 and not HEADER_NUMBERED_ROW_RE.match(r["cells"][0]["text"].strip()):
                        r["cells"][0]["isHeader"] = True
        else:
            for r in rows:
                if r["cells"]:
                    r["cells"][0]["isHeader"] = True
    else:
        header_rows = 1
        if total_cols == 1:
            # 单列条目表不强制把第 0 项标作列头
            header_rows = 0
        elif len(rows) > 2 and any(int(c.get("colSpan", 1)) > 1 for c in rows[0]["cells"]):
            max_row0_span = max(int(c.get("rowSpan", 1)) for c in rows[0]["cells"])
            if max_row0_span <= min(3, len(rows) - 1):
                header_rows = max(1, max_row0_span)
        changed = True
        while changed and 0 < header_rows < len(rows):
            changed = False
            for ri in range(header_rows):
                for c in rows[ri]["cells"]:
                    end_r = ri + int(c.get("rowSpan", 1))
                    if end_r > header_rows:
                        header_rows = end_r
                        changed = True
        if header_rows >= len(rows) or header_rows > 3:
            table_data["keyValue"] = True
            if rows[0]["cells"]:
                rows[0]["cells"][0]["isHeader"] = True
        else:
            for ri in range(header_rows):
                rows[ri]["isHeader"] = True
                for c in rows[ri]["cells"]:
                    c["isHeader"] = True

    # 再校验一遍 structuredTable.test.ts 矩形完整性与表头约束
    if not verify_structured_table_invariants(table_data):
        return None
    return table_data


def verify_structured_table_invariants(tbl: dict[str, Any]) -> bool:
    rows = tbl.get("rows") or []
    if not rows:
        return False
    h_count = 0
    while h_count < len(rows) and rows[h_count].get("isHeader"):
        h_count += 1
    if h_count >= len(rows):
        return False
    grid: set[tuple[int, int]] = set()
    max_col = 0
    for ri, row in enumerate(rows):
        ci = 0
        for cell in row["cells"]:
            while (ri, ci) in grid:
                ci += 1
            rs = int(cell.get("rowSpan", 1))
            cs = int(cell.get("colSpan", 1))
            if ri + rs > len(rows):
                return False
            for dr in range(rs):
                for dc in range(cs):
                    key = (ri + dr, ci + dc)
                    if key in grid:
                        return False
                    grid.add(key)
            ci += cs
            if ci > max_col:
                max_col = ci
    for ri in range(len(rows)):
        for ci in range(max_col):
            if (ri, ci) not in grid:
                return False
    if not tbl.get("keyValue") and h_count > 0:
        r0_texts = [c["text"] for c in rows[0]["cells"]]
        for t in r0_texts:
            if HEADER_NUMBERED_ROW_RE.match(t):
                return False
        if len(r0_texts) == 2 and len(r0_texts[1]) >= 28 and re.search(r"[。；，]", r0_texts[1]):
            return False
    for ri in range(h_count):
        for cell in rows[ri]["cells"]:
            if ri + int(cell.get("rowSpan", 1)) > h_count:
                return False
    for row in rows:
        for cell in row["cells"]:
            t = cell["text"]
            if LEADING_BAD_PUNCT_RE.match(t) or MULTI_SEMICOLON_RE.search(t) or DIGIT_SPACE_DIGIT_RE.search(t):
                return False
            if "％" in t or "／" in t:
                return False
    return True


def extract_non_table_lines(page: Any, table_bboxes: list[tuple[float, float, float, float]]) -> list[dict[str, Any]]:
    def keep_obj(obj: dict[str, Any]) -> bool:
        if obj.get("object_type") != "char":
            return True
        cx = (float(obj["x0"]) + float(obj["x1"])) / 2.0
        cy = (float(obj["top"]) + float(obj["bottom"])) / 2.0
        for bx0, btop, bx1, bbot in table_bboxes:
            if bx0 - 1.5 <= cx <= bx1 + 1.5 and btop - 1.5 <= cy <= bbot + 1.5:
                return False
        return True

    filtered = page.filter(keep_obj)
    words = filtered.extract_words(x_tolerance=2.0, y_tolerance=3.0, keep_blank_chars=False)
    if not words:
        return []
    words.sort(key=lambda w: (float(w["top"]), float(w["x0"])))

    grouped: list[list[dict[str, Any]]] = []
    for w in words:
        if not grouped or abs(float(w["top"]) - float(grouped[-1][0]["top"])) > 3.5:
            grouped.append([w])
        else:
            grouped[-1].append(w)

    lines: list[dict[str, Any]] = []
    for grp in grouped:
        grp.sort(key=lambda w: float(w["x0"]))
        raw_text = " ".join(w["text"] for w in grp)
        cleaned = normalize_prose_text(raw_text)
        if not cleaned or HEADER_NOISE_RE.match(cleaned):
            continue
        lines.append({"top": float(grp[0]["top"]), "text": cleaned})
    return lines


def extract_pdf_pages_cached(pdf_path: Path, cache_path: Path | None) -> list[dict[str, Any]]:
    if cache_path and cache_path.is_file():
        return json.loads(cache_path.read_text(encoding="utf-8"))

    try:
        import pdfplumber  # type: ignore
    except ImportError as exc:
        raise SystemExit("缺少依赖 pdfplumber，请使用 uv run --with pdfplumber 运行") from exc

    pages_out: list[dict[str, Any]] = []
    with pdfplumber.open(str(pdf_path)) as pdf:
        total = len(pdf.pages)
        for pno in range(3, total + 1):
            page = pdf.pages[pno - 1].dedupe_chars(tolerance=1.2)
            found = page.find_tables(
                table_settings={
                    "vertical_strategy": "lines",
                    "horizontal_strategy": "lines",
                    "snap_tolerance": 3,
                    "join_tolerance": 3,
                    "intersection_tolerance": 3,
                }
            )
            page_tables: list[dict[str, Any]] = []
            excluded_bboxes: list[tuple[float, float, float, float]] = []
            for tbl in sorted(found, key=lambda t: t.bbox[1]):
                built = build_strict_grid_rows(page, tbl)
                if built is None:
                    continue
                rows, total_cols = built
                caption = normalize_prose_text(TBL.extract_caption_above(page, tbl.bbox))
                table_data = finalize_table_data(rows, total_cols, caption)
                if table_data is None:
                    # 1x1 装饰框等：不作为表格排除，保留其中文本进正文
                    continue
                excluded_bboxes.append(tuple(float(v) for v in tbl.bbox))
                md = TBL.build_markdown_fallback(table_data)
                if md.startswith("【表】"):
                    md = md[3:].lstrip()
                page_tables.append(
                    {
                        "page": pno,
                        "bbox": [float(v) for v in tbl.bbox],
                        "caption": table_data.get("caption", ""),
                        "table_data": table_data,
                        "markdown": md,
                        "plain_text": TBL.table_body_text(table_data["rows"]),
                    }
                )

            lines = extract_non_table_lines(page, excluded_bboxes)
            # 若正文末尾紧邻表标题且已并入 table_data['caption']，去掉重复的孤立表题行
            captions_on_page = {t["caption"] for t in page_tables if t["caption"]}
            dedup_lines = [ln for ln in lines if ln["text"] not in captions_on_page]
            pages_out.append(
                {
                    "page": pno,
                    "height": float(page.height),
                    "lines": dedup_lines,
                    "tables": page_tables,
                }
            )

    if cache_path:
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        cache_path.write_text(json.dumps(pages_out, ensure_ascii=False), encoding="utf-8")
    return pages_out


def merge_cross_page_tables(pages_data: list[dict[str, Any]]) -> list[dict[str, Any]]:
    heights = {p["page"]: p["height"] for p in pages_data}
    tables_by_page: dict[int, list[dict[str, Any]]] = {p["page"]: p["tables"] for p in pages_data}
    skip_next_first: set[tuple[int, int]] = set()

    for p in pages_data:
        pno = p["page"]
        tbls = p["tables"]
        if not tbls:
            continue
        last_tbl = tbls[-1]
        if (pno, len(tbls) - 1) in skip_next_first:
            continue
        next_tbls = tables_by_page.get(pno + 1, [])
        if not next_tbls:
            continue
        nxt = next_tbls[0]
        # 若跨页衔接（前表贴近页底且后表贴近页顶、列数一致且无新表号或表号一致）
        if last_tbl["bbox"][3] < heights[pno] * 0.72 or nxt["bbox"][1] > heights[pno + 1] * 0.22:
            continue
        c1 = max(sum(int(c.get("colSpan", 1)) for c in r["cells"]) for r in last_tbl["table_data"]["rows"])
        c2 = max(sum(int(c.get("colSpan", 1)) for c in r["cells"]) for r in nxt["table_data"]["rows"])
        if c1 != c2:
            continue
        cap1 = TBL.caption_id(last_tbl["caption"])
        cap2 = TBL.caption_id(nxt["caption"])
        if cap2 and cap1 != cap2:
            continue
        r0_1 = tuple(TBL.normalize_for_similarity(c["text"]) for c in last_tbl["table_data"]["rows"][0]["cells"])
        r0_2 = tuple(TBL.normalize_for_similarity(c["text"]) for c in nxt["table_data"]["rows"][0]["cells"])
        if not cap2 and nxt["caption"]:
            continue
        if cap1 == cap2 or (any(r0_1) and r0_1 == r0_2):
            merged_rows = [dict(r) for r in last_tbl["table_data"]["rows"]]
            hdr_texts = [c["text"] for c in merged_rows[0]["cells"]]
            nxt_rows = nxt["table_data"]["rows"]
            start_idx = 1 if nxt_rows and [c["text"] for c in nxt_rows[0]["cells"]] == hdr_texts else 0
            for nr in nxt_rows[start_idx:]:
                nr_copy = dict(nr)
                if not last_tbl["table_data"].get("keyValue"):
                    nr_copy.pop("isHeader", None)
                    nr_copy["cells"] = [{k: v for k, v in c.items() if k != "isHeader"} for c in nr_copy["cells"]]
                merged_rows.append(nr_copy)
            cand_data: dict[str, Any] = {"rows": merged_rows}
            if last_tbl["table_data"].get("caption"):
                cand_data["caption"] = last_tbl["table_data"]["caption"]
            if last_tbl["table_data"].get("keyValue"):
                cand_data["keyValue"] = True
            if verify_structured_table_invariants(cand_data):
                last_tbl["table_data"] = cand_data
                last_tbl["markdown"] = TBL.build_markdown_fallback(cand_data)
                skip_next_first.add((pno + 1, 0))

    for p in pages_data:
        pno = p["page"]
        p["tables"] = [t for idx, t in enumerate(p["tables"]) if (pno, idx) not in skip_next_first]
    return pages_data


def split_paragraph_lines(lines: list[tuple[int, str]]) -> list[tuple[int, str]]:
    """将同一连续正文段内的 PDF 换行拼接为自然段。"""
    if not lines:
        return []
    paras: list[tuple[int, list[str]]] = []
    for pno, text in lines:
        if not paras or LIST_START_RE.match(text):
            paras.append((pno, [text]))
            continue
        prev_list = paras[-1][1]
        prev = prev_list[-1]
        # 上行以完整句末标点结束且当前行像新句开头 -> 分段
        if prev.endswith(("。", "！", "？")) and len(prev) >= 24:
            paras.append((pno, [text]))
        elif re.search(r"[A-Za-z0-9]$", prev) and re.match(r"^[A-Za-z]", text):
            prev_list[-1] = prev + " " + text
        else:
            prev_list[-1] = prev + text
    return [(pno, "\n".join(parts).strip()) for pno, parts in paras if parts]


def flush_text_buffer(blocks: list[dict[str, Any]], text_buf: list[tuple[int, str]]) -> None:
    if not text_buf:
        return
    for pno, para in split_paragraph_lines(text_buf):
        if para:
            kind = "note" if NOTE_LINE_RE.match(para) else "text"
            blocks.append({"kind": kind, "page": pno, "text": para})
    text_buf.clear()


def parse_case_walkthrough_blocks(items: list[tuple[int, str]]) -> list[dict[str, Any]]:
    """将真题案例讲解块解析为：案例标题 + 案例背景正文 + 若干可折叠【答案】的随堂例题。"""
    if not items:
        return []
    out: list[dict[str, Any]] = []
    # 检查是否包含选择题（【答案】ABC）还是简答题（N、答：）
    has_choice = any(OPTION_LINE_RE.match(txt) or re.match(r"^【?(?:参考)?答案】?[A-E]+", txt) for _, txt in items)

    if has_choice:
        bg_buf: list[tuple[int, str]] = []
        idx = 0
        # 收集到第一道选择题之前的背景材料
        while idx < len(items):
            pno, txt = items[idx]
            if CHOICE_Q_START_RE.match(txt) and idx + 1 < len(items) and any(
                OPTION_LINE_RE.match(items[j][1]) for j in range(idx + 1, min(idx + 8, len(items)))
            ):
                break
            if CASE_INTRO_END_RE.match(txt):
                bg_buf.append((pno, txt))
                idx += 1
                break
            bg_buf.append((pno, txt))
            idx += 1
        flush_text_buffer(out, bg_buf)

        # 逐题提取选择题
        cur_q: list[tuple[int, str]] = []
        while idx < len(items):
            pno, txt = items[idx]
            is_new_q = bool(
                CHOICE_Q_START_RE.match(txt)
                and cur_q
                and any(ANSWER_LINE_RE.match(t) or OPTION_LINE_RE.match(t) for _, t in cur_q)
            )
            if is_new_q:
                _emit_choice_example(out, cur_q)
                cur_q = [(pno, txt)]
            else:
                cur_q.append((pno, txt))
            idx += 1
        if cur_q:
            _emit_choice_example(out, cur_q)
        return out

    # 主观案例：拆出背景材料、设问、答案
    intro_idx = next((i for i, (_, t) in enumerate(items) if CASE_INTRO_END_RE.match(t)), -1)
    if intro_idx == -1:
        # 查找第一个 "1.答：" 或 "1、答：" 之前的提问行
        ans_idx = next((i for i, (_, t) in enumerate(items) if SUBJ_ANS_START_RE.match(t) or ANSWER_LINE_RE.match(t)), -1)
        if ans_idx == -1:
            flush_text_buffer(out, items)
            return out
        bg_items = items[:ans_idx]
        flush_text_buffer(out, bg_items)
        ans_lines = "\n".join(t for _, t in items[ans_idx:])
        out.append({"kind": "example", "page": items[0][0], "text": f"{items[0][1]}\n【答案】\n{ans_lines}"})
        return out

    flush_text_buffer(out, items[: intro_idx + 1])
    rest = items[intro_idx + 1 :]
    if not rest:
        return out

    # 区分提问区与答案区
    first_ans = next((i for i, (_, t) in enumerate(rest) if SUBJ_ANS_START_RE.match(t) or ANSWER_LINE_RE.match(t)), -1)
    if first_ans == -1:
        flush_text_buffer(out, rest)
        return out

    q_items = rest[:first_ans]
    a_items = rest[first_ans:]

    # 尝试按编号配对多道主观小题
    q_groups: dict[int, tuple[int, list[str]]] = {}
    cur_q_no: int | None = None
    for pno, txt in q_items:
        m = CHOICE_Q_START_RE.match(txt)
        if m:
            cur_q_no = int(m.group(1))
            q_groups[cur_q_no] = (pno, [txt])
        elif cur_q_no is not None:
            q_groups[cur_q_no][1].append(txt)

    a_groups: dict[int, list[str]] = {}
    cur_a_no: int | None = None
    for _, txt in a_items:
        m = SUBJ_ANS_START_RE.match(txt)
        if m:
            cur_a_no = int(m.group(1))
            rem = m.group(2).strip()
            a_groups[cur_a_no] = [rem] if rem else []
        elif cur_a_no is not None:
            a_groups[cur_a_no].append(txt)

    if q_groups and set(q_groups.keys()) & set(a_groups.keys()):
        for q_no in sorted(q_groups.keys()):
            qp, qlines = q_groups[q_no]
            q_text = " ".join(qlines).strip()
            ans_lines = a_groups.get(q_no, [])
            if ans_lines:
                ans_text = "\n".join(ans_lines).strip()
                out.append({"kind": "example", "page": qp, "text": f"{q_text}\n【答案】\n{ans_text}"})
            else:
                out.append({"kind": "example", "page": qp, "text": q_text})
        return out

    # 未能一一配对时，合并为一条包含折叠答案的随堂例题
    q_joined = "\n".join(t for _, t in q_items).strip() or items[0][1]
    a_joined = "\n".join(t for _, t in a_items).strip()
    out.append({"kind": "example", "page": rest[0][0], "text": f"{q_joined}\n【答案】\n{a_joined}"})
    return out


def _emit_choice_example(out: list[dict[str, Any]], lines: list[tuple[int, str]]) -> None:
    if not lines:
        return
    pno = lines[0][0]
    joined_lines: list[str] = []
    for _, txt in lines:
        if (
            CHOICE_Q_START_RE.match(txt)
            or OPTION_LINE_RE.match(txt)
            or ANSWER_LINE_RE.match(txt)
            or not joined_lines
        ):
            if ANSWER_LINE_RE.match(txt):
                norm_ans = re.sub(r"^【?(?:参考)?答案】?[:：]?|^答案[:：]", "【答案】", txt).strip()
                joined_lines.append(norm_ans)
            else:
                joined_lines.append(txt)
        else:
            joined_lines[-1] = joined_lines[-1] + txt
    out.append({"kind": "example", "page": pno, "text": "\n".join(joined_lines)})


def extract_lectures_structure(pages_data: list[dict[str, Any]]) -> list[dict[str, Any]]:
    # 将每页的文本行与表格按垂直 y 坐标统一归并成阅读流事件
    events: list[tuple[int, str, Any]] = []
    for p in pages_data:
        pno = p["page"]
        items: list[tuple[float, str, Any]] = []
        for ln in p["lines"]:
            items.append((ln["top"], "line", ln["text"]))
        for tb in p["tables"]:
            items.append((tb["bbox"][1], "table", tb))
        items.sort(key=lambda it: it[0])
        for _, kind, payload in items:
            events.append((pno, kind, payload))

    lectures: list[dict[str, Any]] = []
    cur_lec: dict[str, Any] | None = None
    cur_sec: dict[str, Any] | None = None
    text_buf: list[tuple[int, str]] = []
    case_buf: list[tuple[int, str]] | None = None
    choice_buf: list[tuple[int, str]] | None = None

    def flush_active_example_buffers() -> None:
        nonlocal case_buf, choice_buf
        if cur_sec is None:
            return
        if case_buf is not None:
            cur_sec["blocks"].extend(parse_case_walkthrough_blocks(case_buf))
            case_buf = None
        if choice_buf is not None:
            _emit_choice_example(cur_sec["blocks"], choice_buf)
            choice_buf = None

    def ensure_section(title: str, pno: int) -> None:
        nonlocal cur_sec
        assert cur_lec is not None
        flush_text_buffer(cur_sec["blocks"] if cur_sec else [], text_buf)
        flush_active_example_buffers()
        sec_idx = len(cur_lec["sections"]) + 1
        cur_sec = {
            "id": f"s{sec_idx}",
            "title": title,
            "pageStart": pno,
            "pageEnd": pno,
            "blocks": [],
        }
        cur_lec["sections"].append(cur_sec)

    for idx_ev, (pno, ev_kind, payload) in enumerate(events):
        if ev_kind == "table":
            if cur_lec is None:
                continue
            if cur_sec is None:
                short_t = re.sub(r"^第\d+讲\s+", "", cur_lec["title"]).strip()
                ensure_section(short_t, pno)
            flush_text_buffer(cur_sec["blocks"], text_buf)
            flush_active_example_buffers()
            cur_sec["blocks"].append(
                {
                    "kind": "table",
                    "page": pno,
                    "text": payload["markdown"],
                    "table": payload["table_data"],
                }
            )
            cur_sec["pageEnd"] = max(cur_sec["pageEnd"], pno)
            cur_lec["pageEnd"] = max(cur_lec["pageEnd"], pno)
            continue

        txt = restore_heading_space(str(payload))
        m_lec = LECTURE_RE.match(txt)
        if m_lec:
            if cur_sec is not None:
                flush_text_buffer(cur_sec["blocks"], text_buf)
                flush_active_example_buffers()
            lesson_no = int(m_lec.group(1))
            kp_id = 900 + lesson_no
            cur_lec = {
                "kpId": kp_id,
                "code": f"fire_case.lecture2026.lesson{lesson_no:03d}",
                "lessonNo": lesson_no,
                "title": normalize_lecture_title(txt),
                "chapter": get_lecture_chapter(lesson_no),
                "pageStart": pno,
                "pageEnd": pno,
                "outline": [],
                "sections": [],
            }
            lectures.append(cur_lec)
            cur_sec = None
            continue

        if cur_lec is None:
            continue

        cur_lec["pageEnd"] = max(cur_lec["pageEnd"], pno)
        if PART_TITLE_RE.match(txt) and len(txt) <= 30:
            # “第一篇 ...”等篇分隔行，跳过以免混入正文
            continue

        # 检测到真题案例演练标题（例如“第四题（2024）”）
        if CASE_WALKTHROUGH_RE.match(txt):
            if cur_sec is None:
                short_t = re.sub(r"^第\d+讲\s+", "", cur_lec["title"]).strip()
                ensure_section(short_t, pno)
            flush_text_buffer(cur_sec["blocks"], text_buf)
            flush_active_example_buffers()
            cur_sec["blocks"].append({"kind": "heading", "page": pno, "text": txt})
            case_buf = [(pno, txt)]
            cur_sec["pageEnd"] = max(cur_sec["pageEnd"], pno)
            continue

        # 检测到独立小节标题
        is_section_heading = bool(
            (SECTION_JIE_RE.match(txt) and len(txt) <= 45)
            or (
                SECTION_CN_RE.match(txt)
                and len(txt) <= 40
                and not txt.endswith(("。", "；", "：", "，"))
                and case_buf is None
                and choice_buf is None
            )
        )
        if is_section_heading:
            ensure_section(txt, pno)
            continue

        if cur_sec is None:
            short_t = re.sub(r"^第\d+讲\s+", "", cur_lec["title"]).strip()
            ensure_section(short_t, pno)
        cur_sec["pageEnd"] = max(cur_sec["pageEnd"], pno)

        if case_buf is not None:
            case_buf.append((pno, txt))
            continue

        # 检测非案例标题或跨表后的独立选择题例题
        if choice_buf is not None:
            if SUB_HEADING_RE.match(txt) and len(txt) <= 38:
                flush_active_example_buffers()
                cur_sec["blocks"].append({"kind": "heading", "page": pno, "text": txt})
                continue
            if CHOICE_Q_START_RE.match(txt) and any(ANSWER_LINE_RE.match(t) for _, t in choice_buf):
                _emit_choice_example(cur_sec["blocks"], choice_buf)
                choice_buf = [(pno, txt)]
                continue
            choice_buf.append((pno, txt))
            if ANSWER_LINE_RE.match(txt) and len(ANSWER_LINE_RE.sub("", txt).strip()) > 0:
                _emit_choice_example(cur_sec["blocks"], choice_buf)
                choice_buf = None
            continue

        if CHOICE_Q_START_RE.match(txt):
            has_upcoming_opts = any(
                events[j][1] == "line" and OPTION_LINE_RE.match(str(events[j][2]))
                for j in range(idx_ev + 1, min(idx_ev + 10, len(events)))
                if not (events[j][1] == "line" and LECTURE_RE.match(restore_heading_space(str(events[j][2]))))
            )
            if has_upcoming_opts:
                flush_text_buffer(cur_sec["blocks"], text_buf)
                choice_buf = [(pno, txt)]
                continue

        if SUB_HEADING_RE.match(txt) and len(txt) <= 38 and not txt.endswith(("。", "；")):
            flush_text_buffer(cur_sec["blocks"], text_buf)
            cur_sec["blocks"].append({"kind": "heading", "page": pno, "text": txt})
            continue

        if NOTE_LINE_RE.match(txt):
            flush_text_buffer(cur_sec["blocks"], text_buf)
            text_buf.append((pno, txt))
            continue

        text_buf.append((pno, txt))

    if cur_sec is not None:
        flush_text_buffer(cur_sec["blocks"], text_buf)
        flush_active_example_buffers()

    # 清理并补齐每讲的非空 sections、outline 与 page 范围
    for lec in lectures:
        clean_secs: list[dict[str, Any]] = []
        for sec in lec["sections"]:
            if not sec["blocks"]:
                continue
            sec["id"] = f"s{len(clean_secs) + 1}"
            sec["pageEnd"] = max(sec["pageStart"], sec["pageEnd"])
            clean_secs.append(sec)
        if not clean_secs:
            short_t = re.sub(r"^第\d+讲\s+", "", lec["title"]).strip()
            clean_secs = [
                {
                    "id": "s1",
                    "title": short_t,
                    "pageStart": lec["pageStart"],
                    "pageEnd": lec["pageEnd"],
                    "blocks": [{"kind": "text", "page": lec["pageStart"], "text": lec["title"]}],
                }
            ]
        lec["sections"] = clean_secs
        lec["pageEnd"] = max(lec["pageStart"], max(s["pageEnd"] for s in clean_secs))
        seen_titles: set[str] = set()
        outline: list[str] = []
        for s in clean_secs:
            t = s["title"]
            if t not in seen_titles:
                seen_titles.add(t)
                outline.append(t)
                if len(outline) >= 8:
                    break
        lec["outline"] = outline

    return lectures


def _extract_ngrams(text: str) -> set[str]:
    clean = re.sub(r"[\s，。；：、（）()【】\[\]“”\"'‘’,.!?！？·\-—/]+", "", text.lower())
    if len(clean) < 2:
        return {clean} if clean else set()
    return {clean[i : i + 2] for i in range(len(clean) - 1)} | {clean[i : i + 3] for i in range(max(0, len(clean) - 2))}


DRILL_ONLY_KP_IDS: set[int] = {902, 908, 912, 916, 920, 921, 922, 923, 924, 933, 938, 941, 943, 948, 955, 956}

# 精确领域引导规则：帮助每道真题优先对齐到准确的讲义章节范围（结合词法打分精选具体讲次）
DOMAIN_ROUTERS: list[tuple[re.Pattern[str], list[int], float]] = [
    (re.compile(r"商业服务网点|住宅部分与.*分隔|一类高层|二类高层|建筑分类|建筑类别|耐火等级|建筑高度"), [901, 906], 28.0),
    (re.compile(r"防火间距|消防车道|登高操作场地|扑救面|环形车道|回车场"), [903, 915], 26.0),
    (re.compile(r"消防电梯|消防救援口|消防救援窗|灭火救援窗|直升机停机坪|客梯.*疏散"), [905, 917], 28.0),
    (re.compile(r"防火门|防火窗|防火卷帘|防火阀|防火封堵"), [907, 906], 30.0),
    (re.compile(r"防火分区|防火分隔|防火墙|中庭|下沉式广场|防风雨篷"), [906, 907, 917], 26.0),
    (re.compile(r"疏散距离|疏散宽度|百人宽度|疏散人数|安全疏散方面"), [909, 910, 911], 32.0),
    (re.compile(r"安全出口|疏散门|疏散走道|避难走道"), [910, 909, 911], 28.0),
    (re.compile(r"剪刀楼梯|防烟楼梯|封闭楼梯|避难间|避难层"), [911, 910, 918], 28.0),
    (re.compile(r"装修材料|内部装修|顶棚|墙面|外墙外保温|保温材料|防护层|A级|B1级|B2级"), [913], 32.0),
    (re.compile(r"甲类厂房|乙类厂房|丙类厂房|甲类仓库|丙类仓库|丁类|戊类|生产的火灾危险性|储存物品|中间仓库|中间储罐"), [914, 915, 917, 918], 28.0),
    (re.compile(r"防爆|泄压面积|有爆炸危险|不发火花|爆炸性气体|爆炸性粉尘"), [919], 32.0),
    (re.compile(r"重大火灾隐患|GB\s*35181|消防控制室.*值班|GB\s*25506|维护管理.*通用|维保.*通用|挂牌或标识|设施.*标识|挂牌"), [925, 959, 960, 961], 30.0),
    (re.compile(r"消防水池|高位消防水箱|水箱间|消防水箱|有效容积"), [926, 929], 30.0),
    (re.compile(r"消防水泵|稳压泵|稳压设施|水泵控制柜|分区供水|流量开关|低压压力开关"), [928, 927, 931], 30.0),
    (re.compile(r"消火栓|水泵接合器|消防给水|GB\s*50974"), [930, 932, 929, 931], 28.0),
    (re.compile(r"火灾危险等级|喷水强度|作用面积|系统选型|工作原理与适用范围"), [934, 935], 30.0),
    (re.compile(r"自动喷水|洒水喷头|湿式报警阀|预作用|干式报警阀|雨淋阀|末端试水|水流指示器|水力警铃|PVC-C|通透性吊顶|喷淋"), [935, 936, 937, 934], 28.0),
    (re.compile(r"气体灭火|七氟丙烷|IG541|二氧化碳|CO2|选择阀|驱动气瓶|储瓶间|集流管|模拟启动|模拟喷气|低泄高封阀|泄压口"), [939, 940], 32.0),
    (re.compile(r"灭火器|MF/ABC|灭火级别|送修|报废|翻盖|灭火器箱"), [942], 34.0),
    (re.compile(r"应急照明|疏散指示|标志灯|集中电源|地面水平照度|持续应急工作时间|GB\s*51309"), [944, 945], 34.0),
    (re.compile(r"排烟|防烟|加压送风|挡烟垂壁|排烟防火阀|风速|风量|压差|余压|补风|GB\s*51251|GB/T\s*44481.*防烟排烟"), [946, 947], 30.0),
    (re.compile(r"消防用电|负荷等级|消防供配电|双电源|应急电源|柴油发电机|EPS|日常用电|用电管理|配电箱|剩余电流|电气火灾"), [949, 950, 954, 959], 34.0),
    (re.compile(r"火灾自动报警|火灾报警控制器|感烟|感温|线型光束|手动火灾报警按钮|图形显示装置|声光警报|火灾警报器|控制模块|总线隔离|防火门监控器|联动控制"), [951, 952, 953, 954, 950], 28.0),
    (re.compile(r"泡沫灭火|泡沫液|泡沫比例|泡沫-水喷淋|GB\s*50151|喷泡沫试验"), [957, 958], 34.0),
    (re.compile(r"日常消防安全管理|高层民用建筑消防安全管理|应急管理部令第\s*5\s*号|电动自行车.*停放充电"), [959, 960, 961], 32.0),
    (re.compile(r"大型商业综合体|应急消.{0,6}314|用火.*动火|灭火和应急.*预案|防火巡查|消防档案|补漆|涂漆"), [960, 961, 962], 24.0),
    (re.compile(r"中华人民共和国消防法|社会消防技术服务管理规定|告知承诺|公众聚集场所|法律责任|从业条件|执业行为|延伸调查|行政处罚|不具备从业条件|立案查处"), [962], 32.0),
]

PRIOR_TOPIC_CANDIDATES: dict[int, list[int]] = {
    901: [914, 915, 917, 918, 919],
    902: [901, 903, 904, 906, 907],
    903: [909, 910, 911, 918],
    904: [903, 905, 915, 917],
    905: [913],
    906: [926, 927, 928, 929, 930, 931, 932],
    907: [934, 935, 936, 937],
    908: [950, 951, 952, 953, 954],
    909: [946, 947],
    910: [939, 940, 957, 958],
    911: [942],
    912: [944, 945],
    913: [949, 954, 959],
    914: [959, 960, 961, 962, 925],
    915: [962, 925],
}


def remap_questions_and_link_examples(
    case_pack: dict[str, Any],
    lectures: list[dict[str, Any]],
) -> tuple[dict[str, Any], dict[str, int]]:
    case_by_id = {cm["id"]: cm for cm in case_pack.get("caseMaterials", [])}
    lec_by_kp = {lec["kpId"]: lec for lec in lectures}
    theory_lectures = [lec for lec in lectures if lec["kpId"] not in DRILL_ONLY_KP_IDS]

    # 为每讲与每小节建立词法索引
    lec_ngrams: dict[int, set[str]] = {}
    sec_ngrams: dict[tuple[int, str], set[str]] = {}
    sec_title_ngrams: dict[tuple[int, str], set[str]] = {}
    for lec in lectures:
        kp_id = lec["kpId"]
        parts = [lec["title"], lec["chapter"]]
        for sec in lec["sections"]:
            sec_txt = sec["title"] + " " + " ".join(b["text"][:400] for b in sec["blocks"])
            sec_ngrams[(kp_id, sec["id"])] = _extract_ngrams(sec_txt)
            sec_title_ngrams[(kp_id, sec["id"])] = _extract_ngrams(sec["title"])
            parts.append(sec_txt)
        lec_ngrams[kp_id] = _extract_ngrams(" ".join(parts))

    # Pass 1: 仅在主讲理论/规范讲次（排除 DRILL_ONLY_KP_IDS）中匹配 1-2 个相关考点及小节
    for q in case_pack["questions"]:
        cm = case_by_id.get(q.get("caseId", ""))
        stem_txt = q.get("stem", "")
        opt_txt = " ".join(o["text"] for o in q.get("options", []))
        ref_txt = q.get("referenceAnswer", "")
        exp_txt = q.get("explanation", "")
        ctx_txt = cm["content"] if cm else ""

        q_no_exp_txt = f"{stem_txt}\n{opt_txt}\n{ref_txt}".strip()
        q_core_txt = f"{q_no_exp_txt}\n{exp_txt}".strip()
        full_txt = f"{q_core_txt}\n{ctx_txt}".strip()

        q_no_exp_grams = _extract_ngrams(q_no_exp_txt)
        q_grams = _extract_ngrams(q_core_txt)
        full_grams = _extract_ngrams(full_txt)

        scores: dict[int, float] = {lec["kpId"]: 0.0 for lec in theory_lectures}

        # 1) 分层领域路由加权：题干(1.6x) > 选项与参考答案(1.0x) > 解析(0.55x) > 案例背景(0.25x)
        opts_ref_txt = f"{opt_txt}\n{ref_txt}"
        for pat, target_kps, weight in DOMAIN_ROUTERS:
            tier_mult = 0.0
            if pat.search(stem_txt):
                tier_mult = 1.6
            elif pat.search(opts_ref_txt):
                tier_mult = 1.0
            elif pat.search(exp_txt):
                tier_mult = 0.55
            elif pat.search(ctx_txt):
                tier_mult = 0.25
            if tier_mult > 0.0:
                for idx, tid in enumerate(target_kps):
                    if tid in scores:
                        scores[tid] += weight * tier_mult - idx * 0.6

        # 2) 原 15 专题先验作为柔性和弦信号
        for prior_idx, prior_kp in enumerate(q.get("kpIds", [])):
            cands = PRIOR_TOPIC_CANDIDATES.get(prior_kp, [])
            prior_w = 10.0 if prior_idx == 0 else 4.0
            for cid in cands:
                if cid not in scores:
                    continue
                if prior_kp == 910:
                    if "泡沫" in full_txt and cid in (957, 958):
                        scores[cid] += prior_w + 8.0
                    elif "泡沫" not in q_core_txt and cid in (939, 940):
                        scores[cid] += prior_w
                else:
                    scores[cid] += prior_w

        # 3) 工业 vs 民用场景分流（仅对含工业关键词且非纯设备检测的题适度加权）
        is_industrial_stem = bool(re.search(r"厂房|仓库|车间|甲类|乙类|丙类|丁类|戊类|工业建筑", q_no_exp_txt))
        is_industrial_ctx = bool(re.search(r"厂房|仓库|车间|甲类|乙类|丙类|丁类|戊类|工业建筑", ctx_txt))
        if is_industrial_stem:
            for tid in (914, 915, 917, 918, 919):
                if tid in scores:
                    scores[tid] += 8.0
        elif is_industrial_ctx:
            for tid in (914, 915, 917, 918, 919):
                if tid in scores:
                    scores[tid] += 2.0
        else:
            for tid in (914, 915, 917, 918, 919):
                if tid in scores:
                    scores[tid] -= 5.0

        # 4) 检测/维护管理 vs 设计选型讲次精细分流
        is_inspect = bool(re.search(r"检测|检查|测试|调试|维护|保养|故障|原因|不动作|未亮|偏小|GB/T\s*44481", q_no_exp_txt))
        for lec in theory_lectures:
            kp_id = lec["kpId"]
            l_grams = lec_ngrams[kp_id]
            core_overlap = len(q_grams & l_grams) / max(1.0, len(q_grams) ** 0.65)
            ctx_overlap = len(full_grams & l_grams) / max(1.0, len(full_grams) ** 0.7)
            scores[kp_id] += core_overlap * 14.0 + ctx_overlap * 3.0
            if is_inspect and re.search(r"检查|检测|维护|故障|（[五六七八]|[（(][四五六七八][）)]", lec["title"]):
                scores[kp_id] += 5.0

        ranked = sorted(scores.items(), key=lambda item: (-item[1], item[0]))
        primary_kp_id = ranked[0][0]
        picked_kps = [primary_kp_id]
        if len(ranked) > 1 and ranked[1][1] >= ranked[0][1] * 0.86 and ranked[1][1] >= 18.0:
            sec_kp_id = ranked[1][0]
            if sec_kp_id != primary_kp_id:
                picked_kps.append(sec_kp_id)
        q["kpIds"] = picked_kps

        # 在主讲次内挑选得分最高的小节作为 topic lectureRef（小节标题匹配给予 3x 权重）
        primary_lec = lec_by_kp[primary_kp_id]
        best_sec = primary_lec["sections"][0]
        best_sec_score = -1.0
        for sec in primary_lec["sections"]:
            sg = sec_ngrams[(primary_kp_id, sec["id"])]
            tg = sec_title_ngrams[(primary_kp_id, sec["id"])]
            body_sc = len(q_no_exp_grams & sg) / max(1.0, len(q_no_exp_grams) ** 0.6)
            title_sc = len(q_no_exp_grams & tg) / max(1.0, len(tg) ** 0.5)
            sc = body_sc + title_sc * 3.0
            if is_inspect and re.search(r"检查|检测|维护|调试", sec["title"]):
                sc += 0.5
            if sc > best_sec_score:
                best_sec_score = sc
                best_sec = sec
        q["lectureRef"] = {
            "kpId": primary_kp_id,
            "page": best_sec["pageStart"],
            "sectionId": best_sec["id"],
            "sectionTitle": best_sec["title"],
            "matchType": "topic",
        }

    # Pass 2: 随堂例题 <-> 真题 verbatim 精准双向关联（保留实质理论考点为 kpIds[0]）
    def norm_stem_for_match(s: str) -> str:
        s = re.sub(r"^\d+[.．、\s]+", "", s.strip())
        s = re.sub(r"[（(]20\d{2}年?[)）]", "", s)
        s = re.sub(r"[\s，。；：、（）()【】\[\]“”\"'‘’,.!?！？·\-—/]+", "", s)
        return s

    q_by_id = {q["id"]: q for q in case_pack["questions"]}
    q_norms = {q["id"]: (q["year"], norm_stem_for_match(q["stem"])) for q in case_pack["questions"]}

    verbatim_candidates: list[tuple[float, dict[str, Any], dict[str, Any], dict[str, Any], int]] = []
    for lec in lectures:
        for sec in lec["sections"]:
            for blk in sec["blocks"]:
                if blk.get("kind") != "example":
                    continue
                first_line = blk["text"].split("\n", 1)[0]
                ex_norm = norm_stem_for_match(first_line)
                if len(ex_norm) < 10:
                    continue
                ym = re.search(r"(202[1-6])", blk["text"] + " " + sec["title"])
                ex_year = ym.group(1) if ym else None
                for qid, (qy, qn) in q_norms.items():
                    if ex_year and qy != ex_year:
                        continue
                    if abs(len(ex_norm) - len(qn)) > max(18, int(max(len(ex_norm), len(qn)) * 0.45)):
                        continue
                    ratio = SequenceMatcher(None, ex_norm[:120], qn[:120]).ratio()
                    if ratio >= 0.84:
                        verbatim_candidates.append((ratio, lec, sec, blk, qid))

    verbatim_candidates.sort(key=lambda item: -item[0])
    used_qids: set[int] = set()
    used_blocks: set[int] = set()
    verbatim_count = 0

    for ratio, lec, sec, blk, qid in verbatim_candidates:
        if qid in used_qids or id(blk) in used_blocks:
            continue
        used_qids.add(qid)
        used_blocks.add(id(blk))
        blk["linkedQuestionId"] = qid
        q = q_by_id[qid]
        if lec["kpId"] not in q["kpIds"]:
            q["kpIds"] = [*q["kpIds"], lec["kpId"]]
        q["lectureRef"] = {
            "kpId": lec["kpId"],
            "page": blk["page"],
            "sectionId": sec["id"],
            "sectionTitle": sec["title"],
            "matchType": "verbatim",
        }
        verbatim_count += 1

    # 替换 fire_case.json 的 knowledgePoints 为 62 讲义考点
    case_pack["knowledgePoints"] = [
        {
            "id": lec["kpId"],
            "code": lec["code"],
            "title": lec["title"],
            "kind": "section",
            "group": LECTURE_GROUP,
            "sourceTitle": SOURCE_TITLE,
            "pageStart": lec["pageStart"],
            "pageEnd": lec["pageEnd"],
            "chapter": lec["chapter"],
            "outline": lec["outline"],
        }
        for lec in lectures
    ]

    used_kps = {kp_id for q in case_pack["questions"] if not q.get("isolated") for kp_id in q["kpIds"]}
    orphan_kps = [lec["kpId"] for lec in lectures if lec["kpId"] not in used_kps]

    return case_pack, {
        "lectures": len(lectures),
        "verbatim_links": verbatim_count,
        "topic_links": len(case_pack["questions"]) - verbatim_count,
        "orphan_kps": len(orphan_kps),
    }


def write_text_atomic_lf(target: Path, content: str) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp_dir = Path(tempfile.mkdtemp(prefix=".learnloop-", dir=target.parent))
    try:
        tmp_file = tmp_dir / target.name
        tmp_file.write_text(content, encoding="utf-8", newline="\n")
        os.replace(tmp_file, target)
    finally:
        if tmp_dir.exists():
            shutil.rmtree(tmp_dir, ignore_errors=True)


def build_clean_kp917_table_251() -> dict[str, Any]:
    """重建表 2-5-1（厂房层数与每个防火分区最大允许建筑面积，15×7 标准矩形网格）。"""
    rows = [
        {
            "isHeader": True,
            "cells": [
                {"text": "火灾危险性类别", "rowSpan": 2, "isHeader": True},
                {"text": "厂房的耐火等级", "rowSpan": 2, "isHeader": True},
                {"text": "最多允许层数", "rowSpan": 2, "isHeader": True},
                {"text": "每个防火分区的最大允许建筑面积/m²", "colSpan": 4, "isHeader": True},
            ],
        },
        {
            "isHeader": True,
            "cells": [
                {"text": "单层", "isHeader": True},
                {"text": "多层", "isHeader": True},
                {"text": "高层", "isHeader": True},
                {"text": "地下或半地下", "isHeader": True},
            ],
        },
        {
            "cells": [
                {"text": "甲", "rowSpan": 2},
                {"text": "一级"},
                {"text": "宜采用单层", "rowSpan": 2},
                {"text": "4000"},
                {"text": "3000"},
                {"text": "--"},
                {"text": "--"},
            ]
        },
        {"cells": [{"text": "二级"}, {"text": "3000"}, {"text": "2000"}, {"text": "--"}, {"text": "--"}]},
        {
            "cells": [
                {"text": "乙", "rowSpan": 2},
                {"text": "一级"},
                {"text": "不限"},
                {"text": "5000"},
                {"text": "4000"},
                {"text": "2000"},
                {"text": "--"},
            ]
        },
        {"cells": [{"text": "二级"}, {"text": "6"}, {"text": "4000"}, {"text": "3000"}, {"text": "1500"}, {"text": "--"}]},
        {
            "cells": [
                {"text": "丙", "rowSpan": 3},
                {"text": "一级"},
                {"text": "不限"},
                {"text": "不限"},
                {"text": "6000"},
                {"text": "3000"},
                {"text": "500"},
            ]
        },
        {"cells": [{"text": "二级"}, {"text": "不限"}, {"text": "8000"}, {"text": "4000"}, {"text": "2000"}, {"text": "--"}]},
        {"cells": [{"text": "三级"}, {"text": "2"}, {"text": "3000"}, {"text": "2000"}, {"text": "--"}, {"text": "--"}]},
        {
            "cells": [
                {"text": "丁", "rowSpan": 3},
                {"text": "一、二级"},
                {"text": "不限"},
                {"text": "不限"},
                {"text": "不限"},
                {"text": "4000"},
                {"text": "1000"},
            ]
        },
        {"cells": [{"text": "三级"}, {"text": "3"}, {"text": "4000"}, {"text": "2000"}, {"text": "--"}, {"text": "--"}]},
        {"cells": [{"text": "四级"}, {"text": "1"}, {"text": "1000"}, {"text": "--"}, {"text": "--"}, {"text": "--"}]},
        {
            "cells": [
                {"text": "戊", "rowSpan": 3},
                {"text": "一、二级"},
                {"text": "不限"},
                {"text": "不限"},
                {"text": "不限"},
                {"text": "6000"},
                {"text": "1000"},
            ]
        },
        {"cells": [{"text": "三级"}, {"text": "3"}, {"text": "5000"}, {"text": "3000"}, {"text": "--"}, {"text": "--"}]},
        {"cells": [{"text": "四级"}, {"text": "1"}, {"text": "1500"}, {"text": "--"}, {"text": "--"}, {"text": "--"}]},
    ]
    return {
        "rows": rows,
        "caption": "表2-5-1 厂房的层数和每个防火分区的最大允许建筑面积",
    }


def polish_lecture_and_case(
    lecture_pack: dict[str, Any],
    case_pack: dict[str, Any],
) -> tuple[dict[str, Any], dict[str, Any]]:
    """对讲义包与重映射后的案例题库执行全量结构、表格、公式、标题与主考点精修（幂等）。"""
    lectures = lecture_pack["lectures"]
    lec_by_kp = {lec["kpId"]: lec for lec in lectures}

    # 1. 讲义标题规范化 + 块级精修
    for lec in lectures:
        lec["title"] = normalize_lecture_title(lec["title"])
        kp_id = lec["kpId"]
        for sec in lec["sections"]:
            for blk in sec["blocks"]:
                kind = blk.get("kind")
                txt = blk.get("text", "")

                # KP917 表2-5-1 彻底重构
                if (
                    kp_id == 917
                    and kind == "table"
                    and blk.get("table")
                    and (blk["table"].get("caption") or "").startswith("表2-5-1")
                ):
                    rebuilt = build_clean_kp917_table_251()
                    blk["table"] = rebuilt
                    blk["text"] = TBL.build_markdown_fallback(rebuilt)
                    continue

                # KP929 消防给水管道选材表清洗
                if (
                    kp_id == 929
                    and kind == "table"
                    and blk.get("table")
                    and "球墨铸铁管" in txt
                    and "系统工作压力" in txt
                ):
                    for row in blk["table"]["rows"]:
                        for cell in row["cells"]:
                            ct = normalize_prose_text(cell["text"])
                            ct = ct.replace("球墨铸铁管钢丝网骨架塑料复合管", "球墨铸铁管、钢丝网骨架塑料复合管")
                            ct = ct.replace(
                                "钢丝网骨架塑料复合管加厚钢管无缝钢管",
                                "钢丝网骨架塑料复合管、加厚钢管、无缝钢管",
                            )
                            ct = ct.replace("热浸锌加厚钢管热浸锌无缝钢管", "热浸锌加厚钢管、热浸锌无缝钢管")
                            cell["text"] = ct
                    blk["text"] = TBL.build_markdown_fallback(blk["table"])
                    continue

                # KP946 机械加压送风量公式与系数表修复
                if kp_id == 946 and sec["id"] == "s2":
                    if "门开启时，达到规定风速值所需的送风量" in txt:
                        blk["text"] = (
                            "（2）门开启时，达到规定风速值所需的送风量应按下式计算："
                            "L1=Ak·v·N1。式中：Ak—一层内开启门的截面面积（m²）；"
                            "v—门洞断面风速（m/s）；Al—楼梯间疏散门的总面积（m²）；Ag—前室疏散门的总面积（m²）。"
                        )
                        continue
                    if "设计疏散门开启的楼层数量" in txt:
                        blk["text"] = (
                            "N1—设计疏散门开启的楼层数量；楼梯间：采用常开风口，"
                            "当地上楼梯间为24m以下时，设计2层内的疏散门开启，取N1=2；"
                            "当地上楼梯间为24m及以上时，设计3层内的疏散门开启，取N1=3；"
                            "当为地下楼梯间时，设计1层内的疏散门开启，取N1=1。"
                        )
                        continue
                    if kind == "table" and blk.get("table") and "自然通风" in txt:
                        for row in blk["table"]["rows"]:
                            for cell in row["cells"]:
                                if "0.6" in cell["text"] and "A" in cell["text"]:
                                    cell["text"] = "0.6(Al/Ag+1)"
                        blk["text"] = TBL.build_markdown_fallback(blk["table"])
                        continue

                # KP947 最小清晰高度公式修复
                if kp_id == 947 and "最小清晰高度应按下式计算" in txt:
                    blk["text"] = (
                        "（1）走道、室内空间净高不大于3m的区域，其最小清晰高度不宜小于其净高的1/2，"
                        "其他区域的最小清晰高度应按下式计算：Hq=1.6+0.1H'；"
                        "式中：Hq—最小清晰高度（m）；H'—对于单层空间，取排烟空间的建筑净高度（m）；"
                        "对于多层空间，取最高疏散楼层的层高（m）。"
                    )
                    continue

                # KP929 / KP944 叠词修复
                if kp_id == 929 and "井水井水" in txt:
                    txt = txt.replace("井水井水作为消防水源", "井水作为消防水源")
                if kp_id == 944 and "设置设置" in txt:
                    txt = txt.replace("1.出口标志灯的设置设置在出入口", "1.出口标志灯的设置：设置在出入口")

                # KP956 Q910102 例题答案与题库一致
                if kp_id == 956 and kind == "example" and blk.get("linkedQuestionId") == 910102:
                    txt = re.sub(r"【答案】\s*CD\b", "【答案】BCD", txt)

                blk["text"] = normalize_prose_text(txt)

                # 结构化表格统一清洗（含单列清单表去除假表头、KP930 keyValue、单元格单位归一）
                if kind == "table" and blk.get("table"):
                    tbl = blk["table"]
                    if tbl.get("caption"):
                        tbl["caption"] = normalize_prose_text(tbl["caption"])
                    rows = tbl.get("rows", [])
                    for row in rows:
                        for cell in row["cells"]:
                            cell["text"] = normalize_prose_text(cell["text"])
                    is_single_col = all(
                        len(r["cells"]) == 1 and int(r["cells"][0].get("colSpan", 1)) == 1 for r in rows
                    )
                    if is_single_col and not tbl.get("keyValue") and rows:
                        rows[0].pop("isHeader", None)
                        rows[0]["cells"][0].pop("isHeader", None)
                    if kp_id == 930 and len(rows) == 1 and len(rows[0]["cells"]) == 2:
                        tbl["keyValue"] = True
                        rows[0].pop("isHeader", None)
                        rows[0]["cells"][0]["isHeader"] = True
                    assert verify_structured_table_invariants(tbl), f"表格不变量校验失败: KP{kp_id} {sec['id']}"

    # 2. 同步 case_pack.knowledgePoints 标题与讲义一致
    for kp in case_pack.get("knowledgePoints", []):
        lec = lec_by_kp.get(kp["id"])
        if lec:
            kp["title"] = lec["title"]

    # 3. 修正主考点（kpIds[0]）与 topic lectureRef，同时保证全部 verbatim 双向关联合法
    kp_overrides: dict[int, tuple[list[int], dict[str, Any] | None]] = {
        910109: ([902, 901], None),
        910156: ([901, 902, 923], None),
        910112: ([912, 911], None),
        910145: ([954, 955], None),
        910242: ([914, 917, 901], None),
        910050: (
            [961, 962],
            {
                "kpId": 961,
                "page": 288,
                "sectionId": "s1",
                "sectionTitle": "一、大型商业综合体防火安全管理",
                "matchType": "topic",
            },
        ),
        910002: (
            [905, 911],
            {
                "kpId": 911,
                "page": 64,
                "sectionId": "s5",
                "sectionTitle": "二、医疗建筑的避难间",
                "matchType": "topic",
            },
        ),
    }

    q_by_id = {q["id"]: q for q in case_pack["questions"]}
    for qid, (new_kps, new_ref) in kp_overrides.items():
        q = q_by_id.get(qid)
        if not q:
            continue
        q["kpIds"] = list(new_kps)
        if new_ref is not None:
            q["lectureRef"] = dict(new_ref)
        elif q.get("lectureRef") and q["lectureRef"]["kpId"] not in q["kpIds"]:
            q["kpIds"].append(q["lectureRef"]["kpId"])

    # 4. 校验全部 63 条 verbatim 例题在客观题上答案 100% 一致
    for lec in lectures:
        for sec in lec["sections"]:
            for blk in sec["blocks"]:
                qid = blk.get("linkedQuestionId")
                if qid is None:
                    continue
                q = q_by_id[qid]
                if q["type"] == "indefinite_choice":
                    m = re.search(r"(?:【(?:参考)?答案】|答案[：:])\s*([A-E]{1,5})", blk["text"])
                    assert m, f"讲义例题缺少答案标记: KP{lec['kpId']} Q{qid}"
                    lec_ans = "".join(sorted(set(m.group(1))))
                    pack_ans = "".join(sorted(q["correctOptionIds"]))
                    assert lec_ans == pack_ans, (
                        f"verbatim 答案不一致 Q{qid} (KP{lec['kpId']}): pack={pack_ans} vs lec={lec_ans}"
                    )

    return lecture_pack, case_pack


def main() -> int:
    parser = argparse.ArgumentParser(description="抽取或精修 2026 《消防安全案例分析》离线讲义并重映射题库考点")
    parser.add_argument(
        "--polish-existing",
        action="store_true",
        help="原地精修已有讲义包与案例题库（无需原始 PDF；仍需 --force 确认覆写）",
    )
    parser.add_argument("--pdf", type=Path, default=None, help="2026 案例分析教材精讲班 PDF 路径")
    parser.add_argument("--case-json", type=Path, default=Path("public/data/fire_case.json"))
    parser.add_argument("--output-lectures", type=Path, default=Path("public/data/fire_case_lectures.json"))
    parser.add_argument("--cache", type=Path, default=None, help="可选页级抽取缓存 JSON 路径")
    parser.add_argument("--dry-run", action="store_true", help="仅统计与校验，不回写文件")
    parser.add_argument(
        "--force",
        action="store_true",
        help="显式确认覆盖已存在的讲义包与案例题库 JSON（未传入时拒绝回写）",
    )
    args = parser.parse_args()

    if not args.case_json.is_file():
        print(f"[ERROR] 未找到案例题库文件: {args.case_json}", file=sys.stderr)
        return 1

    if not args.dry_run and not args.force:
        existing_targets = [
            str(path) for path in (args.output_lectures, args.case_json) if path.exists()
        ]
        if existing_targets:
            print(
                "[ERROR] 目标文件已存在，拒绝直接覆写: "
                + ", ".join(existing_targets)
                + "\n        请先备份文件并显式传入 --force 确认覆盖，或使用 --dry-run 仅做校验。",
                file=sys.stderr,
            )
            return 1

    if args.polish_existing:
        if not args.output_lectures.is_file():
            print(f"[ERROR] 未找到讲义包文件: {args.output_lectures}", file=sys.stderr)
            return 1
        lecture_pack = json.loads(args.output_lectures.read_text(encoding="utf-8"))
        case_pack = json.loads(args.case_json.read_text(encoding="utf-8"))
        polish_lecture_and_case(lecture_pack, case_pack)
        lectures = lecture_pack["lectures"]
        table_count = sum(1 for l in lectures for s in l["sections"] for b in s["blocks"] if b["kind"] == "table")
        example_count = sum(1 for l in lectures for s in l["sections"] for b in s["blocks"] if b["kind"] == "example")
        used_kp_ids = {kp_id for q in case_pack["questions"] if not q.get("isolated") for kp_id in q["kpIds"]}
        zero_kps = [l["title"] for l in lectures if l["kpId"] not in used_kp_ids]
        print(
            f"polish: lectures={len(lectures)} tables={table_count} examples={example_count} "
            f"zero_kps={len(zero_kps)}"
        )
        if not args.dry_run:
            write_text_atomic_lf(args.output_lectures, json.dumps(lecture_pack, ensure_ascii=False, indent=2) + "\n")
            write_text_atomic_lf(args.case_json, json.dumps(case_pack, ensure_ascii=False, indent=2) + "\n")
        return 0

    if not args.pdf or (not args.pdf.is_file() and not (args.cache and args.cache.is_file())):
        print(f"[ERROR] 未找到 PDF 文件: {args.pdf}", file=sys.stderr)
        return 1

    pages_data = extract_pdf_pages_cached(args.pdf, args.cache)
    pages_data = merge_cross_page_tables(pages_data)
    lectures = extract_lectures_structure(pages_data)

    if len(lectures) != 62:
        print(f"[ERROR] 期望 62 讲，实际抽取到 {len(lectures)} 讲", file=sys.stderr)
        return 1

    case_pack = json.loads(args.case_json.read_text(encoding="utf-8"))
    remapped_case, summary = remap_questions_and_link_examples(case_pack, lectures)

    lecture_pack = {
        "schemaVersion": 1,
        "subjectCode": "fire_case",
        "sourceTitle": SOURCE_TITLE,
        "lectures": lectures,
    }
    polish_lecture_and_case(lecture_pack, remapped_case)

    table_count = sum(1 for l in lectures for s in l["sections"] for b in s["blocks"] if b["kind"] == "table")
    example_count = sum(1 for l in lectures for s in l["sections"] for b in s["blocks"] if b["kind"] == "example")

    used_kp_ids = {kp_id for q in remapped_case["questions"] if not q.get("isolated") for kp_id in q["kpIds"]}
    zero_kps = [l["title"] for l in lectures if l["kpId"] not in used_kp_ids]

    print(f"lectures={summary['lectures']} tables={table_count} examples={example_count}")
    print(f"verbatim={summary['verbatim_links']} topic={summary['topic_links']} orphan_kps={len(zero_kps)}")
    print("zero_question_kps:", zero_kps)

    if not args.dry_run:
        write_text_atomic_lf(args.output_lectures, json.dumps(lecture_pack, ensure_ascii=False, indent=2) + "\n")
        write_text_atomic_lf(args.case_json, json.dumps(remapped_case, ensure_ascii=False, indent=2) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
