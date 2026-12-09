# -*- coding: utf-8 -*-
"""运维记录导出 Excel（2026-12-08）：文字 + 富文本里的截图一起带走。

设计要点
--------
1. **图片必须真嵌进单元格**，不能只写文件名或 URL —— 拿到文件的人往往不在本机，
   链接指向 ``127.0.0.1`` 的随机端口，出了这台机器就是死链。
2. **图片单独占列**（``现象图`` / ``根因图`` / ``处置图`` / ``备注图``）。图片与文字
   落在同一格会互相覆盖，且行高要同时满足两段内容；分列后行高只由图片算。
3. **先重采样再嵌入**。原图上限 10 MB/张（``attachments.MAX_IMAGE_BYTES``），
   直接 embed 会让 20 条记录的导出变成几百 MB；统一缩到宽 ≤ ``IMG_MAX_W``，
   JPEG 保 JPEG、其余转 PNG，Pillow 已是后端依赖。
4. **Excel 行高上限 409 pt（≈546 px）**。单元格里堆多张图会超出，超出时按比例
   整体压一档，保证不出现"图片被裁掉一半"的观感。
5. 行集合由前端传来（筛选在前端做，后端不重算条件），只接受 id 列表 + project_id。

路由挂在 ``/api/export/..`` 而不是 ``/api/biz/..``：后者的 ``/{kind}/{rid}`` 会把
``export.xlsx`` 当成 rid 去转 int，直接 422，路由不会继续往下匹配。
"""
from __future__ import annotations

import io
import json
import logging
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Response
from openpyxl import Workbook
from openpyxl.drawing.image import Image as XLImage
from openpyxl.drawing.spreadsheet_drawing import AnchorMarker, OneCellAnchor
from openpyxl.drawing.xdr import XDRPositiveSize2D
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from PIL import Image as PILImage
from pydantic import BaseModel

from . import desktop, rich
from .attachments import BLOB_DIR, SAFE_BLOB
from .db import connect

log = logging.getLogger("onlyone")
router = APIRouter()

MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
# EMU/px：Excel 内部长度单位，9525 EMU = 1 px（96 dpi）
EMU_PER_PX = 9525
# 图片在表里的最大像素尺寸与列宽（列宽单位是"字符"，1 字符 ≈ 7 px + 5 px 内边距）
IMG_MAX_W = 250
IMG_MAX_H = 340
IMG_COL_CHARS = 40
IMG_COL_PX = IMG_COL_CHARS * 7 + 5
# 单行图片总高上限：留 40 px 余量给 409 pt 硬上限
IMG_STACK_MAX_H = 500
GAP_PX = 4
# 文本估算：每行字数按列宽字符数打折，避免中文宽度被低估
CHARS_PER_LINE_RATIO = 0.62
LINE_PX = 18

# 纯字段（顺序即表格顺序）；project_name / tags 由 JOIN 得到
PLAIN_FIELDS = (
    ("occurred_at", "发生时间", 18, "text"),
    ("category", "类型", 9, "text"),
    ("system", "系统", 16, "text"),
    ("proposer", "提出人", 10, "text"),
    ("company", "公司", 12, "text"),
    ("status", "状态", 8, "status"),
    ("duration_min", "耗时(分)", 9, "number"),
    ("project_name", "归属项目", 14, "text"),
    ("tags", "标签", 14, "tags"),
)
# 富文本字段（自带一列图）
RICH_FIELDS = (
    ("symptom", "现象"),
    ("root_cause", "根因"),
    ("action", "处置"),
    ("note", "备注"),
)

STATUS_LABELS = {"open": "未关闭", "closed": "已关闭"}

HEAD_FILL = PatternFill("solid", fgColor="173A63")
HEAD_FONT = Font(color="FFFFFF", bold=True, size=11)
BORDER = Border(left=Side(style="thin", color="D8DEE6"), right=Side(style="thin", color="D8DEE6"),
                top=Side(style="thin", color="D8DEE6"), bottom=Side(style="thin", color="D8DEE6"))
BODY_ALIGN = Alignment(vertical="top", wrap_text=True)
CENTER_ALIGN = Alignment(vertical="center", horizontal="center", wrap_text=True)


# ---------------------------------------------------------------- 取值辅助
def _tags_text(raw: Any) -> str:
    """user_tags 是 JSON 数组文本；解析失败就按原样给，不丢信息。"""
    if not raw:
        return ""
    try:
        value = json.loads(raw)
    except (ValueError, TypeError):
        return str(raw)
    if isinstance(value, list):
        return "、".join(str(x) for x in value if str(x).strip())
    return str(raw)


def _image_srcs(value: Any) -> list[str]:
    """从 ProseMirror doc 里按顺序取图片的 blob 文件名（只认附件池里的）。"""
    doc = rich.parse_doc(value)
    if doc is None:
        return []
    names: list[str] = []

    def walk(node: Any) -> None:
        if isinstance(node, list):
            for child in node:
                walk(child)
            return
        if not isinstance(node, dict):
            return
        if node.get("type") == "image":
            src = str((node.get("attrs") or {}).get("src") or "")
            # 只认本地附件池：外链图片可能失效，data: 会撑爆文件且跨进程读取无意义
            name = src.rsplit("/", 1)[-1]
            if "/api/attachments/blob/" in src and SAFE_BLOB.fullmatch(name):
                names.append(name)
            elif src:
                log.info("导出跳过非附件池图片：%s", src[:80])
        for child in node.get("content") or []:
            walk(child)

    walk(doc.get("content") or [])
    return names


def _prepare_image(name: str) -> tuple[io.BytesIO, int, int, str] | None:
    """读 blob → 缩放 → 返回 (字节流, 宽 px, 高 px, 扩展名)；读不到就跳过该图。"""
    path = BLOB_DIR / name
    if not path.is_file():
        log.warning("导出跳过缺失图片：%s", path)
        return None
    try:
        with PILImage.open(path) as im:
            im.load()
            width, height = im.size
            scale = min(1.0, IMG_MAX_W / width, IMG_MAX_H / height)
            new_w = max(1, int(width * scale))
            new_h = max(1, int(height * scale))
            if im.mode not in ("RGB", "RGBA"):
                im = im.convert("RGBA" if "A" in im.getbands() else "RGB")
            if scale < 1.0:
                im = im.resize((new_w, new_h), PILImage.LANCZOS)
            buf = io.BytesIO()
            ext = path.suffix.lstrip(".").lower()
            if ext in ("jpg", "jpeg"):
                im.convert("RGB").save(buf, format="JPEG", quality=85, optimize=True)
                out_ext = "jpg"
            else:
                im.save(buf, format="PNG", optimize=True)
                out_ext = "png"
            buf.seek(0)
            return buf, new_w, new_h, out_ext
    except Exception as exc:  # noqa: BLE001 - 单张图坏了不该让整次导出失败
        log.warning("导出跳过无法解码的图片 %s：%s", name, exc)
        return None


def _text_height(text: str, col_chars: int) -> int:
    """粗略估算换行后需要的高度（中文按 2 字符宽算），只用来定行高。"""
    if not text:
        return 0
    per_line = max(8, int(col_chars * CHARS_PER_LINE_RATIO))
    lines = 0
    for seg in text.split("\n"):
        width = sum(2 if ord(ch) > 127 else 1 for ch in seg)
        lines += max(1, -(-width // per_line))
    return lines * LINE_PX


# ---------------------------------------------------------------- 组装工作簿
def _load_rows(ids: list[int], project_id: int | None) -> list[dict[str, Any]]:
    conn = connect()
    try:
        sql = ("SELECT b.*, e.user_tags AS user_tags, p.name AS project_name "
               "FROM incidents b "
               "LEFT JOIN entries e ON e.type='incident' AND e.ref_id=b.id "
               "LEFT JOIN projects p ON p.id=b.project_id")
        where: list[str] = []
        params: list[Any] = []
        if ids:
            where.append("b.id IN (%s)" % ",".join("?" * len(ids)))
            params.extend(ids)
        if project_id is not None:
            where.append("b.project_id=?")
            params.append(project_id)
        if where:
            sql += " WHERE " + " AND ".join(where)
        rows = [dict(r) for r in conn.execute(sql, params)]
    finally:
        conn.close()
    # 保持前端传来的顺序（= 用户当前看到的顺序）；没给 ids 时按发生时间倒序
    if ids:
        order = {rid: i for i, rid in enumerate(ids)}
        rows.sort(key=lambda r: order.get(int(r["id"]), 1 << 30))
    else:
        rows.sort(key=lambda r: (str(r.get("occurred_at") or ""), int(r["id"])), reverse=True)
    return rows


def build_incidents_xlsx(ids: list[int], project_id: int | None = None) -> tuple[bytes, dict[str, int]]:
    """返回 (xlsx 字节, 统计)。统计里的 skipped > 0 表示有图片读不到/解不开，
    调用方要把它告诉用户 —— 静默丢图比导出失败更糟。"""
    rows = _load_rows(ids, project_id)
    wb = Workbook()
    ws = wb.active
    ws.title = "运维记录"

    # ---- 表头
    headers: list[tuple[str, int, str]] = [("序号", 6, "no")]
    for key, label, chars, _kind in PLAIN_FIELDS:
        headers.append((label, chars, key))
    for key, label in RICH_FIELDS:
        headers.append((label, 40, key))
        headers.append((label + "图", IMG_COL_CHARS, key + "_img"))
    for idx, (label, chars, _key) in enumerate(headers, start=1):
        cell = ws.cell(row=1, column=idx, value=label)
        cell.fill = HEAD_FILL
        cell.font = HEAD_FONT
        cell.alignment = CENTER_ALIGN
        cell.border = BORDER
        ws.column_dimensions[get_column_letter(idx)].width = chars
    ws.freeze_panes = "A2"

    img_stats = {"placed": 0, "missing": 0}

    for r, row in enumerate(rows, start=2):
        col = 1
        no_cell = ws.cell(row=r, column=col, value=r - 1)
        no_cell.alignment = CENTER_ALIGN
        no_cell.border = BORDER
        col += 1

        max_text_px = 0
        for key, _label, chars, kind in PLAIN_FIELDS:
            if kind == "status":
                value = STATUS_LABELS.get(str(row.get(key) or ""), str(row.get(key) or ""))
            elif kind == "tags":
                value = _tags_text(row.get("user_tags"))
            elif kind == "number":
                raw = row.get(key)
                value = raw if isinstance(raw, (int, float)) else None
            else:
                value = row.get(key)
            cell = ws.cell(row=r, column=col, value=value)
            cell.border = BORDER
            cell.alignment = CENTER_ALIGN if kind in ("status", "number") else BODY_ALIGN
            if kind != "number":
                max_text_px = max(max_text_px, _text_height(str(value or ""), chars))
            col += 1

        # 行高要同时容下文字与最高的图片堆叠，所以取各列的下沿最大值
        max_img_px = 0
        for key, _label in RICH_FIELDS:
            text = rich.extract_text(row.get(key))
            cell = ws.cell(row=r, column=col, value=text)
            cell.border = BORDER
            cell.alignment = BODY_ALIGN
            max_text_px = max(max_text_px, _text_height(text, 40))
            img_col = col + 1
            ws.cell(row=r, column=img_col).border = BORDER
            col += 2

            names = _image_srcs(row.get(key))
            prepared = [p for p in (_prepare_image(n) for n in names) if p]
            img_stats["placed"] += len(prepared)
            img_stats["missing"] += len(names) - len(prepared)
            if not prepared:
                continue
            # 总高超上限时统一压一档，避免第 4 张起被行高裁掉
            total = sum(h for _, _, h, _ in prepared) + GAP_PX * (len(prepared) - 1)
            shrink = min(1.0, IMG_STACK_MAX_H / total) if total > IMG_STACK_MAX_H else 1.0
            offset = 2
            for buf, w, h, ext in prepared:
                draw_w = max(1, int(w * shrink))
                draw_h = max(1, int(h * shrink))
                img = XLImage(buf)
                img.width, img.height = draw_w, draw_h
                # openpyxl 的 OneCellAnchor 不会自己带 ext，必须显式给尺寸
                img.anchor = OneCellAnchor(
                    _from=AnchorMarker(col=img_col - 1, row=r - 1, colOff=EMU_PER_PX * 4,
                                       rowOff=EMU_PER_PX * offset),
                    ext=XDRPositiveSize2D(cx=draw_w * EMU_PER_PX, cy=draw_h * EMU_PER_PX),
                )
                ws.add_image(img)
                offset += draw_h + GAP_PX
            max_img_px = max(max_img_px, offset)

        need_px = max(max_text_px + 8, max_img_px + 8 if max_img_px else 0, 20)
        # Excel 行高上限 409.5 pt；1 px = 0.75 pt
        ws.row_dimensions[r].height = min(409, round(need_px * 0.75, 1))

    if rows:
        ws.auto_filter.ref = "A1:%s%d" % (get_column_letter(len(headers)), len(rows) + 1)

    buf = io.BytesIO()
    wb.save(buf)
    data = buf.getvalue()
    log.info("运维记录导出：%d 行，%d 张图（%d 张跳过），%d 字节",
             len(rows), img_stats["placed"], img_stats["missing"], len(data))
    return data, img_stats


# ---------------------------------------------------------------- 路由
def _parse_ids(raw: str | None) -> list[int]:
    out: list[int] = []
    for chunk in (raw or "").split(","):
        chunk = chunk.strip()
        if chunk.isdigit():
            out.append(int(chunk))
    return out


def _suggest_name() -> str:
    return "运维记录-%s.xlsx" % datetime.now().strftime("%Y%m%d-%H%M")


@router.get("/api/export/incidents.xlsx")
def export_incidents(ids: str | None = None, project_id: int | None = None):
    """浏览器模式导出：HTTP 直接回字节。桌面端用 /api/export/incidents/save。"""
    data, stats = build_incidents_xlsx(_parse_ids(ids), project_id)
    name = _suggest_name()
    return Response(data, media_type=MEDIA_TYPE, headers={
        "Content-Disposition": "attachment; filename=\"incidents.xlsx\"; filename*=UTF-8''%s"
                               % quote(name),
        # 浏览器模式读不到响应体之外的信息，跳过的图片数只能走头
        "X-OnlyOne-Skipped-Images": str(stats["missing"]),
        "X-OnlyOne-Placed-Images": str(stats["placed"]),
    })


class ExportIn(BaseModel):
    ids: list[int] = []
    project_id: int | None = None


@router.post("/api/export/incidents/save")
def export_incidents_save(body: ExportIn | None = None):
    """桌面端导出：弹系统「另存为」→ 后端写盘 → 返回真实路径。

    与 /api/notes/export/save 同一套约定：没有桌面壳（浏览器模式 / --no-window）
    返回 409，前端回退到 HTTP 下载。
    """
    if not desktop.has_save_dialog():
        raise HTTPException(409, "当前运行模式不支持另存为对话框，请改用下载接口")
    body = body or ExportIn()
    data, stats = build_incidents_xlsx(list(body.ids), body.project_id)
    target = desktop.ask_save_path(_suggest_name())
    if not target:
        return {"saved": None, "canceled": True}
    path = Path(target)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    except OSError as exc:
        raise HTTPException(500, "写入失败：%s" % exc) from exc
    log.info("运维记录导出完成 %s（%d 字节）", path, len(data))
    return {"saved": str(path), "size": len(data), "canceled": False, **stats}
