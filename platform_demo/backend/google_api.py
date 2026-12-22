"""Google API 的共用呼叫：取權杖、呼叫、把錯誤對應成中文訊息。

權杖由平台放在請求標頭 X-Aip-Conn-google（使用者的短效 access token），只在這裡組成 Authorization，
不寫 log、不存、不回給前端；Google 回的錯誤內容不轉出，一律對應成固定的中文。
權限是 ops.yaml 的 google_scopes 整包授權，不分端點；drive.file 以整個平台為單位，不是只屬於這個項目。
"""
import asyncio
import logging
import re
from urllib.parse import urlsplit

import httpx
from fastapi import HTTPException, Request

from .base import ResponseTooLarge, read_limited

log = logging.getLogger("platform_demo")

NEED_CONNECT = "請先連結 Google"
# access token 只會是可見 ASCII；空的、含空白換行或非 ASCII 的都不可能有效（也避免 httpx 組標頭時丟出 500）
_TOKEN_RE = re.compile(r"[\x21-\x7e]{1,4096}")

# 單次請求 10 秒、整個呼叫總共 20 秒，都遠低於平台一般請求的 60 秒，後端才能先回帶說明的錯誤。不自動重試。
IO_TIMEOUT = 10.0
TOTAL_TIMEOUT = 20.0
# 單次回應上限（解壓後）。邊讀邊數，超過就中止，不會整份讀進只有 256MB 的容器記憶體
MAX_BODY = 2_000_000
TOO_LARGE = (502, "Google 回傳的內容太大，無法讀取。請減少資料內容後再試。")

# 401 用 409：平台約定 /v1/* 的 401 是「登入過期」，Google 授權失效不能佔用它；與「請先連結 Google」同為 409
RATE_LIMITED = (429, "Google 暫時限制呼叫次數，請稍後再試。")
STORAGE_FULL = (507, "Google 雲端硬碟空間不足，請清出空間後再試。")
_BY_STATUS = {
    400: (400, "Google 不接受這次送出的內容，請確認後再試。"),
    401: (409, "Google 授權已失效，請重新連結 Google 後再試"),
    403: (403, "Google 拒絕這次操作，請確認已同意對應的 Google 權限。"),
    404: (404, "找不到這個檔案（可能網址不對、已被刪除，或沒有權限），請確認後再試。"),
    429: RATE_LIMITED,
}
UNAVAILABLE = (502, "Google 服務暫時無法使用，請稍後再試。")
TIMEOUT = (504, "Google 回應逾時，請稍後再試。")
# 403 要看原因才分得出來：Google 把限流與空間不足也放在 403。只拿 reason 跟固定清單比對，不回顯、不 log 內容
_RATE_REASONS = frozenset({"userRateLimitExceeded", "rateLimitExceeded", "dailyLimitExceeded"})
_STORAGE_REASON = "storageQuotaExceeded"


class Accepted(dict):
    """google_call(accept=...) 遇到呼叫端明確接受的狀態時回這個（內容是空的）；status 是實際的狀態碼。"""

    status: int = 0


def google_token(request: Request) -> str:
    """取出 Google 權杖；缺少或格式不合 → 409「請先連結 Google」。
    平常平台在沒連結時就不會轉送請求；這裡再守一次，直接打後端也不會用空權杖呼叫 Google。"""
    token = request.headers.get("X-Aip-Conn-google", "").strip()
    if not _TOKEN_RE.fullmatch(token):
        raise HTTPException(409, NEED_CONNECT)
    return token


def bad_reply(uncertain: str | None = None) -> HTTPException:
    """Google 回 200 但內容不是預期的形狀：回 502，不轉出內容。寫入類呼叫傳 uncertain。"""
    return HTTPException(502, uncertain or UNAVAILABLE[1])


def _forbidden_reason(resp: httpx.Response) -> str | None:
    try:
        reason = resp.json()["error"]["errors"][0]["reason"]
    except (ValueError, KeyError, IndexError, TypeError):
        return None
    return reason if isinstance(reason, str) else None


def _classify(resp: httpx.Response) -> tuple[int, str]:
    status = resp.status_code
    if status == 403:
        reason = _forbidden_reason(resp)
        if reason in _RATE_REASONS:
            return RATE_LIMITED
        if reason == _STORAGE_REASON:
            return STORAGE_FULL
    return _BY_STATUS[status]


def _check_host(url: str) -> None:
    """權杖只會送到 https 的 *.googleapis.com；網址是程式組的，這是最後一道保險。"""
    parts = urlsplit(url)
    host = parts.hostname or ""
    if parts.scheme != "https" or not host.endswith(".googleapis.com") or parts.username or parts.password:
        raise ValueError("google_call 只能呼叫 https 的 googleapis.com 主機")


async def google_call(token: str, method: str, url: str, *, uncertain: str | None = None, accept: tuple[int, ...] = (), **kwargs) -> dict:
    """呼叫一次 Google API，回 JSON 物件；失敗丟 HTTPException（中文，不含權杖與 Google 原文）。

    uncertain：寫入類呼叫的「結果不確定」訊息。逾時、5xx、送出後連線中斷、讀不懂的回應都改用它；
    連線根本沒建立、與確定的 4xx 不用（那些一定沒寫入）。不自動重試、不跟隨轉址。
    accept：呼叫端要當成功處理的狀態碼（例如日曆建立時 409＝同一個行程 id 已存在）；遇到時回空的 Accepted，不丟錯。
    """
    _check_host(url)
    headers = {**kwargs.pop("headers", {}), "Authorization": f"Bearer {token}"}

    def unsure(pair: tuple[int, str]) -> HTTPException:
        return HTTPException(pair[0], uncertain or pair[1])

    try:
        async with asyncio.timeout(TOTAL_TIMEOUT):
            async with httpx.AsyncClient(timeout=httpx.Timeout(IO_TIMEOUT), follow_redirects=False) as client:
                resp = await read_limited(client, method, url, limit=MAX_BODY, headers=headers, **kwargs)
    except (httpx.TimeoutException, TimeoutError):
        log.error("google call failed: timeout")
        raise unsure(TIMEOUT) from None
    except ResponseTooLarge:
        # 讀取類：內容太大，沒有副作用；寫入類（有 uncertain）請求已送出，只是讀不到結果，一律說結果不確定
        log.error("google call failed: reply too large")
        raise unsure(TOO_LARGE) from None
    except httpx.ConnectError:
        log.error("google call failed: connect")
        raise HTTPException(*UNAVAILABLE) from None
    except httpx.HTTPError as exc:  # 例外文字可能帶網址或標頭，只記類別
        log.error("google call failed: %s", type(exc).__name__)
        raise unsure(UNAVAILABLE) from None
    status = resp.status_code
    if status in accept:
        accepted = Accepted()
        accepted.status = status
        return accepted
    if status in _BY_STATUS:
        log.error("google call failed: status=%s", status)
        raise HTTPException(*_classify(resp))
    if status >= 500:
        log.error("google call failed: status=%s", status)
        raise unsure(UNAVAILABLE)
    if not 200 <= status < 300:  # 3xx 不跟隨；其餘沒見過的狀態
        log.error("google call failed: status=%s", status)
        raise HTTPException(*UNAVAILABLE)
    try:
        data = resp.json()
    except ValueError:
        data = None
    if not isinstance(data, dict):
        log.error("google call failed: reply is not a JSON object")
        raise bad_reply(uncertain)
    return data
