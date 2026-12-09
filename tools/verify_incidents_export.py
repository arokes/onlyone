# -*- coding: utf-8 -*-
"""运维记录导出 Excel 的回归（2026-12-08）：文字 + 富文本图片。

用法：py -3 tools\\verify_incidents_export.py

覆盖点
------
1. 富文本里的图片（``/api/attachments/blob/<sha>.png``）被真实嵌入 xlsx：
   媒体文件数 = 记录里的图片数，且已按 ``IMG_MAX_W/H`` 重采样。
2. 表头、行顺序（= 前端传来的 id 顺序）、状态中文、耗时数值、项目名、标签。
3. 富文本列出的是纯文本，不带 ProseMirror JSON 结构。
4. 行高不超过 Excel 上限 409 pt。
5. ``ids`` 子集只导对应行；引用不存在的图片时跳过该图但不让导出失败。
6. ``--no-window`` 模式下 /api/export/incidents/save 返回 409（前端据此回退下载）。
"""
from __future__ import annotations

import io
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
DATA_DIR = Path(tempfile.mkdtemp(prefix="onlyone_export_"))
os.environ["ONLYONE_DATA_DIR"] = str(DATA_DIR)

TOKEN = "incident-export-token-20261208"
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

sys.path.insert(0, str(ROOT))
from openpyxl import load_workbook  # noqa: E402
from PIL import Image as PILImage  # noqa: E402


def png_bytes(width: int, height: int, color: tuple[int, int, int]) -> bytes:
    buf = io.BytesIO()
    PILImage.new("RGB", (width, height), color).save(buf, format="PNG")
    return buf.getvalue()


def data_url(raw: bytes, name: str = "shot.png") -> dict:
    import base64
    return {"data": "data:image/png;base64," + base64.b64encode(raw).decode(), "name": name}


def http(base: str, path: str, method: str = "GET", body=None):
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        base + path, data=data, method=method,
        headers={"X-OnlyOne-Token": TOKEN, "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=120) as resp:
        return json.loads(resp.read().decode("utf-8"))


def raw_get(base: str, path: str):
    req = urllib.request.Request(base + path, headers={"X-OnlyOne-Token": TOKEN})
    with urllib.request.urlopen(req, timeout=120) as resp:
        return (resp.status, resp.read(), resp.headers.get("content-type", ""),
                {k.lower(): v for k, v in resp.headers.items()})


def expect_status(base: str, path: str, method: str, body, expected: int) -> bool:
    try:
        http(base, path, method, body)
        return False
    except urllib.error.HTTPError as exc:
        return exc.code == expected


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def check(label: str, ok: bool, detail: str = "") -> bool:
    print(("PASS " if ok else "FAIL ") + label + ("  " + detail if detail else ""), flush=True)
    return ok


def doc(*paragraphs: str, images: list[str] | None = None) -> str:
    content: list[dict] = []
    for text in paragraphs:
        content.append({"type": "paragraph",
                        "content": [{"type": "text", "text": text}] if text else []})
    for url in images or []:
        content.append({"type": "image", "attrs": {"src": url}})
    return json.dumps({"type": "doc", "content": content}, ensure_ascii=False)


def main() -> int:
    port = free_port()
    env = dict(os.environ)
    env["ONLYONE_TOKEN"] = TOKEN
    proc = subprocess.Popen(
        [sys.executable, str(BACKEND / "run.py"), "--no-window", "--port", str(port)],
        cwd=str(BACKEND), env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    base = "http://127.0.0.1:%d" % port
    results: list[bool] = []
    try:
        for _ in range(160):
            try:
                with urllib.request.urlopen(base + "/api/meta/status", timeout=1):
                    break
            except Exception:  # noqa: BLE001
                time.sleep(0.2)
        else:
            raise RuntimeError("后端未就绪")

        # ---------------- 造数据：一张宽图 + 一张高图，验证按两边缩放
        up1 = http(base, "/api/attachments/images", "POST", data_url(png_bytes(1600, 900, (23, 58, 99))))
        up2 = http(base, "/api/attachments/images", "POST", data_url(png_bytes(600, 1800, (240, 138, 75))))
        up3 = http(base, "/api/attachments/images", "POST", data_url(png_bytes(400, 300, (40, 160, 90))))

        project = http(base, "/api/biz/projects", "POST", {"data": {"name": "导出回归项目"}})
        project_id = project["id"]

        id1 = http(base, "/api/biz/incidents", "POST", {"data": {
            "occurred_at": "2026-12-01 09:00", "category": "BUG", "system": "SAP-PP",
            "proposer": "张工", "company": "信息中心", "status": "open", "duration_min": 45,
            "project_id": project_id,
            "symptom": doc("MRP 需求翻倍", "上层生产订单被删后又重建", images=[up1["url"], up2["url"]]),
            "root_cause": doc("计划边际码配错", images=[up3["url"]]),
            "action": doc("调整 MRP 类型后重跑"),
        }})["id"]
        id2 = http(base, "/api/biz/incidents", "POST", {"data": {
            "occurred_at": "2026-12-02 10:30", "category": "优化", "system": "SAP-MM",
            "proposer": "李工", "company": "业务一部", "status": "closed", "duration_min": 20,
            "symptom": doc("纯文字现象，没有截图"),
        }})["id"]
        id3 = http(base, "/api/biz/incidents", "POST", {"data": {
            "occurred_at": "2026-12-03 14:00", "category": "业务方案", "system": "MES",
            "proposer": "王工", "company": "制造部", "status": "open", "duration_min": 5,
            # 引用一个不存在的 blob：导出应跳过这张图而不是整次失败
            "note": doc("图片丢了", images=["/api/attachments/blob/" + "0" * 32 + ".png"]),
        }})["id"]

        entry1 = next(r for r in http(base, "/api/biz/incidents") if r["id"] == id1)["entry_id"]
        http(base, f"/api/entries/{entry1}/tags", "PUT", {"tags": ["MRP", "根因分析"]})

        # ---------------- 导出
        order = [id1, id3, id2]
        status, body, ctype, hdrs = raw_get(
            base, "/api/export/incidents.xlsx?ids=" + ",".join(map(str, order)))
        results.append(check("导出返回 200 且是 xlsx", status == 200 and ctype == XLSX
                             and body[:2] == b"PK", "%s %s" % (status, ctype)))
        out = DATA_DIR / "out.xlsx"
        out.write_bytes(body)

        wb = load_workbook(out)
        ws = wb["运维记录"]
        headers = [ws.cell(row=1, column=c).value for c in range(1, ws.max_column + 1)]
        expect_head = ["序号", "发生时间", "类型", "系统", "提出人", "公司", "状态", "耗时(分)",
                       "归属项目", "标签", "现象", "现象图", "根因", "根因图", "处置", "处置图",
                       "备注", "备注图"]
        results.append(check("表头与约定一致", headers == expect_head, str(headers)))

        results.append(check("行数 = 传入 id 数", ws.max_row == 1 + len(order), "max_row=%d" % ws.max_row))
        col = {name: i + 1 for i, name in enumerate(headers)}
        got_ids = [ws.cell(row=r, column=col["系统"]).value for r in range(2, ws.max_row + 1)]
        results.append(check("行顺序 = 前端传来的顺序", got_ids == ["SAP-PP", "MES", "SAP-MM"], str(got_ids)))

        first = {name: ws.cell(row=2, column=idx).value for name, idx in col.items()}
        results.append(check("状态出中文标签", first["状态"] == "未关闭", str(first["状态"])))
        results.append(check("耗时是数值", isinstance(first["耗时(分)"], (int, float))
                             and first["耗时(分)"] == 45, repr(first["耗时(分)"])))
        results.append(check("归属项目出项目名", first["归属项目"] == "导出回归项目", str(first["归属项目"])))
        results.append(check("标签用顿号连接", first["标签"] == "MRP、根因分析", str(first["标签"])))
        symptom_text = str(first["现象"])
        results.append(check("富文本列是纯文本（无 JSON 结构）",
                             "MRP 需求翻倍" in symptom_text and "{" not in symptom_text,
                             symptom_text[:60]))

        # ---------------- 图片
        with zipfile.ZipFile(out) as zf:
            media = [n for n in zf.namelist() if n.startswith("xl/media/")]
            sizes = []
            for name in media:
                with PILImage.open(io.BytesIO(zf.read(name))) as im:
                    sizes.append(im.size)
            has_drawing = any(n.startswith("xl/drawings/drawing") for n in zf.namelist())
        results.append(check("嵌入 3 张图（缺失的那张已跳过）", len(media) == 3, str(media)))
        results.append(check("响应头报告了 1 张跳过的图",
                             hdrs.get("x-onlyone-skipped-images") == "1",
                             str(hdrs.get("x-onlyone-skipped-images"))))
        results.append(check("存在 drawing 关系（图片锚在单元格里）", has_drawing))
        results.append(check("图片按 250 宽 / 340 高上限重采样",
                             all(w <= 250 and h <= 340 for w, h in sizes), str(sizes)))

        anchors = []
        for pic in getattr(ws, "_images", []):
            a = getattr(pic, "anchor", None)
            src = getattr(a, "_from", None)
            if src is not None:
                anchors.append((src.col, src.row))
        # 列号是 0 基：现象图 = 第 12 列(11)、根因图 = 第 14 列(13)；第 1 条记录落在第 2 行(1)
        results.append(check("图片锚在「现象图 / 根因图」列而非文字格",
                             anchors == [(11, 1), (11, 1), (13, 1)], str(anchors)))

        heights = [ws.row_dimensions[r].height or 0 for r in range(2, ws.max_row + 1)]
        results.append(check("行高不超 Excel 上限 409 pt",
                             all(0 < h <= 409 for h in heights), str(heights)))
        results.append(check("带图行明显更高（图片撑开了行）", heights[0] > 100, str(heights[0])))

        # ---------------- 子集 + 桌面端 409
        status, body2, _, hdrs2 = raw_get(base, "/api/export/incidents.xlsx?ids=%d" % id2)
        out2 = DATA_DIR / "sub.xlsx"
        out2.write_bytes(body2)
        ws2 = load_workbook(out2).active
        results.append(check("ids 子集只导对应行", ws2.max_row == 2, "max_row=%d" % ws2.max_row))
        results.append(check("无缺图的导出上报 0 张跳过",
                             hdrs2.get("x-onlyone-skipped-images") == "0",
                             str(hdrs2.get("x-onlyone-skipped-images"))))
        results.append(check("--no-window 下另存为接口返回 409",
                             expect_status(base, "/api/export/incidents/save", "POST", {"ids": [id2]}, 409)))

        ok = all(results)
        print("\n%s  (%d/%d)" % ("ALL PASS" if ok else "SOME FAILED",
                                sum(results), len(results)), flush=True)
        return 0 if ok else 1
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()


if __name__ == "__main__":
    sys.exit(main())
