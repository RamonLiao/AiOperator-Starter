"""LINE：查官方帳號名稱與本月則數、對單一使用者推播一則文字（Messaging API）。

權杖（LINE channel access token）由平台放在請求標頭 X-Aip-Conn-line，每次請求從標頭取，只在這裡組成 Authorization：
不存、不放模組變數或快取、不交給背景工作，也不 log、不回給前端。它可能是短效權杖，換一個就不能再用舊的。
用哪個官方帳號由平台決定（員工有個人的就用個人的，沒有才用公司的），而且是在送出那一刻才決定。
所以推播前先用同一個權杖查一次官方帳號 ID，跟畫面上使用者確認過的 basic_id 完全相同才送；不同就不送（409 account_changed）。
LINE 回的內容不轉出，一律對應成固定的中文；收件人、內容與 retry key 不寫 log。
"""
import asyncio
import logging
import re
import unicodedata

import httpx
from fastapi import HTTPException, Request

from .base import ResponseTooLarge, json_body, log_identity, read_limited, router

log = logging.getLogger("platform_demo")

# 主機固定，權杖只會送到這裡；不跟隨轉址（見 _client）
API = "https://api.line.me"
INFO_PATH = "/v2/bot/info"
QUOTA_PATH = "/v2/bot/message/quota"
CONSUMPTION_PATH = "/v2/bot/message/quota/consumption"
PUSH_PATH = "/v2/bot/message/push"

# 單次請求最多 10 秒（連線 5 秒）；整個流程共用 TOTAL_TIMEOUT（/line/bot 要打 3 次 LINE、/line/push 要打 2 次，不是每次各算），
# 都遠低於平台一般請求的 60 秒，後端才能先回帶說明的錯誤。不自動重試。
CONNECT_TIMEOUT = 5.0
IO_TIMEOUT = 10.0
TOTAL_TIMEOUT = 20.0

# 單次回應上限（解壓後）。LINE 的回應都很小；邊讀邊數，超過就中止
MAX_BODY = 1_000_000
TOO_LARGE = (502, "LINE 回傳的內容太大，無法讀取。請稍後再試。")

TEXT_MAX = 500
BASIC_ID_MAX = 64
# 只收單一使用者 ID（U 開頭、32 位小寫十六進位）；群組（C）、聊天室（R）與群發都不收
USER_ID_RE = re.compile(r"U[0-9a-f]{32}")
RETRY_KEY_RE = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
# access token 只會是可見 ASCII；空的、含空白換行或非 ASCII 的都不可能有效（也避免 httpx 組標頭時丟出 500）
_TOKEN_RE = re.compile(r"[\x21-\x7e]{1,4096}")

# 沒連結與授權失效都是 409（平台全站約定 /v1/* 的 401 是「登入過期」，LINE 授權失效不能佔用它），靠訊息區分
NEED_CONNECT = "請先連結 LINE"
EXPIRED = (409, "LINE 連線已失效，請重新連結")
FORBIDDEN = (403, "LINE 拒絕這次操作，請確認官方帳號的權限設定。")
RATE_LIMITED = (429, "傳送太頻繁，或本月的訊息則數已用完，請稍後再試。")
BAD_PUSH = (400, "LINE 拒絕這則訊息，請確認收件人 ID 與內容。")
UNAVAILABLE = (502, "LINE 服務暫時無法使用，請稍後再試。")
TIMEOUT = (504, "LINE 回應逾時，請稍後再試。")
# 推播結果不確定（逾時、5xx、送出後連線中斷、讀不懂的回應）：訊息可能已送出。
# 「重按不會重複」只在前端沿用同一個 retry key 時成立（LINE 的 retry key 第一次使用起 24 小時有效；
# 沒重新整理頁面、收件人與內容沒改過、官方帳號沒換），所以限定這個前提
NO_DUPLICATE = "24 小時內、沒有重新整理頁面、收件人與內容沒改過、官方帳號沒換時，重按同一個按鈕不會重複傳送"
MAYBE_SENT = f"LINE 沒有明確回應，這則訊息可能已送出。請先向收件人確認；{NO_DUPLICATE}。"
PUSH_TIMEOUT = (504, MAYBE_SENT)
PUSH_UNSURE = (502, MAYBE_SENT)
# 推播前的官方帳號核對：這一步失敗時推播請求還沒發出，一定沒送出，可以明說。
# 前端共用層對 504 一律不讀內容、看不到 reason，所以逾時改回 502（訊息仍說逾時）
NOT_SENT = "　這次沒有傳送。"
RATE_LIMITED_LOOKUP = "查詢官方帳號時 LINE 回報傳送太頻繁，請稍後再試。"
ACCOUNT_CHANGED = "這個 LINE 官方帳號已經換了（和畫面上顯示的不同），這次沒有傳送。請核對新的官方帳號後再傳。"
_BY_STATUS = {401: EXPIRED, 403: FORBIDDEN, 429: RATE_LIMITED}


def _token(request: Request) -> str:
    """取出 LINE 權杖；缺少或格式不合 → 409「請先連結 LINE」。
    平常平台在沒連結時就不會轉送請求；這裡再守一次，直接打後端也不會用空權杖呼叫 LINE。"""
    token = request.headers.get("X-Aip-Conn-line", "").strip()
    if not _TOKEN_RE.fullmatch(token):
        raise HTTPException(409, NEED_CONNECT)
    return token


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=httpx.Timeout(IO_TIMEOUT, connect=CONNECT_TIMEOUT), follow_redirects=False)


async def _call(client: httpx.AsyncClient, token: str, method: str, path: str, *, push: bool = False, **kwargs) -> dict | None:
    """呼叫一次 LINE，回 JSON 物件；失敗丟 HTTPException（中文，不含權杖與 LINE 原文）。
    push=True 時：LINE 回 409（同一個 retry key 已收過）代表第一次其實送成功了，回 None；結果不確定的情況用 MAYBE_SENT。"""
    headers = {**kwargs.pop("headers", {}), "Authorization": f"Bearer {token}"}
    unsure = PUSH_UNSURE if push else UNAVAILABLE

    def refused(status_message: tuple[int, str]) -> HTTPException:
        """推播確定沒送出（連線沒建立、3xx、其他確定拒絕的 4xx）：明說，並帶 reason 讓前端不補「可能已送出」。"""
        status, message = status_message
        return HTTPException(status, {"message": message + NOT_SENT, "reason": "not_written"} if push else message)

    try:
        resp = await read_limited(client, method, API + path, limit=MAX_BODY, headers=headers, **kwargs)
    except ResponseTooLarge:
        # 讀取類：內容太大，沒有副作用。推播請求已送出，只是讀不到結果，訊息可能已送出
        log.error("line call failed: reply too large")
        raise HTTPException(*(PUSH_UNSURE if push else TOO_LARGE)) from None
    except httpx.ConnectTimeout:  # 必須在 TimeoutException 之前：連線沒建立，推播一定沒送出
        log.error("line call failed: connect timeout")
        raise (refused((502, TIMEOUT[1])) if push else HTTPException(*TIMEOUT)) from None
    except httpx.TimeoutException:
        log.error("line call failed: timeout")
        raise HTTPException(*(PUSH_TIMEOUT if push else TIMEOUT)) from None
    except httpx.ConnectError:
        log.error("line call failed: connect")
        raise refused(UNAVAILABLE) from None
    except httpx.HTTPError as exc:  # 例外文字可能帶網址或標頭，只記類別
        log.error("line call failed: %s", type(exc).__name__)
        raise HTTPException(*unsure) from None
    status = resp.status_code
    if push and status == 409:
        return None
    if status in _BY_STATUS:
        log.error("line call failed: status=%s", status)
        raise HTTPException(*_BY_STATUS[status])
    if push and status == 400:
        log.error("line call failed: status=%s", status)
        raise HTTPException(*BAD_PUSH)
    if status >= 500:  # LINE 可能已處理（推播時結果不確定）
        log.error("line call failed: status=%s", status)
        raise HTTPException(*unsure)
    if not 200 <= status < 300:  # 其餘 4xx 與 3xx（不跟隨轉址）：一定沒送出
        log.error("line call failed: status=%s", status)
        raise refused(UNAVAILABLE)
    try:
        data = resp.json()
    except ValueError:
        data = None
    if not isinstance(data, dict):
        log.error("line call failed: reply is not a JSON object")
        raise HTTPException(*unsure)
    return data


def _count(value) -> int | None:
    """非負整數（bool 不算）；其他回 None。"""
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else None


def _check_to(value) -> str:
    if not isinstance(value, str) or not USER_ID_RE.fullmatch(value):
        raise HTTPException(400, "收件人必須是 LINE 使用者 ID（U 開頭，共 33 個字元），不支援群組或多人。")
    return value


def _check_text(value) -> str:
    """內容：換行只收 \\n（\\r\\n 先換掉）；其他控制字元與孤立代理字元一律拒絕（後者送出時編不成 UTF-8，會變 500）。"""
    if not isinstance(value, str):
        raise HTTPException(400, "請輸入要傳送的內容。")
    text = value.replace("\r\n", "\n").strip()
    if not text:
        raise HTTPException(400, "請輸入要傳送的內容。")
    if len(text) > TEXT_MAX:
        raise HTTPException(400, f"內容最多 {TEXT_MAX} 個字，請縮短後再試。")
    if any(ch != "\n" and unicodedata.category(ch) in {"Cc", "Cs"} for ch in text):
        raise HTTPException(400, "內容不能包含跳格等控制字元（換行可以），請移除後再試。")
    return text


def _check_basic_id(value) -> str:
    """畫面上使用者確認過的官方帳號 ID：非空字串、最多 64 字、不含空白與控制字元（不去空白，要跟 LINE 回的完全相同）。"""
    if (
        not isinstance(value, str)
        or not 0 < len(value) <= BASIC_ID_MAX
        or any(ch.isspace() or unicodedata.category(ch)[0] in {"C", "Z"} for ch in value)
    ):
        raise HTTPException(400, "送出的內容格式不正確。請重新整理頁面後再試一次。")
    return value


def _not_sent(exc: HTTPException) -> HTTPException:
    """把核對官方帳號時的失敗轉成「確定沒送出」。401（連線失效）維持原樣：訊息已要求重新連結，本來就沒送出。"""
    if exc.status_code == EXPIRED[0]:
        return exc
    status, message = exc.status_code, str(exc.detail)
    if status == RATE_LIMITED[0]:
        message = RATE_LIMITED_LOOKUP  # 原訊息會說「本月的訊息則數已用完」，但這時還沒推播，不能這樣說
    if status == 504:
        status = 502
    return HTTPException(status, {"message": message + NOT_SENT, "reason": "not_written"})


async def _current_basic_id(client: httpx.AsyncClient, token: str) -> str:
    """用這次請求的權杖查現在的官方帳號 ID；任何失敗都表示還沒推播。"""
    try:
        info = await _call(client, token, "GET", INFO_PATH)
        basic_id = info.get("basicId")
        if not isinstance(basic_id, str):
            log.error("line push failed: unexpected info shape")
            raise HTTPException(*UNAVAILABLE)
    except HTTPException as exc:
        raise _not_sent(exc) from None
    return basic_id


def _check_retry_key(value) -> str:
    if not isinstance(value, str) or not RETRY_KEY_RE.fullmatch(value):
        raise HTTPException(400, "送出的內容格式不正確。請重新整理頁面後再試一次。")
    return value


@router.get("/line/bot")
async def line_bot(request: Request):
    log_identity(request, "line_bot")
    token = _token(request)
    try:
        async with asyncio.timeout(TOTAL_TIMEOUT):
            async with _client() as client:
                info = await _call(client, token, "GET", INFO_PATH)
                quota = await _call(client, token, "GET", QUOTA_PATH)
                used = await _call(client, token, "GET", CONSUMPTION_PATH)
    except TimeoutError:
        log.error("line bot failed: total timeout")
        raise HTTPException(*TIMEOUT) from None
    name, basic_id = info.get("displayName"), info.get("basicId")
    total = _count(used.get("totalUsage"))
    if not isinstance(name, str) or not isinstance(basic_id, str) or total is None:
        log.error("line bot failed: unexpected info or consumption shape")
        raise HTTPException(*UNAVAILABLE)
    if quota.get("type") == "none":
        limit = None  # 沒有上限
    elif quota.get("type") == "limited" and _count(quota.get("value")) is not None:
        limit = quota["value"]
    else:
        log.error("line bot failed: unexpected quota shape")
        raise HTTPException(*UNAVAILABLE)
    return {"name": name, "basic_id": basic_id, "quota": limit, "used": total}


@router.post("/line/push")
async def line_push(request: Request):
    log_identity(request, "line_push")  # 不記收件人、內容與 retry key
    token = _token(request)
    body = await json_body(request, {"to", "text", "retry_key", "basic_id"})
    to = _check_to(body.get("to"))
    text = _check_text(body.get("text"))
    retry_key = _check_retry_key(body.get("retry_key"))
    basic_id = _check_basic_id(body.get("basic_id"))
    payload = {"to": to, "messages": [{"type": "text", "text": text}]}
    started = False  # 推播請求是否已經開始發出：總時限到時靠它決定能不能說「沒有傳送」
    try:
        async with asyncio.timeout(TOTAL_TIMEOUT):
            async with _client() as client:
                if await _current_basic_id(client, token) != basic_id:
                    log.error("line push refused: account changed")  # 不記新舊帳號
                    raise HTTPException(409, {"message": ACCOUNT_CHANGED, "reason": "account_changed"})
                # 只送一次、不自動重試；retry key 由前端產生並沿用，LINE 以它去重
                started = True
                await _call(client, token, "POST", PUSH_PATH, push=True, headers={"X-Line-Retry-Key": retry_key}, json=payload)
    except TimeoutError:
        log.error("line push failed: total timeout")
        if not started:
            raise _not_sent(HTTPException(*TIMEOUT)) from None
        raise HTTPException(*PUSH_TIMEOUT) from None
    return {"accepted": True}
