"""平台檔案的薄封裝：經回呼 ${AIP_CALLBACK_URL}/files… 讀取與保存，資料範圍（項目＋公司＋員工）由這次請求的 token 決定。

容器只有 256MB 記憶體、/tmp 只有 64MB（不可執行）：下載一律串流，邊讀邊算，不整檔讀進記憶體、不寫 /tmp。
平台回的錯誤代碼不原樣給前端，一律對應成固定的中文訊息；log 不放檔名與路徑。
"""
import asyncio
import hashlib
import logging
import os
import re
from typing import Any

import httpx
from fastapi import HTTPException, Request

# httpx 會把完整網址（含 query）以 INFO 記進 log；刪除檔案的 query 帶著路徑，檔名不可進 log
logging.getLogger("httpx").setLevel(logging.WARNING)

# 平台對一般請求最多等 60 秒；總時限要比它短，後端才能先回帶說明的錯誤
CONNECT_TIMEOUT = 5.0
IO_TIMEOUT = 20.0
TOTAL_TIMEOUT = 50.0
CHUNK = 64 * 1024
FILE_ID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")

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
}
GONE = (404, "檔案已不存在。")


def fail(code: str, not_found: tuple[int, str] | None = None) -> HTTPException:
    if code == "not_found" and not_found is not None:
        return HTTPException(*not_found)
    status, detail = MESSAGES.get(code, UNAVAILABLE)
    return HTTPException(status, detail)


def _error_code(resp: httpx.Response) -> str:
    try:
        return str(resp.json().get("error", "unknown"))
    except (ValueError, AttributeError):
        return "unknown"


class PlatformFiles:
    def __init__(self, request: Request):
        self._base = os.environ.get("AIP_CALLBACK_URL", "").rstrip("/")
        self._headers = {}
        token = request.headers.get("X-Aip-Callback-Token")
        if token:
            self._headers["X-Aip-Callback-Token"] = token

    def _client(self) -> httpx.AsyncClient:
        timeout = httpx.Timeout(IO_TIMEOUT, connect=CONNECT_TIMEOUT)
        return httpx.AsyncClient(timeout=timeout, headers=self._headers)

    async def _json(self, method: str, path: str, not_found: tuple[int, str] | None = None, **kwargs: Any) -> dict:
        if not self._base:
            raise HTTPException(*UNAVAILABLE)
        try:
            async with asyncio.timeout(TOTAL_TIMEOUT):
                async with self._client() as client:
                    resp = await client.request(method, self._base + path, **kwargs)
        except (httpx.HTTPError, TimeoutError):
            raise HTTPException(*UNAVAILABLE) from None
        if resp.status_code >= 400:
            raise fail(_error_code(resp), not_found)
        try:
            data = resp.json()
        except ValueError:
            raise HTTPException(*UNAVAILABLE) from None
        if not isinstance(data, dict):
            raise HTTPException(*UNAVAILABLE)
        return data

    async def digest(self, file_id: str) -> tuple[int, str]:
        """以 file_id 串流讀檔，回傳 (位元組數, sha256 十六進位)。一次只握一個 64KB 的區塊。"""
        if not self._base:
            raise HTTPException(*UNAVAILABLE)
        h = hashlib.sha256()
        size = 0
        declared = None
        try:
            async with asyncio.timeout(TOTAL_TIMEOUT):
                async with self._client() as client:
                    async with client.stream("GET", self._base + "/files/content", params={"file_id": file_id}) as resp:
                        if resp.status_code >= 400:
                            await resp.aread()  # 錯誤回應很小；讀完才能看代碼
                            raise fail(_error_code(resp))
                        declared = resp.headers.get("Content-Length")
                        async for chunk in resp.aiter_bytes(CHUNK):
                            size += len(chunk)
                            h.update(chunk)
        except (httpx.HTTPError, TimeoutError):
            raise HTTPException(*UNAVAILABLE) from None
        if declared is not None and declared.isdigit() and int(declared) != size:
            raise HTTPException(*UNAVAILABLE)     # 讀到一半斷線：不要把殘缺內容的雜湊當成結果
        return size, h.hexdigest()

    async def keep(self, file_id: str, path: str) -> dict:
        """把本人的暫存檔轉為長期檔案（不重傳）。同名已存在 → 409，暫存檔保留，可換名再試。"""
        return await self._json("POST", "/files/keep", json={"file_id": file_id, "scope": "staff", "path": path, "mode": "add"})

    async def list(self) -> list[dict]:
        data = await self._json("GET", "/files", params={"scope": "staff"})
        items = data.get("items")
        if not isinstance(items, list):
            raise HTTPException(*UNAVAILABLE)
        return items

    async def list_pending(self) -> "tuple[list[dict], bool]":  # 類別裡的 list 方法蓋掉內建 list，所以註記用字串
        """本人尚未保存、未到期的暫存檔（新到舊，最多 200 筆）。平台不收任何參數。"""
        data = await self._json("GET", "/files/temp")
        items = data.get("items")
        if not isinstance(items, list):
            raise HTTPException(*UNAVAILABLE)
        return items, data.get("truncated") is True

    async def discard(self, file_id: str) -> int:
        """刪除本人的暫存檔。只帶 file_id：平台對已保存的檔案會拒絕（400），不會誤刪長期檔案。"""
        data = await self._json("DELETE", "/files/content", not_found=GONE, params={"file_id": file_id})
        return len(data.get("deleted") or [])

    async def remove(self, path: str) -> int:
        """刪除個人範圍已保存的檔案（整條路徑，含舊版）。不帶 file_id，所以不會變成「只刪指定舊版」。"""
        data = await self._json("DELETE", "/files/content", not_found=GONE, params={"scope": "staff", "path": path})
        return len(data.get("deleted") or [])
