"""外部服務：交通部 TDX 的高鐵車站清單。示範兩件事：
1. 伺服器共用金鑰怎麼放：env.example 列變數名稱，程式只用 os.environ.get 讀自己宣告的兩個，值不寫進程式、log 與回應。
2. 後端怎麼連自己宣告的外部網域：manifest.yaml 的 network.allow 列了 tdx.transportdata.tw，連線才放行。

改用別的外部服務時要改三處：env.example（變數）、manifest.yaml 的 network.allow（網域）、這個檔案（網址與解析）。
"""
import asyncio
import logging
import math
import os
import re
import time
import unicodedata
import weakref

import httpx
from fastapi import HTTPException, Request

from .base import ResponseTooLarge, log_identity, read_limited, router

log = logging.getLogger("platform_demo")

TOKEN_URL = "https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token"
STATION_URL = "https://tdx.transportdata.tw/api/basic/v2/Rail/THSR/Station"

# 連線用 httpx 預設設定：會讀 HTTP_PROXY／HTTPS_PROXY（平台靠它放行對外連線），不要關掉 trust_env 或自訂 proxy。
# 單次請求 10 秒、換 token 加讀資料（含重換）總共 40 秒，都低於平台一般請求的 60 秒，後端才能先回帶說明的錯誤。
IO_TIMEOUT = 10.0
TOTAL_TIMEOUT = 40.0

EARLY = 60  # 到期前 60 秒就不再使用快取的 token
MAX_TTL = 86400  # TDX 預設 86400 秒；回更大的值也不超過一天
MAX_BODY = 2_000_000
MAX_STATIONS = 100
STATIONS_TTL = 300  # 車站清單在行程內快取 5 分鐘
ID_LIMIT = 32
NAME_LIMIT = 50
ADDRESS_LIMIT = 200
# access token 只會是可見 ASCII；空的、含空白或非 ASCII 的都不可能有效（也避免 httpx 組標頭時丟出 500）
_TOKEN_RE = re.compile(r"[\x21-\x7e]{1,4096}")
_BAD_CATEGORIES = {"Cc", "Cf", "Cs", "Zl", "Zp"}

BAD_KEY = "TDX 拒絕了目前的金鑰，金鑰不正確。請管理員檢查環境變數 TDX_CLIENT_ID 與 TDX_CLIENT_SECRET 後再試。"
RATE_LIMITED = (429, "TDX 暫時限制呼叫次數，請稍後再試。")
TIMEOUT = (504, "TDX 回應逾時，請稍後再試。")
UNAVAILABLE = (502, "TDX 服務暫時無法使用，請稍後再試。")
UNREADABLE = (502, "TDX 回傳的內容無法讀取，請稍後再試。")
TOO_LARGE = (502, "TDX 回傳的內容太大，無法讀取。請稍後再試；持續發生請聯絡管理員。")
STILL_REJECTED = (502, "TDX 仍不接受這次存取，請稍後再試；持續發生請聯絡管理員。")

# token 快取：只在行程記憶體，不寫檔。key 是 (id, secret)：管理員換了金鑰就不沿用舊的 token
_cache: dict = {}
# asyncio.Lock 綁定建立時的事件迴圈；每個迴圈各用自己的鎖（測試與部署都可能有多個迴圈），快取本身是全行程共用
_locks: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock]" = weakref.WeakKeyDictionary()
_list_locks: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock]" = weakref.WeakKeyDictionary()

# 車站清單快取：只在行程記憶體。這份是高鐵車站，屬於公開資料，與是誰在看無關，所以可以全體共用一份。
# 只有「與使用者無關的公開資料」才能這樣快取；任何個人資料、公司資料，或結果會隨使用者身分、權限而不同的內容，
# 都不能放進行程共用的快取（A 員工讀到的會被 B 員工看見）。照抄這段時請先確認你的資料屬於前者。
# 目的：TDX 的呼叫額度是所有公司共用的，不能讓任何一位員工連按「重新整理」就把額度用光。
# key 也含金鑰：管理員換了金鑰，舊金鑰讀到的清單不沿用。失敗不快取。
_list_cache: dict = {}


class _Rejected(Exception):
    """資料端點回 401：token 無效或已過期。"""


def _now() -> float:
    return time.monotonic()


def _lock(registry=None) -> asyncio.Lock:
    registry = _locks if registry is None else registry
    loop = asyncio.get_running_loop()
    lock = registry.get(loop)
    if lock is None:
        lock = registry[loop] = asyncio.Lock()
    return lock


def _credentials() -> tuple[str, str] | None:
    """只讀自己宣告的兩個變數；去頭尾空白後任一為空 → 視為沒設定。"""
    cid = (os.environ.get("TDX_CLIENT_ID") or "").strip()
    secret = (os.environ.get("TDX_CLIENT_SECRET") or "").strip()
    return (cid, secret) if cid and secret else None


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=httpx.Timeout(IO_TIMEOUT), follow_redirects=False)


def _cached(key: tuple[str, str]) -> str | None:
    if _cache.get("key") == key and _now() < _cache.get("until", 0):
        return _cache["token"]
    return None


def _forget(token: str) -> None:
    """清掉快取，但只在快取的還是這顆 token 時：別的請求剛換到新的，不能被這邊誤清。"""
    if _cache.get("token") == token:
        _cache.clear()


def _fail(pair: tuple[int, str], why: str) -> HTTPException:
    log.error("tdx call failed: %s", why)  # 只記原因類別，不記網址、標頭、上游內容
    return HTTPException(*pair)


async def _send(client: httpx.AsyncClient, method: str, url: str, **kwargs) -> httpx.Response:
    try:
        resp = await read_limited(client, method, url, limit=MAX_BODY, **kwargs)  # 邊讀邊數，超過就中止
    except ResponseTooLarge:
        raise _fail(TOO_LARGE, "body too large") from None
    except httpx.TimeoutException:
        raise _fail(TIMEOUT, "timeout") from None
    except httpx.HTTPError as exc:  # 例外文字可能帶網址或標頭，只記類別
        raise _fail(UNAVAILABLE, type(exc).__name__) from None
    return resp


def _json(resp: httpx.Response):
    try:
        return resp.json()
    except ValueError:
        raise _fail(UNREADABLE, "reply is not JSON") from None


def _common_error(resp: httpx.Response, where: str) -> HTTPException:
    status = resp.status_code
    if status == 429:
        return _fail(RATE_LIMITED, f"{where} status=429")
    return _fail(UNAVAILABLE, f"{where} status={status}")  # 5xx、3xx（不跟隨）與其餘沒見過的狀態


async def _exchange(cid: str, secret: str) -> tuple[str, object]:
    """用 client_credentials 換 token；回 (token, expires_in 原值)。"""
    async with _client() as client:
        resp = await _send(
            client, "POST", TOKEN_URL,
            data={"grant_type": "client_credentials", "client_id": cid, "client_secret": secret},
        )
    status = resp.status_code
    if status == 401 or (status == 400 and _error_code(resp) == "invalid_client"):
        raise _fail((409, BAD_KEY), f"token status={status} (credentials rejected)")
    if not 200 <= status < 300:
        raise _common_error(resp, "token")
    data = _json(resp)
    token = data.get("access_token") if isinstance(data, dict) else None
    if not isinstance(token, str) or not _TOKEN_RE.fullmatch(token):
        raise _fail(UNREADABLE, "token reply has no usable access_token")
    return token, data.get("expires_in")


def _error_code(resp: httpx.Response):
    try:
        body = resp.json()
    except ValueError:
        return None
    return body.get("error") if isinstance(body, dict) else None


def _ttl(expires_in) -> float | None:
    """expires_in 缺少、不是數字（含布林、NaN）或到期前 60 秒已過 → None（不快取，也不報錯）。"""
    if isinstance(expires_in, bool) or not isinstance(expires_in, (int, float)) or not math.isfinite(expires_in):
        return None
    ttl = min(float(expires_in), MAX_TTL) - EARLY
    return ttl if ttl > 0 else None


async def get_token(cid: str, secret: str) -> str:
    """取 access token：快取有效就直接用；否則在鎖內換一次（同時多個請求只換一次，失敗不快取）。"""
    key = (cid, secret)
    token = _cached(key)
    if token:
        return token
    async with _lock():
        token = _cached(key)
        if token:
            return token
        token, expires_in = await _exchange(cid, secret)
        ttl = _ttl(expires_in)
        if ttl is not None:
            _cache.update(key=key, token=token, until=_now() + ttl)
        return token


def _clean(value, limit: int) -> str:
    if not isinstance(value, str):
        return ""
    text = "".join(ch for ch in value if unicodedata.category(ch) not in _BAD_CATEGORIES)
    return text.strip()[:limit]


def _shape(raw) -> dict | None:
    """TDX 的車站物件 → {id, name, address}；沒有 id 或中文站名的視為壞資料略過。"""
    if not isinstance(raw, dict):
        return None
    name_obj = raw.get("StationName")
    sid = _clean(raw.get("StationID"), ID_LIMIT + 1)
    name = _clean(name_obj.get("Zh_tw") if isinstance(name_obj, dict) else None, NAME_LIMIT)
    if not sid or len(sid) > ID_LIMIT or not name:
        return None
    return {"id": sid, "name": name, "address": _clean(raw.get("StationAddress"), ADDRESS_LIMIT)}


async def _read_stations(token: str) -> list[dict]:
    async with _client() as client:
        resp = await _send(
            client, "GET", STATION_URL,
            params={"$format": "JSON"}, headers={"Authorization": f"Bearer {token}"},
        )
    if resp.status_code == 401:
        raise _Rejected
    if not 200 <= resp.status_code < 300:
        raise _common_error(resp, "stations")
    data = _json(resp)
    if not isinstance(data, list):
        raise _fail(UNREADABLE, "stations reply is not an array")
    out: list[dict] = []
    for raw in data:
        station = _shape(raw)
        if station is not None:
            out.append(station)
            if len(out) >= MAX_STATIONS:
                break
    return out


async def _stations(cid: str, secret: str) -> list[dict]:
    token = await get_token(cid, secret)
    try:
        return await _read_stations(token)
    except _Rejected:
        pass
    _forget(token)  # token 可能提早失效：清掉重換一次，再被拒就回 502
    token = await get_token(cid, secret)
    try:
        return await _read_stations(token)
    except _Rejected:
        _forget(token)
        raise _fail(STILL_REJECTED, "stations status=401 after refresh") from None


def _listed(key: tuple[str, str]) -> list[dict] | None:
    if _list_cache.get("key") == key and _now() < _list_cache.get("until", 0):
        return _list_cache["stations"]
    return None


async def _station_list(cid: str, secret: str) -> list[dict]:
    """車站清單：快取有效就直接回；否則在鎖內讀一次（同時多個請求只打一次 TDX，失敗不快取）。"""
    key = (cid, secret)
    hit = _listed(key)
    if hit is not None:
        return hit
    async with _lock(_list_locks):
        hit = _listed(key)
        if hit is not None:
            return hit
        stations = await _stations(cid, secret)
        _list_cache.update(key=key, stations=stations, until=_now() + STATIONS_TTL)
        return stations


@router.get("/stations")
async def list_stations(request: Request):
    log_identity(request, "list_stations")
    creds = _credentials()
    if creds is None:
        # 沒設定是示範的正常起點：不發任何請求，畫面會說明要設定哪兩個變數
        return {"configured": False, "stations": []}
    try:
        async with asyncio.timeout(TOTAL_TIMEOUT):
            stations = await _station_list(*creds)
    except TimeoutError:
        raise _fail(TIMEOUT, "total time limit") from None
    return {"configured": True, "stations": stations}
