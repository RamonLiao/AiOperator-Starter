"""檔案存放：檔案由瀏覽器用 window.aiop.upload() 直接交給平台，後端只收到 file_id。
這裡示範六件事：讀回檔案算大小與指紋、保存、列出已保存、列出尚未保存、刪除暫存檔、刪除已保存檔。

經回呼 ${AIP_CALLBACK_URL}/files… 讀寫，資料範圍（項目＋公司＋員工）由這次請求的 token 決定；示範只用個人範圍（scope=staff）。
容器只有 256MB 記憶體、/tmp 只有 64MB（不可執行）：下載一律串流，邊讀邊算，不整檔讀進記憶體、不寫 /tmp。
平台回的錯誤代碼不原樣給前端，一律對應成固定的中文訊息；log 只記操作與身分，不記檔名、路徑、file_id、token。
平台不檢查檔案內容，也不掃毒：真實項目請自行確認格式，不要信任副檔名。
"""
import asyncio
import hashlib
import re
import unicodedata
from typing import Any

import httpx
from fastapi import HTTPException, Request

from .base import callback, json_body, log_identity, router

# 平台對一般請求最多等 60 秒；總時限要比它短，後端才能先回帶說明的錯誤
CONNECT_TIMEOUT = 5.0
IO_TIMEOUT = 20.0
TOTAL_TIMEOUT = 50.0
CHUNK = 64 * 1024
NAME_MAX = 255      # 與平台路徑單段上限相同；超過就明說，不悄悄截斷
PATH_MAX = 1024
FILE_ID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
# Cc 控制字元、Cf 格式字元（含雙向控制）、Cs 孤立代理字元、Zl／Zp 行與段落分隔：在檔名裡看不見卻會造成混淆
BAD_CATEGORIES = {"Cc", "Cf", "Cs", "Zl", "Zp"}

UNAVAILABLE = (502, "服務暫時無法使用，請稍後再試。")
# 平台的錯誤代碼 → (HTTP 狀態, 給使用者看的原因與下一步)。沒列到的一律當「暫時無法使用」
MESSAGES: dict[str, tuple[int, str]] = {
    "not_found": (404, "找不到這個檔案。暫存檔 3 天沒有保存會被自動刪除，請重新上傳。"),
    "rate_limited": (429, "操作太頻繁，請稍後再試。"),
    "exists": (409, "已經有同名的檔案，請換一個檔名再保存。"),
    "quota_exceeded": (413, "檔案存放空間已滿，請先清出空間再試。"),
    "bad_path": (400, "檔名不符合規則（不能以 / 開頭、不能有連續的 /、不能含控制字元），請修改後再試。"),
    "too_large": (413, "檔案超過 50 MB，請縮小後再試。"),
    "is_current": (400, "這個檔案已經保存了，請從「已保存的檔案」刪除。"),
    "invalid_token": (503, "登入狀態已過期，請重新整理頁面後再操作一次。"),
}
GONE = (404, "檔案已不存在。")


def _fail(code: str, not_found: tuple[int, str] | None = None) -> HTTPException:
    if code == "not_found" and not_found is not None:
        return HTTPException(*not_found)
    status, detail = MESSAGES.get(code, UNAVAILABLE)
    return HTTPException(status, detail)


def _error_code(resp: httpx.Response) -> str:
    try:
        return str(resp.json().get("error", "unknown"))
    except (ValueError, AttributeError):
        return "unknown"


class _Platform:
    """平台檔案回呼的薄封裝。網址與 token 取自這次請求（base.callback），不快取。"""

    def __init__(self, request: Request):
        self._base, self._headers = callback(request)

    def _client(self) -> httpx.AsyncClient:
        timeout = httpx.Timeout(IO_TIMEOUT, connect=CONNECT_TIMEOUT)
        return httpx.AsyncClient(timeout=timeout, headers=self._headers)

    async def json(self, method: str, path: str, not_found: tuple[int, str] | None = None, **kwargs: Any) -> dict:
        try:
            async with asyncio.timeout(TOTAL_TIMEOUT):
                async with self._client() as client:
                    resp = await client.request(method, self._base + path, **kwargs)
        except (httpx.HTTPError, TimeoutError):
            raise HTTPException(*UNAVAILABLE) from None
        if resp.status_code >= 400:
            raise _fail(_error_code(resp), not_found)
        try:
            data = resp.json()
        except ValueError:
            raise HTTPException(*UNAVAILABLE) from None
        if not isinstance(data, dict):
            raise HTTPException(*UNAVAILABLE)
        return data

    async def digest(self, file_id: str) -> tuple[int, str]:
        """以 file_id 串流讀檔，回傳 (位元組數, sha256 十六進位)。一次只握一個 64KB 的區塊。"""
        h = hashlib.sha256()
        size = 0
        declared = None
        try:
            async with asyncio.timeout(TOTAL_TIMEOUT):
                async with self._client() as client:
                    async with client.stream("GET", self._base + "/files/content", params={"file_id": file_id}) as resp:
                        if resp.status_code >= 400:
                            await resp.aread()  # 錯誤回應很小；讀完才能看代碼
                            raise _fail(_error_code(resp))
                        declared = resp.headers.get("Content-Length")
                        async for chunk in resp.aiter_bytes(CHUNK):
                            size += len(chunk)
                            h.update(chunk)
        except (httpx.HTTPError, TimeoutError):
            raise HTTPException(*UNAVAILABLE) from None
        if declared is not None and declared.isdigit() and int(declared) != size:
            raise HTTPException(*UNAVAILABLE)     # 讀到一半斷線：不要把殘缺內容的雜湊當成結果
        return size, h.hexdigest()


def _file_id(value) -> str:
    # 只收平台發的代號格式；其餘一律在這裡擋下，不送給平台
    if not isinstance(value, str) or not FILE_ID_RE.fullmatch(value):
        raise HTTPException(400, "檔案代號不正確，請重新上傳。")
    return value


def _check_path(value) -> str:
    # 已保存檔案的完整路徑（來自清單）。只擋明顯不對的型別與長度，其餘規則由平台判斷，不在這裡複製一份
    if not isinstance(value, str) or not value or len(value) > PATH_MAX:
        raise HTTPException(400, "檔案路徑不正確，請重新整理頁面後再試一次。")
    if any(unicodedata.category(ch) in BAD_CATEGORIES for ch in value):  # 孤立代理字元編不成 UTF-8；檔名規則本來就不收這些字元
        raise HTTPException(400, "檔案路徑不正確，請重新整理頁面後再試一次。")
    return value


def _check_name(value) -> str:
    if not isinstance(value, str):
        raise HTTPException(400, "請輸入檔名。")
    name = value.strip()
    if not name:
        raise HTTPException(400, "請輸入檔名。")
    if len(name) > NAME_MAX:
        raise HTTPException(400, f"檔名最多 {NAME_MAX} 個字，請縮短後再試。")
    if "/" in name or "\\" in name or name in (".", ".."):
        raise HTTPException(400, "檔名不能包含 / 或 \\，也不能只有 . 或 ..，請修改後再試。")
    if any(unicodedata.category(ch) in BAD_CATEGORIES for ch in name):
        raise HTTPException(400, "檔名不能包含換行、跳格等控制字元，請改掉後再試。")
    return name


@router.post("/files/inspect")
async def inspect_file(request: Request):
    log_identity(request, "inspect")
    file_id = _file_id((await json_body(request, {"file_id"})).get("file_id"))
    size, sha256 = await _Platform(request).digest(file_id)
    return {"size": size, "sha256": sha256}


@router.post("/files/keep")
async def keep_file(request: Request):
    log_identity(request, "keep")
    body = await json_body(request, {"file_id", "name"})
    file_id = _file_id(body.get("file_id"))
    name = _check_name(body.get("name"))
    # mode=add：同名已存在回 409，不會悄悄蓋掉；scope 明寫 staff，不靠平台預設（範例會被照抄）
    saved = await _Platform(request).json("POST", "/files/keep", json={"file_id": file_id, "scope": "staff", "path": name, "mode": "add"})
    return {"path": saved.get("path"), "size": saved.get("size"), "created_at": saved.get("created_at")}


@router.get("/files/saved")
async def list_saved(request: Request):
    log_identity(request, "list_saved")
    data = await _Platform(request).json("GET", "/files", params={"scope": "staff"})
    items = data.get("items")
    if not isinstance(items, list):
        raise HTTPException(*UNAVAILABLE)
    files = [{"path": i.get("path"), "size": i.get("size"), "created_at": i.get("created_at")} for i in items if isinstance(i, dict)]
    return {"files": files, "truncated": data.get("truncated") is True}


@router.get("/files/pending")
async def list_pending(request: Request):
    log_identity(request, "pending")
    data = await _Platform(request).json("GET", "/files/temp")      # 平台不收任何參數；本人尚未保存、未到期的暫存檔
    items = data.get("items")
    if not isinstance(items, list):
        raise HTTPException(*UNAVAILABLE)
    keys = ("file_id", "name", "size", "created_at", "expires_at")
    return {"pending": [{k: i.get(k) for k in keys} for i in items if isinstance(i, dict)], "truncated": data.get("truncated") is True}


@router.post("/files/discard")
async def discard_file(request: Request):
    log_identity(request, "discard")
    file_id = _file_id((await json_body(request, {"file_id"})).get("file_id"))
    # 只帶 file_id：平台對已保存的檔案會拒絕（400），不會誤刪長期檔案
    data = await _Platform(request).json("DELETE", "/files/content", not_found=GONE, params={"file_id": file_id})
    return {"deleted": len(data.get("deleted") or [])}


@router.post("/files/remove")
async def remove_file(request: Request):
    log_identity(request, "remove")
    path = _check_path((await json_body(request, {"path"})).get("path"))
    # 帶 scope 與 path、不帶 file_id（帶了就變成只刪指定舊版）
    data = await _Platform(request).json("DELETE", "/files/content", not_found=GONE, params={"scope": "staff", "path": path})
    return {"deleted": len(data.get("deleted") or [])}
