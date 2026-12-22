"""Google 試算表：使用者貼上自己的試算表網址，讀第一張工作表的前 10 列、新增一列（附加到資料最下方）。

權限是 spreadsheets（整包授權，能讀寫使用者所有試算表）：只用在使用者貼上的那一份，網址取出的 id 只拿來組
固定主機 sheets.googleapis.com 的路徑，不另外請求網址上的主機。
"""
import re
from urllib.parse import quote

from fastapi import HTTPException, Request

from .base import clean_text, json_body, log_identity, router
from .google_api import TOO_LARGE, bad_reply, google_call, google_token

SHEETS = "https://sheets.googleapis.com/v4/spreadsheets"
# 只收 https://docs.google.com/spreadsheets/d/<id> 開頭，id 後面只能結束或接 / ? #；任何位置出現 @ 一律不收
_URL_RE = re.compile(r"https://docs\.google\.com/spreadsheets/d/([A-Za-z0-9_-]{20,100})(?:[/?#][^@]*)?")
URL_LIMIT = 2048
ROWS, COLS, CELL_LIMIT = 10, 8, 200
CHECK_ROWS = 50  # 附加前先看這個範圍（A1:H50），確認資料是從 A 欄開始的
RANGE_LIMIT = 200  # 轉出的實際寫入範圍字串長度上限
SHEET_NAME_LIMIT = 100  # Google 工作表名稱上限

BAD_URL = "請貼上 Google 試算表的網址（以 https://docs.google.com/spreadsheets/d/ 開頭）。"
MAYBE_WRITTEN = "Google 沒有明確回應，這一列可能已經寫入。新的一列會加在資料最下方，請到 Google 試算表捲到最下面確認，再決定要不要重送。"
NOT_FROM_A = "這份試算表的資料不是從 A 欄開始，示範只支援從 A 欄開始的資料，所以沒有寫入。請把資料移到 A 欄開始後再試。"
NOT_WRITTEN = "　這次沒有寫入任何內容。"
# 讀取範圍是固定的（A1:H10、A1:H50），使用者能做的是縮短前幾列的儲存格內容
SHEET_TOO_LARGE = "Google 回傳的內容太大，無法讀取。請縮短試算表前幾列的儲存格內容後再試。"


def sheet_error(exc: HTTPException) -> HTTPException:
    """共用層的「內容太大」說的是中性下一步；試算表的範圍固定，換成做得到的說法。"""
    if exc.status_code == TOO_LARGE[0] and exc.detail == TOO_LARGE[1]:
        return HTTPException(TOO_LARGE[0], SHEET_TOO_LARGE)
    return exc


def sheet_id(value) -> str:
    """從使用者貼的網址取出試算表 id；不合格式回 400，不發任何請求。"""
    url = clean_text(value, "網址", URL_LIMIT)
    m = _URL_RE.fullmatch(url)
    if not m:
        raise HTTPException(400, BAD_URL)
    return m.group(1)


def a1(sheet_name: str, cells: str) -> str:
    """工作表名稱放進 A1 範圍：用單引號包住，名稱內的 ' 變成 ''。（網址編碼在組路徑時做。）"""
    return "'" + sheet_name.replace("'", "''") + "'!" + cells


def values_url(sid: str, rng: str, suffix: str = "") -> str:
    return f"{SHEETS}/{quote(sid, safe='')}/values/{quote(rng, safe='')}{suffix}"


async def first_sheet(token: str, sid: str) -> tuple[str, str]:
    """回 (試算表標題, 第一張工作表名稱)。形狀不對 → 502。"""
    data = await google_call(
        token, "GET", f"{SHEETS}/{quote(sid, safe='')}",
        params={"fields": "properties.title,sheets.properties.title"},
    )
    props = data.get("properties")
    title = props.get("title") if isinstance(props, dict) else None
    sheets = data.get("sheets")
    name = None
    if isinstance(sheets, list) and sheets and isinstance(sheets[0], dict) and isinstance(sheets[0].get("properties"), dict):
        name = sheets[0]["properties"].get("title")
    if not isinstance(title, str) or not isinstance(name, str) or not 0 < len(name) <= SHEET_NAME_LIMIT:
        raise bad_reply()
    return title, name


def cell_text(value) -> str:
    """儲存格一律轉成字串並截斷；前端當純文字顯示。"""
    if value is None:
        return ""
    return (value if isinstance(value, str) else str(value))[:CELL_LIMIT]


def _blank(cell) -> bool:
    return cell is None or (isinstance(cell, str) and not cell.strip())


def starts_after_column_a(values) -> bool:
    """A 欄（每列的第一格）全空，而其他欄有資料：values.append 會從表格第一欄開始寫，這種表格會寫錯欄。"""
    if not isinstance(values, list):
        return False
    rows = [r for r in values if isinstance(r, list)]
    return all(not r or _blank(r[0]) for r in rows) and any(not _blank(c) for r in rows for c in r[1:])


def written_range(data: dict) -> str | None:
    """Google 回的 updates.updatedRange（實際寫入的範圍）；拿不到或形狀不對就回 None，不編造。"""
    updates = data.get("updates")
    rng = updates.get("updatedRange") if isinstance(updates, dict) else None
    if not isinstance(rng, str) or not rng.strip() or len(rng) > RANGE_LIMIT or any(ord(ch) < 32 for ch in rng):
        return None
    return rng


@router.post("/sheet/read")
async def read_sheet(request: Request):
    log_identity(request, "read_sheet")  # 不記網址與內容
    token = google_token(request)
    body = await json_body(request, {"url"})
    sid = sheet_id(body.get("url"))
    try:
        title, name = await first_sheet(token, sid)
        data = await google_call(token, "GET", values_url(sid, a1(name, f"A1:H{ROWS}")))
    except HTTPException as exc:
        raise sheet_error(exc) from None
    values = data.get("values")
    if values is None:
        values = []
    if not isinstance(values, list):
        raise bad_reply()
    rows = [[cell_text(c) for c in r[:COLS]] if isinstance(r, list) else [] for r in values[:ROWS]]
    return {"title": cell_text(title), "rows": rows}


@router.post("/sheet/append")
async def append_row(request: Request):
    log_identity(request, "append_row")
    token = google_token(request)
    body = await json_body(request, {"url", "cells"})
    sid = sheet_id(body.get("url"))
    cells = body.get("cells")
    if not isinstance(cells, list) or not 1 <= len(cells) <= COLS:
        raise HTTPException(400, f"請填 1 到 {COLS} 格。")
    cells = [clean_text(c, "儲存格內容", CELL_LIMIT) for c in cells]
    try:  # 寫入之前的讀取：失敗代表一定還沒寫，可以明說
        _, name = await first_sheet(token, sid)
        head = await google_call(token, "GET", values_url(sid, a1(name, f"A1:H{CHECK_ROWS}")))
    except HTTPException as exc:
        exc = sheet_error(exc)
        # reason: not_written 讓前端確定這次沒寫入，不再補「可能已經寫入」。
        # 前端共用層對 504 一律不讀內容、看不到 reason，所以逾時改回 502（訊息仍說逾時）
        status = 502 if exc.status_code == 504 else exc.status_code
        raise HTTPException(status, {"message": str(exc.detail) + NOT_WRITTEN, "reason": "not_written"}) from None
    if starts_after_column_a(head.get("values")):
        raise HTTPException(409, {"message": NOT_FROM_A, "reason": "sheet_not_from_a", "no_connect_hint": True})
    # RAW：「=」「+」「@」開頭的內容當純文字存，不會被當公式執行（USER_ENTERED 會）。
    # append 沒有去重：只送一次，逾時或 5xx 時 Google 可能已寫入，所以用 uncertain 訊息，不自動重送
    data = await google_call(
        token, "POST", values_url(sid, a1(name, "A:H"), ":append"), uncertain=MAYBE_WRITTEN,
        params={"valueInputOption": "RAW", "insertDataOption": "INSERT_ROWS"},
        json={"values": [cells]},
    )
    return {"ok": True, "updated_range": written_range(data)}
