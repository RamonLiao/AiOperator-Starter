"""各能力檔共用的東西：router、log、身分標頭、請求內容檢查、文字清理、平台回呼設定。

各能力檔一律 `from .base import router`，再用 @router.<方法>("/字面路徑") 登記路由。
"""
import logging
import os
import unicodedata

import httpx
from fastapi import APIRouter, HTTPException, Request

log = logging.getLogger("platform_demo")
router = APIRouter()

# httpx 預設會在 INFO 記下每次請求的完整網址（含查詢字串與路徑），網址裡可能有試算表 id、檔案路徑，這些內容不寫 log。
# 注意：logging 是整個行程共用的設定，這行會影響同一行程裡所有用 httpx 的程式，不只這個項目；
# 放在 base.py 是因為每個能力都會載入它，不管挑了哪幾種能力都有這道設定。
logging.getLogger("httpx").setLevel(logging.WARNING)

# 這些類別的字元一律拒絕：Cc 控制字元、Cf 格式字元（含零寬、方向控制）、Cs 代理碼位、Zl／Zp 行與段分隔
_BAD_CATEGORIES = {"Cc", "Cf", "Cs", "Zl", "Zp"}
_MULTILINE_OK = {"\n", "\r", "\t"}


def log_identity(request: Request, action: str) -> None:
    """身分標頭只用來記 log；資料範圍由平台依 token 決定，後端不靠它授權。"""
    log.info(
        "%s mid=%s staffid=%s request_id=%s",
        action,
        request.headers.get("X-Aip-Mid"),
        request.headers.get("X-Aip-Staffid"),
        request.headers.get("X-Aip-Request-Id"),
    )


async def json_body(request: Request, fields: set[str]) -> dict:
    """讀 JSON body；不是物件、或帶了 fields 以外的欄位 → 400。"""
    try:
        body = await request.json()
    except (ValueError, RecursionError):  # RecursionError：極深的巢狀 JSON
        body = None
    if not isinstance(body, dict):
        raise HTTPException(400, "送出的內容格式不正確。請重新整理頁面後再試一次。")
    extra = set(body) - set(fields)
    if extra:
        raise HTTPException(400, "送出的內容多了不認得的欄位。請重新整理頁面後再試一次。")
    return body


def clean_text(value, label: str, limit: int, *, multiline: bool = False) -> str:
    """檢查使用者輸入的文字：必須是字串、不含控制／格式／分隔字元、長度不超過 limit。

    multiline=True 時允許換行與跳格。回傳去掉頭尾空白的字串。
    """
    if not isinstance(value, str):
        raise HTTPException(400, f"{label}格式不正確。請重新輸入後再試。")
    for ch in value:
        if multiline and ch in _MULTILINE_OK:
            continue
        if unicodedata.category(ch) in _BAD_CATEGORIES:
            raise HTTPException(400, f"{label}含有不能使用的字元。請移除換行或特殊符號後再試。")
    text = value.strip()
    if len(text) > limit:
        raise HTTPException(400, f"{label}太長，上限 {limit} 字。請縮短後再試。")
    return text


def callback(request: Request) -> tuple[str, dict]:
    """回傳 (平台回呼網址, 帶 token 的標頭)。缺少設定 → 503；log 只印缺少的名稱，不印值。"""
    base = os.environ.get("AIP_CALLBACK_URL", "").rstrip("/")
    token = request.headers.get("X-Aip-Callback-Token", "")
    missing = [name for name, v in (("AIP_CALLBACK_URL", base), ("X-Aip-Callback-Token", token)) if not v]
    if missing:
        log.error("callback unavailable: missing %s", ", ".join(missing))
        raise HTTPException(503, "平台連線暫時無法使用。請稍後再試，持續發生請聯絡管理員。")
    return base, {"X-Aip-Callback-Token": token}


class ResponseTooLarge(Exception):
    """上游回應超過 read_limited 的 limit。"""


async def read_limited(client: httpx.AsyncClient, method: str, url: str, *, limit: int, **kwargs) -> httpx.Response:
    """送出請求並邊讀邊計數：實際讀到的位元組（解壓後）超過 limit 就立刻中止並關閉連線，丟 ResponseTooLarge，
    不會把整份回應讀進記憶體再檢查。其餘例外（逾時、連線錯誤）照 httpx 原樣丟。
    回傳的 Response 已讀完，用法與 client.request 相同（.status_code、.json()）。

    呼叫端要自己決定怎麼說：讀取類呼叫說「內容太大」；寫入類呼叫在請求已送出後才超過上限，結果不確定，要說「可能已完成」。
    """
    async with client.stream(method, url, **kwargs) as resp:
        declared = resp.headers.get("content-length", "")
        if declared.isdigit() and int(declared) > limit:
            raise ResponseTooLarge
        buf = bytearray()
        async for chunk in resp.aiter_bytes():
            buf += chunk
            if len(buf) > limit:
                raise ResponseTooLarge
        skip = {"content-encoding", "content-length", "transfer-encoding"}  # 內容已解壓、長度已變，不能沿用
        headers = [(k, v) for k, v in resp.headers.multi_items() if k.lower() not in skip]
        return httpx.Response(resp.status_code, headers=headers, content=bytes(buf))
