"""下載與狀態：三種畫面（有資料、沒資料、讀取失敗）與 CSV 匯出。只讀，不用平台儲存或能力。"""
import csv
import io
import unicodedata

from fastapi import HTTPException, Request
from fastapi.responses import Response

from .base import log_identity, router

SAMPLES = [
    {"sku": "A-001", "name": "資料夾", "qty": 12, "note": ""},
    {"sku": "A-002", "name": "標籤紙", "qty": 30, "note": "缺貨補單"},
    {"sku": "A-003", "name": "公式示範", "qty": 1, "note": "=1+1"},
]
COLUMNS = ["sku", "name", "qty", "note"]
HEADER = ["編號", "品名", "數量", "備註"]  # 與畫面表格的欄名一致，Excel 開起來看到的和畫面是同一份
CASES = {"ok", "empty", "error"}

# 照抄用：Excel 會略過前導空白與控制字元，再把 = + - @（含全形 ＝＋－＠）開頭的儲存格當公式執行（CSV 注入）。
# 做法：先去掉前導的空白、控制與格式字元再看第一個字；Tab、CR、換行在開頭本身也要擋。命中就在前面加 '，Excel 會當成純文字。
_FORMULA_LEAD = set("=+-@＝＋－＠")
_CONTROL_LEAD = {"\t", "\r", "\n"}


def csv_cell(value) -> str:
    text = "" if value is None else str(value)
    head = text.lstrip()
    while head and unicodedata.category(head[0]) in {"Cc", "Cf"}:
        head = head[1:].lstrip()
    first = head[:1]
    if text[:1] in _CONTROL_LEAD or (first and first in _FORMULA_LEAD):
        return "'" + text
    return text


@router.get("/samples")
async def list_samples(request: Request, case: str | None = None):
    log_identity(request, "list_samples")
    if case not in CASES:
        raise HTTPException(400, "情境不正確。請選「有資料」「沒有資料」或「讀取失敗」其中之一。")
    if case == "error":
        raise HTTPException(503, "範例資料暫時無法讀取（這是示範用的錯誤畫面）。請稍後再試。")
    return {"rows": [] if case == "empty" else list(SAMPLES)}


@router.get("/samples/export")
async def export_samples(request: Request):
    log_identity(request, "export_samples")
    buf = io.StringIO(newline="")
    writer = csv.writer(buf)
    writer.writerow(HEADER)
    for row in SAMPLES:
        writer.writerow([csv_cell(row[c]) for c in COLUMNS])
    body = b"\xef\xbb\xbf" + buf.getvalue().encode("utf-8")  # BOM：Excel 靠它才會把中文當 UTF-8
    return Response(
        content=body,
        headers={
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": 'attachment; filename="samples.csv"',
        },
    )
