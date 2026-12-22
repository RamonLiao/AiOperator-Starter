import asyncio
import datetime
import json
import logging
import os
import time

import httpx
import pytest
from conftest import H
from urllib.parse import parse_qs

TOKEN = "ya.SECRET-TOKEN-VALUE-A"
GH = {**H, "X-Aip-Conn-Google": TOKEN}
EVENTS = "https://www.googleapis.com/calendar/v3/calendars/primary/events"
EVENT_ID = "0123456789abcdef0123456789abcde0"
GOOGLE_BODY = '{"error":{"message":"SECRET-GOOGLE-TEXT","errors":[{"reason":"SECRET-REASON"}]}}'
MAYBE_CREATED = "行程可能已建立"


class FakeCalendar:
    """假的 Google 日曆：POST 建立（同一個 id 第二次回 409）、GET 回 items。"""

    def __init__(self):
        self.created: dict[str, dict] = {}
        self.items: list = []
        self.status = "confirmed"  # events.get 回的 status；"cancelled" 代表已刪除

    def get_reply(self, body: dict) -> dict:
        return {
            "id": body["id"], "status": self.status, "summary": body["summary"], "start": {"dateTime": body["start"]["dateTime"] + "+08:00"},
            "end": {"dateTime": body["end"]["dateTime"] + "+08:00"}, "htmlLink": "https://www.google.com/calendar/event?eid=ABC",
        }

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if request.method == "GET":
            tail = request.url.path.rsplit("/events", 1)[1]
            if tail:  # events.get：/events/<id>
                found = self.created.get(tail[1:])
                if found is None:
                    return httpx.Response(404, json={"error": {"message": "SECRET-GOOGLE-TEXT"}})
                return httpx.Response(200, json=self.get_reply(found))
            return httpx.Response(200, json={"items": self.items})
        body = json.loads(request.content)
        if body["id"] in self.created:
            return httpx.Response(409, json={"error": {"message": "SECRET-GOOGLE-TEXT"}})
        self.created[body["id"]] = body
        return httpx.Response(200, json=self.get_reply(body))


@pytest.fixture
def cal(upstream):
    upstream.handler = FakeCalendar()
    return upstream.handler


def create(client, headers=GH, **over):
    body = {"title": "和客戶開會", "date": "2026-12-14", "start_time": "09:00", "end_time": "10:30", "event_id": EVENT_ID}
    body.update(over)
    return client.post("/events", json=body, headers=headers)


def has_chinese(text: str) -> bool:
    return any("一" <= ch <= "鿿" for ch in text)


def qs(req: httpx.Request) -> dict:
    return {k: v[0] for k, v in parse_qs(req.url.query.decode()).items()}


# ---- GET /events ----

def test_list_asks_google_for_upcoming_expanded_sorted_ten(client, upstream, cal):
    # 為什麼重要：少一個參數就會列出過去的行程、重複行程沒展開或順序錯亂
    r = client.get("/events", headers=GH)
    assert r.status_code == 200 and r.json() == {"events": []}
    (req,) = upstream.requests
    assert req.method == "GET" and str(req.url).split("?")[0] == EVENTS
    assert req.headers["Authorization"] == "Bearer " + TOKEN
    q = qs(req)
    assert (q["singleEvents"], q["orderBy"], q["maxResults"]) == ("true", "startTime", "10")
    t_min = datetime.datetime.fromisoformat(q["timeMin"])
    assert t_min.tzinfo is not None
    assert abs((datetime.datetime.now(datetime.timezone.utc) - t_min).total_seconds()) < 60


def test_list_renders_timed_and_all_day_events_in_taipei_time(client, cal):
    # 為什麼重要：全天行程的結束日是「不含」的隔天；別的時區的行程要換成台北時間
    cal.items = [
        {"id": "a", "summary": "全天一日", "start": {"date": "2026-12-20"}, "end": {"date": "2026-12-21"}},
        {"id": "b", "summary": "全天三日", "start": {"date": "2026-12-24"}, "end": {"date": "2026-12-27"}},
        {"id": "c", "summary": "開會", "start": {"dateTime": "2026-12-14T09:00:00+08:00"}, "end": {"dateTime": "2026-12-14T10:30:00+08:00"}},
        {"id": "d", "summary": "別的時區", "start": {"dateTime": "2026-12-15T01:00:00Z"}, "end": {"dateTime": "2026-12-15T02:00:00Z"}},
        {"id": "e", "summary": "跨夜", "start": {"dateTime": "2026-12-16T22:00:00+08:00"}, "end": {"dateTime": "2026-12-17T01:00:00+08:00"}},
    ]
    assert client.get("/events", headers=GH).json()["events"] == [
        {"title": "全天一日", "all_day": True, "date": "2026-12-20", "end_date": "2026-12-20", "start_time": None, "end_time": None},
        {"title": "全天三日", "all_day": True, "date": "2026-12-24", "end_date": "2026-12-26", "start_time": None, "end_time": None},
        {"title": "開會", "all_day": False, "date": "2026-12-14", "end_date": "2026-12-14", "start_time": "09:00", "end_time": "10:30"},
        {"title": "別的時區", "all_day": False, "date": "2026-12-15", "end_date": "2026-12-15", "start_time": "09:00", "end_time": "10:00"},
        {"title": "跨夜", "all_day": False, "date": "2026-12-16", "end_date": "2026-12-17", "start_time": "22:00", "end_time": "01:00"},
    ]


def test_list_display_does_not_depend_on_the_server_time_zone(client, cal, monkeypatch):
    # 為什麼重要：主機時區不是台北時，用系統時區換算會讓行程差好幾小時
    cal.items = [{"id": "d", "summary": "x", "start": {"dateTime": "2026-12-15T01:00:00Z"}, "end": {"dateTime": "2026-12-15T02:00:00Z"}}]
    old = os.environ.get("TZ")
    monkeypatch.setenv("TZ", "America/Los_Angeles")
    time.tzset()
    try:
        ev = client.get("/events", headers=GH).json()["events"][0]
    finally:
        if old is None:
            monkeypatch.delenv("TZ")
        else:
            monkeypatch.setenv("TZ", old)
        time.tzset()
    assert (ev["date"], ev["start_time"], ev["end_time"]) == ("2026-12-15", "09:00", "10:00")


def test_list_skips_unusable_items_and_untitled_get_placeholder(client, cal):
    cal.items = [
        {"id": "a", "start": {"date": "2026-12-20"}, "end": {"date": "2026-12-21"}},
        {"id": "b", "summary": "  ", "start": {"date": "2026-12-20"}, "end": {"date": "2026-12-21"}},
        {"id": "c", "summary": "沒開始"}, {"id": "d", "summary": "壞日期", "start": {"date": "x"}, "end": {"date": "y"}},
        "不是物件", None,
        {"id": "e", "summary": "缺結束", "start": {"dateTime": "2026-12-22T09:00:00+08:00"}},
    ]
    events = client.get("/events", headers=GH).json()["events"]
    assert [e["title"] for e in events] == ["（沒有標題）", "（沒有標題）", "缺結束"]
    assert events[2]["end_time"] is None


def test_list_survives_events_at_the_end_of_time(client, cal):
    # 為什麼重要：9999-12-31 的行程轉台北時間會 OverflowError；一筆壞資料不能讓整份清單讀不出來
    cal.items = [
        {"id": "x", "summary": "遙遠的行程", "start": {"dateTime": "9999-12-31T23:30:00+00:00"}, "end": {"dateTime": "9999-12-31T23:59:00+00:00"}},
        {"id": "y", "summary": "正常", "start": {"dateTime": "2026-12-22T09:00:00+08:00"}, "end": {"dateTime": "2026-12-22T10:00:00+08:00"}},
        {"id": "z", "summary": "最後一天", "start": {"date": "9999-12-31"}, "end": {"date": "9999-12-31"}},
    ]
    r = client.get("/events", headers=GH)
    assert r.status_code == 200
    assert "正常" in [e["title"] for e in r.json()["events"]]


def test_list_exposes_only_display_fields_and_caps_at_ten(client, cal):
    # 為什麼重要：行程裡有與會者、說明、會議連結等個資；前端用不到的一律不轉出
    cal.items = [{
        "id": f"a{i}", "summary": "開會", "description": "SECRET-DESC", "location": "SECRET-LOC",
        "attendees": [{"email": "secret@example.com"}], "htmlLink": "https://www.google.com/calendar/event?eid=SECRET",
        "start": {"dateTime": "2026-12-14T09:00:00+08:00"}, "end": {"dateTime": "2026-12-14T10:00:00+08:00"},
    } for i in range(15)]
    r = client.get("/events", headers=GH)
    assert len(r.json()["events"]) == 10
    assert set(r.json()["events"][0]) == {"title", "all_day", "date", "end_date", "start_time", "end_time"}
    assert "SECRET" not in r.text and "secret" not in r.text


@pytest.mark.parametrize("payload", [{"items": "x"}, {"items": {"a": 1}}, ["x"]])
def test_list_unreadable_response_is_502(client, upstream, payload):
    upstream.handler = lambda r: httpx.Response(200, json=payload)
    assert client.get("/events", headers=GH).status_code == 502


def test_list_without_items_key_is_empty(client, upstream):
    upstream.handler = lambda r: httpx.Response(200, json={"kind": "calendar#events"})
    assert client.get("/events", headers=GH).json() == {"events": []}


def test_list_409_is_an_error_not_success(client, upstream):
    # 為什麼重要：建立時的 409 代表「已建立」，讀取時的 409 不是這個意思
    upstream.handler = lambda r: httpx.Response(409, text=GOOGLE_BODY)
    r = client.get("/events", headers=GH)
    assert r.status_code == 502 and "SECRET" not in r.text


def test_list_timeout_is_plain_message(client, upstream):
    def boom(r):
        raise httpx.ReadTimeout("x")

    upstream.handler = boom
    r = client.get("/events", headers=GH)
    assert r.status_code == 504 and "可能" not in r.json()["detail"]


# ---- POST /events ----

def test_create_sends_taipei_event_without_invites_or_notifications(client, upstream, cal):
    # 為什麼重要：不邀請任何人、不寄通知；時區固定 Asia/Taipei，不看系統時區
    r = create(client)
    assert r.status_code == 200 and r.json()["created"] is True
    (req,) = upstream.requests
    assert req.method == "POST" and str(req.url).split("?")[0] == EVENTS
    assert req.headers["Authorization"] == "Bearer " + TOKEN
    assert qs(req) == {"sendUpdates": "none"}
    body = json.loads(req.content)
    assert body == {
        "id": EVENT_ID, "summary": "和客戶開會",
        "start": {"dateTime": "2026-12-14T09:00:00", "timeZone": "Asia/Taipei"},
        "end": {"dateTime": "2026-12-14T10:30:00", "timeZone": "Asia/Taipei"},
    }


def test_create_trims_title_and_boundaries(client, upstream, cal):
    create(client, title="  生日聚餐 🎂  ")
    assert json.loads(upstream.requests[0].content)["summary"] == "生日聚餐 🎂"
    assert create(client, title="字" * 200, event_id="b" * 32).status_code == 200
    assert create(client, title="字" * 201, event_id="c" * 32).status_code == 400
    assert len(upstream.requests) == 2


def test_same_event_id_resend_is_created_once_and_409_counts_as_created(client, upstream, cal):
    # 為什麼重要：第一次逾時但其實已建立，重送時 Google 回 409（id 已存在）——要當成已建立，不是失敗
    assert create(client).json()["created"] is True
    r = create(client)
    assert r.status_code == 200 and r.json()["created"] is True
    # 第二次：POST 回 409，再用同一個 id 查 events.get 確認不是已刪除
    assert [x.method for x in upstream.requests] == ["POST", "POST", "GET"] and len(cal.created) == 1
    assert "SECRET" not in r.text


def test_backend_passes_the_given_event_id_and_new_id_creates_another(client, upstream, cal):
    # 為什麼重要：去重全靠「同一份內容送同一個 id」；後端若自己換 id，重送就會建出兩個行程
    for eid in (EVENT_ID, "v" * 5, "0" * 5, "v0" * 512):
        assert create(client, event_id=eid).status_code == 200
        assert json.loads(upstream.requests[-1].content)["id"] == eid
    assert len(cal.created) == 4


@pytest.mark.parametrize("eid", [None, "", 123, ["a" * 32], "abcd", "ABCDEFGHIJKLMNOP", "w" * 32, "a-b" + "c" * 30, "a" * 1025, " " + "a" * 32, "a" * 32 + "\n"])
def test_create_rejects_bad_event_id_without_request(client, upstream, cal, eid):
    r = create(client, event_id=eid)
    assert r.status_code == 400 and has_chinese(r.json()["detail"])
    assert upstream.requests == []


@pytest.mark.parametrize("title", ["", "   ", None, 123, ["x"], "第一行\n第二行", "含\t跳格", "含\x00空字元", "含‮雙向", "含\u2028分隔", "含\u2029分隔", "含\x85控制"])
def test_create_rejects_bad_title(client, upstream, cal, title):
    r = create(client, title=title)
    assert r.status_code == 400 and has_chinese(r.json()["detail"])
    assert upstream.requests == []


@pytest.mark.parametrize("date", ["", None, 20261214, "2026-2-3", "2026-02-30", "2026-13-01", "26-12-14", "2026/12/14", "2026-12-14 ", "2026-12-14T09:00", "２０２６-１２-１４", "0000-01-01"])
def test_create_rejects_bad_date(client, upstream, cal, date):
    r = create(client, date=date)
    assert r.status_code == 400 and has_chinese(r.json()["detail"])
    assert upstream.requests == []


@pytest.mark.parametrize("t", ["", None, 900, "9:00", "24:00", "09:60", "09:00:00", "0900", "ab:cd", "９：００", "09:00 "])
def test_create_rejects_bad_times(client, upstream, cal, t):
    for field in ("start_time", "end_time"):
        assert create(client, **{field: t}).status_code == 400
    assert upstream.requests == []


def test_end_must_be_later_than_start(client, upstream, cal):
    # 為什麼重要：結束早於或等於開始，Google 會回難懂的 400 或建出怪行程；要在送出前擋下並說清楚
    for start, end in (("10:00", "09:00"), ("10:00", "10:00"), ("23:59", "00:00")):
        r = create(client, start_time=start, end_time=end)
        assert r.status_code == 400 and "結束" in r.json()["detail"] and "晚於" in r.json()["detail"]
    assert upstream.requests == []
    assert create(client, start_time="09:00", end_time="09:01").status_code == 200


@pytest.mark.parametrize("field", ["attendees", "sendUpdates", "description", "location", "reminders", "recurrence", "extra"])
def test_create_rejects_unsupported_fields_instead_of_silently_dropping(client, upstream, cal, field):
    # 為什麼重要：不邀請與會者；多送的欄位若被默默忽略，呼叫端會以為對方收到邀請
    r = create(client, **{field: "x@example.com"})
    assert r.status_code == 400
    assert upstream.requests == []


def test_create_rejects_missing_fields_surrogates_and_bad_bodies(client, upstream, cal):
    full = {"title": "x", "date": "2026-12-14", "start_time": "09:00", "end_time": "10:00", "event_id": EVENT_ID}
    for key in full:
        assert client.post("/events", json={k: v for k, v in full.items() if k != key}, headers=GH).status_code == 400, key
    for body in ({}, ["a"], "x"):
        assert client.post("/events", json=body, headers=GH).status_code == 400
    assert client.post("/events", content=b"not json", headers=GH).status_code == 400
    raw = ('{"title":"a\\ud800b","date":"2026-12-14","start_time":"09:00","end_time":"10:00","event_id":"%s"}' % EVENT_ID).encode()
    assert client.post("/events", content=raw, headers={**GH, "Content-Type": "application/json"}).status_code == 400
    assert upstream.requests == []


@pytest.mark.parametrize("fail,status", [
    (httpx.ReadTimeout("t"), 504), (httpx.ReadError("x"), 502), (503, 502), (500, 502), (200, 502),
])
def test_create_uncertain_failure_says_maybe_created_and_is_not_retried(client, upstream, fail, status):
    # 為什麼重要：逾時不代表沒建立；使用者要先重新載入確認，再決定要不要重送
    def handler(r):
        if isinstance(fail, Exception):
            raise fail
        return httpx.Response(fail, text="<html>SECRET-GOOGLE-TEXT</html>")

    upstream.handler = handler
    r = create(client)
    assert r.status_code == status and MAYBE_CREATED in r.json()["detail"] and "SECRET" not in r.text
    assert "沒有重新整理頁面" in r.json()["detail"]  # 「重送不會重複」只在 event_id 還在時成立，要說明前提
    assert len(upstream.requests) == 1


@pytest.mark.parametrize("payload", [{"status": "confirmed"}, {"id": ""}, ["x"]])
def test_create_success_without_event_id_is_uncertain(client, upstream, payload):
    upstream.handler = lambda r: httpx.Response(200, json=payload)
    r = create(client)
    assert r.status_code == 502 and MAYBE_CREATED in r.json()["detail"]


@pytest.mark.parametrize("google,status", [(400, 400), (401, 409), (403, 403), (429, 429)])
def test_create_definite_rejections_do_not_claim_maybe_created(client, upstream, google, status):
    upstream.handler = lambda r: httpx.Response(google, text=GOOGLE_BODY)
    r = create(client)
    assert r.status_code == status and MAYBE_CREATED not in r.json()["detail"] and "SECRET" not in r.text


def test_missing_token_is_409_without_request(client, upstream, cal):
    for r in (create(client, headers=H, title=""), client.get("/events", headers=H)):
        assert r.status_code == 409 and r.json()["detail"] == "請先連結 Google"
    assert upstream.requests == []


def test_token_and_event_content_never_in_responses_or_logs(client, upstream, cal, caplog):
    caplog.set_level(logging.DEBUG)
    cal.items = [{"id": "a", "summary": "機密行程", "start": {"date": "2026-12-20"}, "end": {"date": "2026-12-21"}}]
    results = [create(client, title="機密標題"), client.get("/events", headers=GH)]
    for s in (400, 401, 403, 429, 500):
        upstream.handler = lambda r, s=s: httpx.Response(s, text=GOOGLE_BODY)
        results += [create(client, title="機密標題"), client.get("/events", headers=GH)]

    def boom(request):
        raise httpx.ReadError("失敗 " + request.headers["Authorization"] + request.content.decode())

    upstream.handler = boom
    results.append(create(client, title="機密標題"))
    for i, r in enumerate(results):
        assert TOKEN not in r.text
        if i != 0:  # 第一筆是建立成功：回給使用者自己剛輸入的行程（畫面要顯示），其餘錯誤回應不得帶標題
            assert "機密標題" not in r.text
    for secret in (TOKEN, "Bearer", "機密標題", "機密行程", "SECRET", EVENT_ID):
        assert secret not in caplog.text, secret


# ---- 建立成功直接回該行程（清單只列「現在之後」，剛建的可能不在清單裡） ----

def test_create_returns_the_created_event_with_taipei_time_and_link(client, cal):
    # 為什麼重要：預設的今天 09:00 可能已經過了，不會出現在「接下來的行程」；使用者會以為沒建立而重送
    r = create(client)
    assert r.json() == {"created": True, "event": {
        "title": "和客戶開會", "all_day": False, "date": "2026-12-14", "end_date": "2026-12-14",
        "start_time": "09:00", "end_time": "10:30", "link": "https://www.google.com/calendar/event?eid=ABC"}}


@pytest.mark.parametrize("link", ["https://evil.example/x", "http://www.google.com/calendar/event?eid=1", "https://www.google.com.evil.example/calendar/event", "javascript:alert(1)", 5, None, "https://www.google.com/calendar/event?eid=a@b", "https://www.google.com/calendar/" + "x" * 2100])
def test_create_link_is_only_passed_when_it_is_a_google_calendar_url(client, upstream, link):
    # 為什麼重要：連結是 Google 回的內容；不認得的網址一律不轉出
    upstream.handler = lambda r: httpx.Response(200, json={"id": EVENT_ID, "status": "confirmed", "summary": "x", "htmlLink": link,
                                                           "start": {"dateTime": "2026-12-14T09:00:00+08:00"}, "end": {"dateTime": "2026-12-14T10:00:00+08:00"}})
    ev = create(client).json()["event"]
    assert ev["link"] is None


def test_create_success_with_unreadable_body_still_created_without_event(client, upstream):
    upstream.handler = lambda r: httpx.Response(200, json={"id": EVENT_ID})
    assert create(client).json() == {"created": True, "event": None}


# ---- 409：id 已存在，要查 events.get 才知道是已建立還是已刪除 ----

def test_409_on_a_deleted_event_is_an_error_not_success(client, upstream, cal):
    # 為什麼重要：events.get 會回已刪除（cancelled）的行程；把它當成功，使用者以為建好了，日曆上其實沒有
    create(client)
    cal.status = "cancelled"
    r = create(client)
    d = r.json()["detail"]
    assert r.status_code == 409 and d["reason"] == "event_cancelled" and d["no_connect_hint"] is True
    assert "已被刪除" in d["message"] and "再按一次" in d["message"] and "SECRET" not in r.text
    assert upstream.requests[-1].method == "GET" and upstream.requests[-1].url.path.endswith("/events/" + EVENT_ID)


@pytest.mark.parametrize("status", ["confirmed", "tentative", None])
def test_409_on_a_live_event_is_success_and_returns_the_event(client, upstream, cal, status):
    create(client)
    if status is None:
        cal.get_reply = lambda b: {k: v for k, v in FakeCalendar.get_reply(cal, b).items() if k != "status"}
    else:
        cal.status = status
    r = create(client)
    assert r.status_code == 200 and r.json()["created"] is True and r.json()["event"]["title"] == "和客戶開會"


@pytest.mark.parametrize("fail", [httpx.ReadTimeout("t"), 500, 403, 404, "notjson"])
def test_409_then_lookup_failure_says_cannot_be_sure_and_not_created(client, upstream, cal, fail):
    # 為什麼重要：查不到狀態時不能說成功也不能說失敗；要請使用者去確認
    create(client)

    def handler(req):
        if req.method == "GET":
            if isinstance(fail, Exception):
                raise fail
            return httpx.Response(200, text="x") if fail == "notjson" else httpx.Response(fail, text="SECRET-GOOGLE-TEXT")
        return httpx.Response(409, text=GOOGLE_BODY)

    upstream.handler = handler
    r = create(client)
    assert r.status_code in (502, 504) and "無法確定" in r.json()["detail"] and "SECRET" not in r.text
    assert "可能已建立" in r.json()["detail"]


# ---- GET /event?event_id=：確認有沒有建立 ----

def test_event_lookup_found_returns_event(client, upstream, cal):
    create(client)
    r = client.get("/event", params={"event_id": EVENT_ID}, headers=GH)
    assert r.status_code == 200 and r.json()["found"] is True and r.json()["event"]["title"] == "和客戶開會"
    req = upstream.requests[-1]
    assert req.method == "GET" and req.url.path.endswith("/calendars/primary/events/" + EVENT_ID) and req.headers["Authorization"] == "Bearer " + TOKEN


def test_event_lookup_not_found_or_deleted_says_not_created(client, upstream, cal):
    # 為什麼重要：「沒有建立」要能明確回答，使用者才敢重送；已刪除（cancelled）等同沒有
    assert client.get("/event", params={"event_id": EVENT_ID}, headers=GH).json() == {"found": False, "event": None}
    create(client)
    cal.status = "cancelled"
    assert client.get("/event", params={"event_id": EVENT_ID}, headers=GH).json() == {"found": False, "event": None}


def test_event_lookup_410_gone_is_not_found(client, upstream):
    upstream.handler = lambda r: httpx.Response(410, text="SECRET")
    assert client.get("/event", params={"event_id": EVENT_ID}, headers=GH).json() == {"found": False, "event": None}


@pytest.mark.parametrize("params", [{}, {"event_id": ""}, {"event_id": "ABC"}, {"event_id": "../x"}, {"event_id": "a" * 1025}, {"event_id": EVENT_ID, "x": "1"}])
def test_event_lookup_rejects_bad_event_id_without_request(client, upstream, params):
    # 為什麼重要：event_id 要組進 Google 的路徑，只收本項目產生的格式
    r = client.get("/event", params=params, headers=GH)
    assert r.status_code == 400 and has_chinese(r.json()["detail"])
    assert upstream.requests == []


@pytest.mark.parametrize("fail,status", [(httpx.ReadTimeout("t"), 504), (500, 502), (403, 403)])
def test_event_lookup_errors_do_not_leak(client, upstream, fail, status):
    def handler(r):
        if isinstance(fail, Exception):
            raise fail
        return httpx.Response(fail, text="SECRET-GOOGLE-TEXT")

    upstream.handler = handler
    r = client.get("/event", params={"event_id": EVENT_ID}, headers=GH)
    assert r.status_code == status and "SECRET" not in r.text


def test_event_lookup_without_token_is_409(client, upstream):
    r = client.get("/event", params={"event_id": EVENT_ID}, headers=H)
    assert r.status_code == 409 and upstream.requests == []
