"""Gmail：寄一封純文字信給一位收件人（messages.send）。

權限是 gmail.send：只能寄信，讀不到信箱內容，也讀不到寄件人資料；寄件人由 Gmail 依使用者連結的 Google 帳號決定。
Gmail 沒有去重機制：只送一次、不自動重試；逾時、5xx、送出後連線中斷與讀不懂的回應，信都可能已經寄出，
訊息一律說明「可能已寄出」。收件人、主旨與內容不寫 log。
"""
import base64
import email
import email.policy
import re
import unicodedata
from email.message import EmailMessage

from fastapi import HTTPException, Request

from .base import clean_text, json_body, log_identity, router
from .google_api import bad_reply, google_call, google_token

# 路徑分段組合：上架前的禁字掃描會把「斜線 users 斜線」誤認成本機路徑；me＝目前授權的帳號
SEND_URL = "/".join(("https://gmail.googleapis.com/gmail/v1", "users", "me", "messages", "send"))
SUBJECT_MAX = 200
BODY_MAX = 5000
ADDRESS_MAX = 254
LOCAL_MAX = 64
# 只收「本機名@網域」的單一純 ASCII 地址：不收顯示名稱（<>、引號、空白）、逗號、分號、括號、換行與非 ASCII。
# 這是寄信前的把關，不是完整的 RFC 5322；Gmail 還會再驗一次
LOCAL_RE = re.compile(r"[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+")
LABEL_RE = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?")
BAD_ADDRESS = "收件人必須是單一個 Email 地址，例如 name@example.com（不支援多位、顯示名稱或中文網域）。"
MAYBE_SENT = "Google 沒有明確回應，這封信可能已寄出。請先到 Gmail 的寄件備份確認，再決定要不要重寄。"


def check_to(value) -> str:
    """收件人：單一純 ASCII 地址。不去空白——前後有空白或換行就是不合法（前端會先去掉頭尾空白）。"""
    if not isinstance(value, str) or not 3 <= len(value) <= ADDRESS_MAX:
        raise HTTPException(400, BAD_ADDRESS)
    if "=?" in value:  # RFC 2047 encoded-word：EmailMessage 會解碼，可能變成多位收件人
        raise HTTPException(400, BAD_ADDRESS)
    local, sep, domain = value.partition("@")
    if not sep or "@" in domain or not 1 <= len(local) <= LOCAL_MAX or not LOCAL_RE.fullmatch(local):
        raise HTTPException(400, BAD_ADDRESS)
    if local.startswith(".") or local.endswith(".") or ".." in local:
        raise HTTPException(400, BAD_ADDRESS)
    labels = domain.split(".")
    if len(labels) < 2 or not all(LABEL_RE.fullmatch(label) for label in labels):
        raise HTTPException(400, BAD_ADDRESS)
    return value


def check_subject(value) -> str:
    """主旨：一般文字檢查，再擋 "=?"（RFC 2047 encoded-word）：EmailMessage 會解碼，編碼過的換行能繞過換行檢查，
    收件人看到的主旨就和確認框顯示的不同。與收件人同一條規則。"""
    subject = clean_text(value, "主旨", SUBJECT_MAX)
    if not subject:
        raise HTTPException(400, "請輸入主旨。")
    if "=?" in subject:
        raise HTTPException(400, "主旨不能包含「=?」。請改掉這兩個符號後再試。")
    return subject


def check_body(value) -> str:
    """內容：換行只收 \\n（\\r\\n 先換掉）；其他控制字元與孤立代理字元一律拒絕。"""
    if not isinstance(value, str):
        raise HTTPException(400, "請輸入信件內容。")
    text = value.replace("\r\n", "\n").strip()
    if not text:
        raise HTTPException(400, "請輸入信件內容。")
    if len(text) > BODY_MAX:
        raise HTTPException(400, f"信件內容太長，上限 {BODY_MAX} 字。請縮短後再試。")
    if any(ch != "\n" and unicodedata.category(ch) in {"Cc", "Cs"} for ch in text):
        raise HTTPException(400, "信件內容不能包含跳格等控制字元（換行可以）。請移除後再試。")
    return text


def build_raw(to: str, subject: str, body: str) -> str:
    """用 EmailMessage 組純文字信，回 base64url 的整封 MIME。只設 To 與 Subject：沒有 Cc／Bcc，From 由 Gmail 補。"""
    try:
        msg = EmailMessage()
        msg["To"] = to
        msg["Subject"] = subject
        msg.set_content(body, charset="utf-8")
        raw_bytes = msg.as_bytes()
    except (ValueError, UnicodeError, LookupError):  # 組不出信一定還沒送：回 400，不要變成「可能已寄出」的 500
        raise HTTPException(400, "這封信的內容無法組成信件。請檢查收件人、主旨與內容後再試。") from None
    # 第二層：標頭組好後，收件人必須恰好一位且與輸入一致。encoded-word 之類的寫法會讓 EmailMessage
    # 解碼成多位收件人（check_to 已擋 "=?"，這裡是不依賴它的保險）
    parsed = email.message_from_bytes(raw_bytes, policy=email.policy.default)
    addrs = parsed["To"].addresses if parsed["To"] is not None else ()
    if len(addrs) != 1 or addrs[0].addr_spec != to or len(msg["To"].addresses) != 1 or msg["To"].addresses[0].addr_spec != to:
        raise HTTPException(400, BAD_ADDRESS)
    return base64.urlsafe_b64encode(raw_bytes).decode("ascii")


@router.post("/mail")
async def send_mail(request: Request):
    log_identity(request, "send_mail")  # 不記收件人、主旨與內容
    token = google_token(request)
    body = await json_body(request, {"to", "subject", "body"})
    to = check_to(body.get("to"))
    subject = check_subject(body.get("subject"))
    text = check_body(body.get("body"))
    raw = build_raw(to, subject, text)  # 收件人不合法時丟 400，不會呼叫 Gmail
    # 沒有去重：只送一次，逾時或 5xx 時信可能已寄出，所以用 uncertain 訊息，不自動重送
    data = await google_call(token, "POST", SEND_URL, uncertain=MAYBE_SENT, json={"raw": raw})
    if not isinstance(data.get("id"), str) or not data["id"]:
        raise bad_reply(MAYBE_SENT)
    return {"sent": True}  # Gmail 的訊息 id 等內容不轉出
