"""Google 日曆：在使用者的主要日曆新增一個行程、列出接下來的 10 個行程、用行程代號查一個行程。

權限是 calendar.events：只能讀寫行程，不能管理日曆本身。
去重靠 Google 的「自訂行程 id」：前端每份內容產生一個 id，重送沿用；Google 回 409（id 已存在）時，再用同一個 id 查 events.get：id 已存在不代表行程還在——已刪除的行程 status 是 cancelled，
只有 status 不是 cancelled 才視為上次其實建好了；cancelled 回明確錯誤，前端換新的 id 讓使用者再按一次。
新增清單只列「現在之後」的 10 筆，剛建的行程可能不在裡面，所以建立成功直接回該行程，結果不確定時用 GET /event 以 id 查。
時區固定 Asia/Taipei（台灣沒有日光節約，固定 +08:00），不依賴系統時區。不邀請任何人、不寄通知。行程標題不寫 log。
"""
import datetime
import re
from urllib.parse import quote

from fastapi import HTTPException, Request

from .base import clean_text, json_body, log_identity, router
from .google_api import Accepted, bad_reply, google_call, google_token

EVENTS_URL = "https://www.googleapis.com/calendar/v3/calendars/primary/events"
TIME_ZONE = "Asia/Taipei"
TAIPEI = datetime.timezone(datetime.timedelta(hours=8))
LIST_LIMIT = 10
TITLE_MAX = 200
NO_TITLE = "（沒有標題）"
DATE_RE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")
TIME_RE = re.compile(r"([01][0-9]|2[0-3]):[0-5][0-9]")
# Google 對自訂行程 id 的規定：base32hex 字元（a–v、0–9），長度 5–1024
EVENT_ID_RE = re.compile(r"[a-v0-9]{5,1024}")
LINK_PREFIX = "https://www.google.com/calendar/"
LINK_LIMIT = 2048
CANCELLED = "已被刪除，沒有建立新的行程。已換成新的行程代號，請再按一次「新增行程」。"
UNSURE_AFTER_409 = "無法確定這個行程有沒有建立：Google 說這個行程代號已存在，但查詢它的狀態失敗。這個行程可能已建立，請先按「確認有沒有建立」，不要直接重送。"
MAYBE_CREATED = "Google 沒有明確回應，這個行程可能已建立。請先按「確認有沒有建立」；沒有重新整理頁面、內容也沒改過時，用同一份內容再送一次不會重複建立。"


def check_date(value) -> str:
    msg = "日期要寫成 YYYY-MM-DD，而且要是真的有這一天，例如 2026-12-14。"
    if not isinstance(value, str) or not DATE_RE.fullmatch(value):
        raise HTTPException(400, msg)
    try:
        datetime.date.fromisoformat(value)
    except ValueError:
        raise HTTPException(400, msg) from None
    return value


def check_time(value, label: str) -> str:
    if not isinstance(value, str) or not TIME_RE.fullmatch(value):
        raise HTTPException(400, f"{label}要寫成 HH:MM（24 小時制），例如 09:30。")
    return value


def check_event_id(value) -> str:
    if not isinstance(value, str) or not EVENT_ID_RE.fullmatch(value):
        raise HTTPException(400, "行程代號格式不正確。請重新整理頁面後再試一次。")
    return value


def link_of(raw) -> str | None:
    """Google 回的行程網址；只在是 https://www.google.com/calendar/ 開頭、不含 @ 時才轉出。"""
    link = raw.get("htmlLink") if isinstance(raw, dict) else None
    if isinstance(link, str) and link.startswith(LINK_PREFIX) and len(link) <= LINK_LIMIT and "@" not in link and link.isprintable():
        return link
    return None


def shown(raw) -> dict | None:
    """單一行程給畫面：顯示欄位加網址；看不懂就回 None。"""
    ev = shape(raw)
    return None if ev is None else {**ev, "link": link_of(raw)}


def shape(raw) -> dict | None:
    """Google 的行程 → 只給畫面用的欄位；看不懂開始時間的回 None（略過）。
    全天行程：end.date 是「不含」的隔天，顯示的結束日要減一天。一般行程：一律換成台北時間顯示。"""
    if not isinstance(raw, dict) or not isinstance(raw.get("start"), dict):
        return None
    start, end = raw["start"], raw.get("end")
    summary = raw.get("summary")
    title = summary.strip() if isinstance(summary, str) and summary.strip() else NO_TITLE
    try:
        if isinstance(start.get("date"), str):
            first = datetime.date.fromisoformat(start["date"])
            last = first
            if isinstance(end, dict) and isinstance(end.get("date"), str):
                last = max(first, datetime.date.fromisoformat(end["date"]) - datetime.timedelta(days=1))
            return {"title": title, "all_day": True, "date": first.isoformat(), "end_date": last.isoformat(), "start_time": None, "end_time": None}
        if isinstance(start.get("dateTime"), str):
            begin = datetime.datetime.fromisoformat(start["dateTime"]).astimezone(TAIPEI)
            finish = None
            if isinstance(end, dict) and isinstance(end.get("dateTime"), str):
                finish = datetime.datetime.fromisoformat(end["dateTime"]).astimezone(TAIPEI)
            return {
                "title": title, "all_day": False, "date": begin.date().isoformat(),
                "end_date": (finish or begin).date().isoformat(),
                "start_time": begin.strftime("%H:%M"), "end_time": finish.strftime("%H:%M") if finish else None,
            }
    except (ValueError, OverflowError):  # OverflowError：9999-12-31 轉台北時間會超出日期範圍；壞的一筆略過，不讓整份清單失敗
        return None
    return None


@router.get("/events")
async def list_events(request: Request):
    log_identity(request, "list_events")
    token = google_token(request)
    data = await google_call(
        token, "GET", EVENTS_URL,
        params={
            "timeMin": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "singleEvents": "true",  # 把重複行程展開成一個個實際的日子
            "orderBy": "startTime",  # 要搭配 singleEvents=true
            "maxResults": str(LIST_LIMIT),
        },
    )
    items = data.get("items", [])
    if not isinstance(items, list):
        raise bad_reply()
    return {"events": [e for e in map(shape, items) if e is not None][:LIST_LIMIT]}


async def lookup(token: str, event_id: str, missing: tuple[int, ...] = ()) -> dict | None:
    """events.get：回 Google 的行程；已刪除（status cancelled）或 missing 列的狀態碼（查詢用 404、410）回 None。其他錯誤照 google_call 丟。"""
    data = await google_call(token, "GET", f"{EVENTS_URL}/{quote(event_id, safe='')}", accept=missing)
    if isinstance(data, Accepted) or data.get("status") == "cancelled":
        return None
    return data


@router.get("/event")
async def get_event(request: Request):
    log_identity(request, "get_event")
    token = google_token(request)
    if set(request.query_params.keys()) != {"event_id"}:
        raise HTTPException(400, "行程代號格式不正確。請重新整理頁面後再試一次。")
    data = await lookup(token, check_event_id(request.query_params["event_id"]), missing=(404, 410))
    return {"found": data is not None, "event": None if data is None else shown(data)}


@router.post("/events")
async def create_event(request: Request):
    log_identity(request, "create_event")  # 不記行程標題
    token = google_token(request)
    body = await json_body(request, {"title", "date", "start_time", "end_time", "event_id"})
    title = clean_text(body.get("title"), "行程標題", TITLE_MAX)
    if not title:
        raise HTTPException(400, "請輸入行程標題。")
    date = check_date(body.get("date"))
    start = check_time(body.get("start_time"), "開始時間")
    end = check_time(body.get("end_time"), "結束時間")
    event_id = check_event_id(body.get("event_id"))
    if end <= start:  # 同一天的 HH:MM 字串可以直接比大小
        raise HTTPException(400, "結束時間必須晚於開始時間（同一天內）。")
    data = await google_call(
        token, "POST", EVENTS_URL, uncertain=MAYBE_CREATED, accept=(409,),
        params={"sendUpdates": "none"},  # 不寄通知
        json={  # 不放 attendees：不邀請任何人
            "id": event_id,
            "summary": title,
            "start": {"dateTime": f"{date}T{start}:00", "timeZone": TIME_ZONE},
            "end": {"dateTime": f"{date}T{end}:00", "timeZone": TIME_ZONE},
        },
    )
    if isinstance(data, Accepted):
        # 409＝id 已存在；已刪除的行程 id 也算「已存在」，要查 events.get 才分得出
        try:
            data = await lookup(token, event_id)
        except HTTPException:
            raise HTTPException(502, UNSURE_AFTER_409) from None
        if data is None:
            # 查不到＝已刪除（cancelled）；404／410 不會發生在 409 之後，也當作無法確定
            raise HTTPException(409, {"message": "這個行程代號對應的行程" + CANCELLED, "reason": "event_cancelled", "no_connect_hint": True})
        return {"created": True, "event": shown(data)}
    # 一般成功要有行程 id，否則結果不確定
    if not isinstance(data.get("id"), str) or not data["id"]:
        raise bad_reply(MAYBE_CREATED)
    return {"created": True, "event": shown(data)}
