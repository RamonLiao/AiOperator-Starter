"""Google 表單：建立一份表單、加入題目、發布。三步，每步只送一次。

權限是 forms.body：能建立與編輯表單內容；表單建在使用者的雲端硬碟裡，所以連線寫 gdrive。
三步（forms.googleapis.com）：
  1. POST /v1/forms                      建立表單。API 這一步只收標題，題目放不進去
  2. POST /v1/forms/{id}:batchUpdate     一次加入全部題目（整批成功或整批失敗）
  3. POST /v1/forms/{id}:setPublishSettings  發布：以 API 建立的表單預設未發布，不發布就收不到回覆
建表單沒有去重機制，所以不自動重試：
- 第一步結果不確定（逾時、5xx、送出後斷線、讀不懂的回應）時，表單可能已建立，訊息要使用者先到雲端硬碟確認；
- 第二、三步失敗時表單一定已存在：不能回成功，也不能叫使用者重按建立（會多出空表單），改回「已建立，但…」並附編輯網址。
  這種回應一律用 502，且 detail 是物件：前端共用層對 504 不讀內容，用 504 的話編輯網址會在路上消失。
整個流程的總時限低於平台的 60 秒，後端才能先回帶說明的錯誤。表單標題、題目與選項不寫 log。
"""
import asyncio
import re
from urllib.parse import quote

from fastapi import HTTPException, Request

from .base import clean_text, json_body, log_identity, router
from .google_api import TIMEOUT, bad_reply, google_call, google_token

FORMS_URL = "https://forms.googleapis.com/v1/forms"
FORM_ID_RE = re.compile(r"[A-Za-z0-9_-]{1,200}")
EDIT_PREFIX = "https://docs.google.com/forms/d/"
RESPONDER_PREFIX = "https://docs.google.com/forms/"
RESPONDER_RE = re.compile(r"https://docs\.google\.com/forms/[^\s]{1,2000}")
PUBLISH_BODY = {
    "publishSettings": {"publishState": {"isPublished": True, "isAcceptingResponses": True}},
    "updateMask": "publishState",
}
# 一次最多三個請求，這是「整個流程」的總時限；比平台一般請求的 60 秒短很多
TOTAL_TIMEOUT = 45.0
TITLE_MAX = 200
OPTION_MAX = 100
QUESTIONS_MAX = 10
OPTIONS_MIN, OPTIONS_MAX = 2, 10
QUESTION_FIELDS = {"title", "type", "options"}

MAYBE_CREATED = "Google 沒有明確回應，這份表單可能已建立。請先到 Google 雲端硬碟確認有沒有，再決定要不要重新建立。"
NO_REPLY = "Google 沒有明確回應"
_UNSURE = "\0unsure"  # google_call 的 uncertain 標記：只在這裡比對，不會出現在回給前端的文字


def edit_url(form_id: str) -> str:
    return f"{EDIT_PREFIX}{quote(form_id, safe='')}/edit"


def check_question(raw, n: int) -> dict:
    if not isinstance(raw, dict):
        raise HTTPException(400, f"第 {n} 題的格式不正確。")
    if set(raw) - QUESTION_FIELDS:
        raise HTTPException(400, f"第 {n} 題只支援題目、題型與選項，不支援必填、配分等其他設定。")
    title = clean_text(raw.get("title"), f"第 {n} 題的題目", TITLE_MAX)
    if not title:
        raise HTTPException(400, f"請輸入第 {n} 題的題目。")
    kind = raw.get("type")
    if kind == "short":
        if raw.get("options") is not None:
            raise HTTPException(400, f"第 {n} 題是簡答題，不能有選項。")
        return {"title": title, "type": "short"}
    if kind != "choice":
        raise HTTPException(400, f"第 {n} 題的題型要是簡答（short）或單選（choice）。")
    options = raw.get("options")
    if not isinstance(options, list) or not OPTIONS_MIN <= len(options) <= OPTIONS_MAX:
        raise HTTPException(400, f"第 {n} 題是單選題，要有 {OPTIONS_MIN} 到 {OPTIONS_MAX} 個選項。")
    cleaned = [clean_text(o, f"第 {n} 題的選項", OPTION_MAX) for o in options]
    if not all(cleaned):
        raise HTTPException(400, f"第 {n} 題的選項不能是空白。")
    if len(set(cleaned)) != len(cleaned):
        raise HTTPException(400, f"第 {n} 題的選項不能重複。")
    return {"title": title, "type": "choice", "options": cleaned}


def question_item(q: dict, index: int) -> dict:
    question: dict = {"required": False}
    if q["type"] == "short":
        question["textQuestion"] = {"paragraph": False}
    else:
        question["choiceQuestion"] = {"type": "RADIO", "options": [{"value": o} for o in q["options"]]}
    return {"createItem": {"item": {"title": q["title"], "questionItem": {"question": question}}, "location": {"index": index}}}


def partial(stage: str, form_id: str, reason: str, unsure: bool) -> HTTPException:
    """第二、三步失敗：表單已經在使用者的雲端硬碟了。回 502＋物件 detail（message、reason、edit_url、stage、published）。"""
    reason = reason.rstrip("。")
    if stage == "items":
        what = "題目可能沒有加完" if unsure else "題目沒有加完"
        head = f"表單已建立，但{what}（{reason}）。請用編輯網址到 Google 表單檢查並補上題目，不要重按建立，免得多出另一份表單。"
    else:
        state = "可能尚未發布" if unsure else "尚未發布"
        head = f"表單已建立也加好題目，但{state}（{reason}）。請用編輯網址到 Google 表單確認，沒發布就按「發布」，不要重按建立，免得多出另一份表單。"
    return HTTPException(502, {"message": head, "reason": "partial", "edit_url": edit_url(form_id), "stage": stage, "published": False})


@router.post("/forms")
async def create_form(request: Request):
    log_identity(request, "create_form")  # 不記表單標題與題目
    token = google_token(request)
    body = await json_body(request, {"title", "questions"})
    title = clean_text(body.get("title"), "表單標題", TITLE_MAX)
    if not title:
        raise HTTPException(400, "請輸入表單標題。")
    raw_questions = body.get("questions")
    if not isinstance(raw_questions, list) or not 1 <= len(raw_questions) <= QUESTIONS_MAX:
        raise HTTPException(400, f"題目要有 1 到 {QUESTIONS_MAX} 題。")
    questions = [check_question(q, i) for i, q in enumerate(raw_questions, start=1)]

    stage = "create"
    form_id: str | None = None
    created: dict = {}
    try:
        async with asyncio.timeout(TOTAL_TIMEOUT):
            # documentTitle＝雲端硬碟裡的檔名，只能在建立時設；不帶就是「未命名表單」
            created = await google_call(
                token, "POST", FORMS_URL, uncertain=MAYBE_CREATED,
                json={"info": {"title": title, "documentTitle": title}},
            )
            raw_id = created.get("formId")
            if not isinstance(raw_id, str) or not FORM_ID_RE.fullmatch(raw_id):  # id 會放進後續網址，只收預期字元
                raise bad_reply(MAYBE_CREATED)
            form_id = raw_id
            base = f"{FORMS_URL}/{quote(form_id, safe='')}"
            stage = "items"
            await google_call(token, "POST", f"{base}:batchUpdate", uncertain=_UNSURE,
                              json={"requests": [question_item(q, i) for i, q in enumerate(questions)]})
            stage = "publish"
            await google_call(token, "POST", f"{base}:setPublishSettings", uncertain=_UNSURE, json=PUBLISH_BODY)
    except HTTPException as exc:
        if stage == "create":
            raise
        unsure = exc.detail == _UNSURE
        raise partial(stage, form_id, NO_REPLY if unsure else str(exc.detail), unsure) from None
    except TimeoutError:
        if stage == "create":
            raise HTTPException(TIMEOUT[0], MAYBE_CREATED) from None
        raise partial(stage, form_id, NO_REPLY, True) from None

    responder = created.get("responderUri")
    if not isinstance(responder, str) or not RESPONDER_RE.fullmatch(responder):
        responder = f"{RESPONDER_PREFIX}d/{quote(form_id, safe='')}/viewform"  # Google 沒給（或給了怪網址）時的備援
    return {"edit_url": edit_url(form_id), "responder_url": responder, "published": True}
