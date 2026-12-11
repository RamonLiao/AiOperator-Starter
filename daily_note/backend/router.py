"""每日工作記事：四支 API。身分標頭只用來記 log，資料範圍由 KV token 決定。"""
import logging
import re

from fastapi import APIRouter, HTTPException, Request

from .kv import KV, KVError
from .summary import CapError, summarize

log = logging.getLogger("daily_note")
router = APIRouter()

DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
PREFIX = "note:"

# KV 錯誤碼 → (HTTP 狀態, 給使用者看的原因與下一步)
KV_ERRORS = {
    "bad_key": (400, "日期格式不正確，無法儲存。請改用 YYYY-MM-DD，例如 2026-12-06。"),
    "bad_json": (400, "這份內容的格式無法儲存。請重新整理頁面後再儲存一次。"),
    "invalid_token": (401, "登入狀態已過期。請重新整理頁面後再操作一次。"),
    "too_many_keys": (409, "記事的天數已達儲存上限，無法新增日期。請改寫既有日期的內容，或聯絡管理員處理。"),
    "value_too_large": (413, "這天的內容太長，無法儲存。請刪減內容後再儲存。"),
    "platform_error": (503, "儲存服務暫時無法使用。請稍後再試。"),
}


# 平台能力（cap）錯誤 → (HTTP 狀態, 給使用者看的原因與下一步)。
# 回非 2xx 時項目費不收；cap 層在上游之前擋下的錯誤（402／429／503）也沒有平台能力費用，所以寫「不會扣點」。
# 504 可能是上游已被呼叫後逾時，平台照單次上限估價收取，所以只說「可能已扣少量點數」。
CAP_ERRORS = {
    "insufficient_points": (402, "點數不足，無法整理摘要，這次不會扣點。請先儲值後再試。"),
    "request_limit": (402, "這次整理的費用已達單次上限，這次不會扣點。請縮短記事內容後再試。"),
    "daily_limit": (402, "今天的平台用量已達每日上限，這次不會扣點。請明天再試，或聯絡管理員。"),
    "call_limit": (429, "這次整理的呼叫次數已用完，這次不會扣點。請稍後再試。"),
    "busy": (429, "目前同時整理的人太多，這次不會扣點。請稍後再試。"),
    "timeout": (504, "整理摘要逾時，這次可能已扣少量點數。請稍後再試。"),
    "unavailable": (503, "摘要服務暫時無法使用，這次不會扣點。請稍後再試。"),
    "no_result": (502, "摘要服務回應異常，這次可能已扣少量點數。請稍後再試。"),
    "input_too_long": (400, "這天的內容太長，無法整理摘要，這次不會扣點。請刪減內容後再試。"),
}


# 確定在呼叫上游之前就被平台擋下的錯誤碼（驗證、請求狀態、請求內容）：沒有能力費用，可以說不會扣點
CAP_PRE_UPSTREAM = {
    "invalid_token", "forbidden_source", "body_too_large", "invalid_body", "request_closed", "model_not_allowed",
}


def _cap_http_error(exc: CapError) -> HTTPException:
    if exc.code in CAP_ERRORS:
        return HTTPException(*CAP_ERRORS[exc.code])
    if exc.code in CAP_PRE_UPSTREAM:
        return HTTPException(502, "摘要服務暫時無法使用，這次不會扣點。請稍後再試。")
    # 其餘（平台 500、上游失敗、沒見過的錯誤碼）無法確定有沒有發生費用，不承諾不扣
    return HTTPException(502, "摘要服務暫時無法使用，這次可能已扣少量點數。請稍後再試。")


def _kv_http_error(exc: KVError) -> HTTPException:
    status, detail = KV_ERRORS.get(
        exc.code, (502, "儲存服務回應異常。請稍後再試，持續發生請聯絡管理員。")
    )
    return HTTPException(status, detail)


def _log_identity(request: Request, action: str) -> None:
    log.info(
        "%s mid=%s staffid=%s request_id=%s",
        action,
        request.headers.get("X-Aip-Mid"),
        request.headers.get("X-Aip-Staffid"),
        request.headers.get("X-Aip-Request-Id"),
    )


async def _json_body(request: Request) -> dict:
    try:
        body = await request.json()
    except ValueError:
        body = None
    if not isinstance(body, dict):
        raise HTTPException(400, "送出的內容格式不正確。請重新整理頁面後再試一次。")
    return body


def _check_day(day) -> str:
    if not isinstance(day, str) or not DAY_RE.match(day):
        raise HTTPException(400, "日期格式不正確。請改用 YYYY-MM-DD，例如 2026-12-06。")
    return day


@router.get("/notes")
async def list_notes(request: Request):
    _log_identity(request, "list_notes")
    try:
        keys = await KV(request).keys(PREFIX)
    except KVError as exc:
        raise _kv_http_error(exc) from None
    return {"days": [k[len(PREFIX):] for k in keys]}


@router.get("/note")
async def get_note(request: Request, day: str | None = None):
    _log_identity(request, "get_note")
    day = _check_day(day)
    try:
        text = await KV(request).get(PREFIX + day)
    except KVError as exc:
        raise _kv_http_error(exc) from None
    return {"text": text if isinstance(text, str) else ""}


@router.put("/note")
async def save_note(request: Request):
    _log_identity(request, "save_note")
    body = await _json_body(request)
    day = _check_day(body.get("day"))
    text = body.get("text")
    if not isinstance(text, str) or not text.strip():
        raise HTTPException(400, "內容是空的。請先寫下今天的重點再儲存。")
    try:
        await KV(request).put(PREFIX + day, text)
    except KVError as exc:
        raise _kv_http_error(exc) from None
    return {"ok": True}


@router.post("/summary")
async def make_summary(request: Request):
    _log_identity(request, "make_summary")
    body = await _json_body(request)
    day = _check_day(body.get("day"))
    try:
        text = await KV(request).get(PREFIX + day)
    except KVError as exc:
        raise _kv_http_error(exc) from None
    if not isinstance(text, str) or not text:
        raise HTTPException(404, "這一天還沒有記事。請先在步驟一儲存內容，再整理摘要。")
    try:
        summary = await summarize(request, text)
    except CapError as exc:
        log.error("summarize failed: cap status=%s code=%s", exc.status, exc.code)
        raise _cap_http_error(exc) from None
    except Exception as exc:  # 例外文字只進 log，不回給使用者
        log.error("summarize failed: %s", type(exc).__name__)
        raise HTTPException(502, "摘要服務暫時無法使用，這次可能已扣少量點數。請稍後再試。") from None
    return {"summary": summary}
