"""平台能力（search／places／fetch／llm／ocr）的共用呼叫：POST ${AIP_CALLBACK_URL}/cap/<能力>，帶這次請求的回呼 token。

不自帶金鑰。失敗一律丟 HTTPException，訊息是中文、不含錯誤代碼、不轉出上游原文。
「會不會扣點」的說明只在這一個檔案判斷：
- 確定在呼叫上游之前就被平台或我們自己擋下的錯誤 → 說「這次不會扣點」。
- 上游可能已被呼叫的錯誤（逾時、讀取中斷、上游失敗、沒見過的代碼）→ 只說「可能已扣少量點數」，不承諾。
- 例外 fetch：能力費為 0、項目費只在回 2xx 時收，所以任何錯誤都說「不會扣點」（依能力種類在 _fail 一處決定）。
"""
import logging

import httpx
from fastapi import HTTPException, Request

from .base import callback

log = logging.getLogger("platform_demo")

LABELS = {"search": "網頁搜尋", "places": "地點搜尋", "fetch": "網頁抓取", "llm": "文字生成", "ocr": "圖片文字辨識"}

NO_CHARGE = "這次不會扣點"
MAYBE_CHARGED = "這次可能已扣少量點數"

RELOGIN = "登入狀態已過期，請重新整理頁面後再操作一次。"

# 平台錯誤代碼 → (對外狀態, 原因, 是否確定沒有扣點, 下一步)
_KNOWN = {
    "insufficient_points": (402, "點數不足", True, "請先儲值後再試。"),
    "request_limit": (402, "這次的平台用量已達單次上限", True, "請縮短內容後再試。"),
    "daily_limit": (402, "今天的平台用量已達每日上限", True, "請明天再試，或聯絡管理員。"),
    "call_limit": (429, "這次的呼叫次數已用完", True, "請稍後再試。"),
    "busy": (429, "目前同時使用的人太多", True, "請稍後再試。"),
    "blocked_target": (400, "這個網址不能抓取（內網位址、非標準埠，或轉址到這些位址）", True, "請改用公開網站的 http 或 https 網址。"),
    "input_too_long": (400, "輸入的內容太長", True, "請刪減內容後再試。"),
    "bad_image": (400, "這張圖片無法辨識", True, "請改用清楚的 JPEG 或 PNG 圖片，或裁切後再試。"),
    "image_too_large": (400, "這張圖片太大", True, "請裁切圖片後再試。"),
    "url_not_allowed": (403, "這個網址不能抓取", True, "請直接貼上要讀的完整網址（http 或 https 開頭），或先用搜尋找到它。"),
    "personal_data_in_query": (400, "要查詢的內容含有 Email、手機號碼或身分證字號", True, "請拿掉這些個人資料後再試。"),
    "unavailable": (503, "服務暫時無法使用", True, "請稍後再試。"),
    "timeout": (504, "回應逾時", False, "請稍後再試。"),
    "upstream": (502, "服務暫時無法使用", False, "請稍後再試。"),
    "no_result": (502, "服務回應異常", False, "請稍後再試。"),
}

# 確定在呼叫上游之前就被擋下的其餘代碼（驗證、請求狀態、請求內容）：沒有能力費用
_PRE_UPSTREAM = {"forbidden_source", "body_too_large", "invalid_body", "request_closed", "model_not_allowed",
                 "model_unsupported", "model_retired"}


def _fail(kind: str, code: str) -> HTTPException:
    if code == "invalid_token":
        return HTTPException(503, RELOGIN)
    label = LABELS[kind]
    if code in _KNOWN:
        status, reason, sure, step = _KNOWN[code]
    elif code in _PRE_UPSTREAM:
        status, reason, sure, step = 502, "服務暫時無法使用", True, "請稍後再試。"
    else:
        # 平台 500、沒見過的代碼：無法確定有沒有發生費用，不承諾不扣
        status, reason, sure, step = 502, "服務暫時無法使用", False, "請稍後再試。"
    if kind == "fetch":
        # fetch 能力費為 0，項目費只在後端回 2xx 時收：後端回任何錯誤都一定沒扣
        sure = True
    # 「這個網址不能抓取」「這張圖片…」本身已是完整主詞；其餘冠上能力名稱
    subject = "" if code in {"url_not_allowed", "personal_data_in_query", "blocked_target", "bad_image", "image_too_large", "input_too_long", "insufficient_points", "request_limit", "daily_limit", "call_limit", "busy"} else label
    return HTTPException(status, f"{subject}{reason}，{NO_CHARGE if sure else MAYBE_CHARGED}。{step}")


def malformed(kind: str) -> HTTPException:
    """平台回 200 但缺欄位或型別不對：能力費可能已發生。各能力檔讀不出結果時用它。"""
    return _fail(kind, "no_result")


async def cap(request: Request, kind: str, body: dict, timeout: float) -> dict:
    if kind not in LABELS:
        raise ValueError("不認得的平台能力：" + kind)
    base, headers = callback(request)
    try:
        # 呼叫端逾時要比平台代理的上限短（有 cap_est_usd 的端點 150 秒、沒有的 60 秒），才能先回帶說明的錯誤
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.post(f"{base}/cap/{kind}", json=body, headers=headers)
    except httpx.TimeoutException:
        log.error("cap %s failed: timeout", kind)
        raise _fail(kind, "timeout") from None
    except httpx.ConnectError:
        # 連線沒建立＝請求沒送出，沒有費用
        log.error("cap %s failed: connect", kind)
        raise _fail(kind, "unavailable") from None
    except httpx.HTTPError as exc:
        log.error("cap %s failed: %s", kind, type(exc).__name__)
        raise _fail(kind, "upstream") from None
    if resp.status_code != 200:
        try:
            code = str(resp.json().get("error", "unknown"))
        except (ValueError, AttributeError):
            code = "unknown"
        log.error("cap %s failed: status=%s code=%s", kind, resp.status_code, code)
        raise _fail(kind, code)
    try:
        data = resp.json()
    except ValueError:
        data = None
    if not isinstance(data, dict):
        log.error("cap %s failed: bad reply", kind)
        raise malformed(kind)
    return data
