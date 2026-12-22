import asyncio
import json
import logging
import time
from pathlib import Path

import httpx
import pytest
from conftest import H, Endless, endless_reply

from backend import f_line

TOKEN = "fake-line-channel-access-token+/=for-tests"
LH = {**H, "X-Aip-Conn-line": TOKEN}
USER_ID = "U" + "0123456789abcdef" * 2
RETRY_ID = "123e4567-e89b-42d3-a456-426614174000"
TEXT = "明天下午三點開會\n請準時"
LINE_BODY = '{"message":"SECRET-LINE-TEXT should not leak","details":[{"message":"SECRET-LINE-TEXT"}]}'
NEED_CONNECT = "請先連結 LINE"
EXPIRED = "LINE 連線已失效，請重新連結"
UNAVAILABLE = "LINE 服務暫時無法使用，請稍後再試。"
MAYBE_SENT = "可能已送出"
NODUP = "24 小時內、沒有重新整理頁面、收件人與內容沒改過、官方帳號沒換時，重按同一個按鈕不會重複傳送"
NOT_SENT_TAIL = "　這次沒有傳送。"
BASIC_ID = "@123abcde"
BOT_INFO = {"userId": "Ubot", "basicId": BASIC_ID, "displayName": "測試官方帳號", "chatMode": "chat"}


def line_ok(request: httpx.Request) -> httpx.Response:
    """預設的假 LINE：三支查詢與推播都成功。"""
    path = request.url.path
    if request.method == "GET" and path == "/v2/bot/info":
        return httpx.Response(200, json=BOT_INFO)
    if request.method == "GET" and path == "/v2/bot/message/quota":
        return httpx.Response(200, json={"type": "limited", "value": 200})
    if request.method == "GET" and path == "/v2/bot/message/quota/consumption":
        return httpx.Response(200, json={"totalUsage": 12})
    if request.method == "POST" and path == "/v2/bot/message/push":
        return httpx.Response(200, json={"sentMessages": [{"id": "1", "quoteToken": "q"}]})
    return httpx.Response(404, json={"message": "not found"})


@pytest.fixture
def line(upstream):
    upstream.handler = line_ok
    return upstream


def push(client, headers=LH, **over):
    body = {"to": USER_ID, "text": TEXT, "retry_key": RETRY_ID, "basic_id": BASIC_ID}
    body.update(over)
    return client.post("/line/push", json=body, headers=headers)


def get_bot(client, headers=LH):
    return client.get("/line/bot", headers=headers)


def has_chinese(text: str) -> bool:
    return any("一" <= ch <= "鿿" for ch in text)


def paths(up):
    return [(r.method, r.url.path) for r in up.requests]


PUSH = "/v2/bot/message/push"


def pushes(up):
    """只看推播那一支請求（push 之前還會先查一次官方帳號）。"""
    return [r for r in up.requests if r.url.path == PUSH]


def only_push(up, handler):
    """查官方帳號照常成功，只有推播那一支走 handler：測的是推播這一步的行為。"""
    up.handler = lambda r: handler(r) if r.url.path == PUSH else line_ok(r)


def replace_path(up, path, response):
    base = up.handler
    up.handler = lambda r: response if r.url.path == path else base(r)


# ---- GET /line/bot ----

def test_bot_ok_calls_three_line_endpoints_and_shapes_response(client, line):
    # 為什麼重要：廠商會照抄；三支查詢的網址與授權必須正好是 LINE Messaging API 要的
    r = get_bot(client)
    assert r.status_code == 200
    assert r.json() == {"name": "測試官方帳號", "basic_id": "@123abcde", "quota": 200, "used": 12}
    assert paths(line) == [
        ("GET", "/v2/bot/info"),
        ("GET", "/v2/bot/message/quota"),
        ("GET", "/v2/bot/message/quota/consumption"),
    ]
    for req in line.requests:
        assert req.url.host == "api.line.me" and req.url.scheme == "https"
        assert req.headers["Authorization"] == "Bearer " + TOKEN
        assert "X-Line-Retry-Key" not in req.headers


def test_bot_quota_none_is_null(client, line):
    # 為什麼重要：沒有上限的帳號回 {"type":"none"}；前端要顯示「沒有上限」，不能顯示成 0
    replace_path(line, "/v2/bot/message/quota", httpx.Response(200, json={"type": "none"}))
    body = get_bot(client).json()
    assert body["quota"] is None and body["used"] == 12


@pytest.mark.parametrize("bad_path_body", [
    ("/v2/bot/info", {"basicId": "@x"}),
    ("/v2/bot/info", {"displayName": 5, "basicId": "@x"}),
    ("/v2/bot/info", {"displayName": "x"}),
    ("/v2/bot/message/quota", {}),
    ("/v2/bot/message/quota", {"type": "weird"}),
    ("/v2/bot/message/quota", {"type": "limited"}),
    ("/v2/bot/message/quota", {"type": "limited", "value": "200"}),
    ("/v2/bot/message/quota", {"type": "limited", "value": -1}),
    ("/v2/bot/message/quota", {"type": "limited", "value": True}),
    ("/v2/bot/message/quota/consumption", {}),
    ("/v2/bot/message/quota/consumption", {"totalUsage": "12"}),
    ("/v2/bot/message/quota/consumption", {"totalUsage": -3}),
    ("/v2/bot/message/quota/consumption", [1]),
])
def test_bot_malformed_line_body_is_502(client, line, bad_path_body):
    path, body = bad_path_body
    replace_path(line, path, httpx.Response(200, json=body))
    r = get_bot(client)
    assert (r.status_code, r.json()) == (502, {"detail": UNAVAILABLE})


@pytest.mark.parametrize("path", ["/v2/bot/info", "/v2/bot/message/quota", "/v2/bot/message/quota/consumption"])
def test_bot_non_json_200_is_502(client, line, path):
    replace_path(line, path, httpx.Response(200, text="<html>oops</html>"))
    assert get_bot(client).status_code == 502


# ---- 權杖：每次請求從標頭取 ----

def test_each_request_uses_its_own_token_and_nothing_keeps_it(client, line):
    # 為什麼重要：LINE token 可能是短效的，換一個就失效；存在模組變數、快取或交給背景工作，
    # 第二個請求就會拿到上一個人／上一次的 token（甚至別人的官方帳號）
    t1, t2 = "tok-first-AAAAAAAA", "tok-second-BBBBBBBB"
    get_bot(client, {**H, "X-Aip-Conn-line": t1})
    push(client, {**H, "X-Aip-Conn-line": t2})
    get_bot(client, {**H, "X-Aip-Conn-line": t2})
    push(client, {**H, "X-Aip-Conn-line": t1})
    # 每次推播＝先查官方帳號（1 次）再推播（1 次），同一個請求兩次用同一個權杖
    assert [r.headers["Authorization"] for r in line.requests] == (
        ["Bearer " + t1] * 3 + ["Bearer " + t2] * 2 + ["Bearer " + t2] * 3 + ["Bearer " + t1] * 2
    )
    for name, value in vars(f_line).items():
        assert not (isinstance(value, str) and value in (t1, t2)), name
        assert "cache" not in type(value).__name__.lower(), name
    src = Path(f_line.__file__).read_text(encoding="utf-8")
    assert "lru_cache" not in src and "global " not in src and "create_task" not in src and "BackgroundTasks" not in src


@pytest.mark.parametrize("value", [None, "", "   "])
@pytest.mark.parametrize("action", ["bot", "push"])
def test_missing_token_is_409_and_never_calls_line(client, line, action, value):
    # 為什麼重要：沒連結 LINE 時不能拿空權杖去打 LINE，也要給使用者能照做的訊息
    headers = {k: v for k, v in H.items()}
    if value is not None:
        headers["X-Aip-Conn-line"] = value
    r = get_bot(client, headers) if action == "bot" else push(client, headers, to="bad")  # 先檢查權杖，再檢查輸入
    assert (r.status_code, r.json()) == (409, {"detail": NEED_CONNECT})
    assert line.requests == []


@pytest.mark.parametrize("value", ["tok en", "tok\tx", b"tok\xe9n", "a" * 4097])
def test_unusable_token_is_409_not_500(client, line, value):
    # 為什麼重要：非 ASCII 的標頭值會讓 httpx 組標頭時丟例外（500）；這種值不可能是有效權杖，當成沒連結
    headers = {**H, "X-Aip-Conn-line": value}
    for r in (get_bot(client, headers), push(client, headers)):
        assert (r.status_code, r.json()) == (409, {"detail": NEED_CONNECT})
    assert line.requests == []


@pytest.mark.parametrize("action", ["bot", "push"])
def test_line_401_is_409_expired_and_distinct_from_not_connected(client, line, action):
    # 為什麼重要：平台全站的 401 是「登入過期」不能佔用，所以用 409；
    # 兩種 409 要靠訊息區分，前端各自原樣顯示（「請先連結」與「已失效，請重新連結」要做的事不同）
    line.handler = lambda r: httpx.Response(401, text=LINE_BODY)
    r = get_bot(client) if action == "bot" else push(client)
    assert (r.status_code, r.json()) == (409, {"detail": EXPIRED})
    assert EXPIRED != NEED_CONNECT


# ---- POST /line/push：成功與請求形狀 ----

def test_push_ok_sends_expected_request_and_returns_accepted(client, line):
    # 為什麼重要：推播會真的送出訊息，網址、收件人、內容與 retry key 標頭都要正好是 LINE 要的形狀
    r = push(client)
    assert (r.status_code, r.json()) == (200, {"accepted": True})
    assert paths(line) == [("GET", "/v2/bot/info"), ("POST", PUSH)]
    (req,) = pushes(line)
    assert req.method == "POST" and str(req.url) == "https://api.line.me/v2/bot/message/push"
    assert req.headers["Authorization"] == "Bearer " + TOKEN
    assert req.headers["X-Line-Retry-Key"] == RETRY_ID
    assert req.headers["Content-Type"].startswith("application/json")
    assert json.loads(req.content) == {"to": USER_ID, "messages": [{"type": "text", "text": TEXT}]}


def test_push_text_is_trimmed_crlf_normalized_but_inner_newlines_kept(client, line):
    push(client, text="  \r\n第一行\r\n\r\n第二行  \n")
    assert json.loads(pushes(line)[0].content)["messages"][0]["text"] == "第一行\n\n第二行"


def test_push_text_length_boundary(client, line):
    # 為什麼重要：頭尾空白不算長度；剛好 500 字要過、501 字要擋
    assert push(client, text="  " + "字" * 500 + "  ").status_code == 200
    assert push(client, text="字" * 501).status_code == 400
    assert len(pushes(line)) == 1


def test_push_retry_key_is_passed_through_so_resend_dedupes(client, line):
    # 為什麼重要：前端逾時後重送要沿用同一個 key，LINE 才能用它去重；後端不得自己換 key
    push(client)
    push(client)
    assert [r.headers["X-Line-Retry-Key"] for r in pushes(line)] == [RETRY_ID, RETRY_ID]


# ---- POST /line/push：驗證 ----

@pytest.mark.parametrize("to", [
    "", "   ", None, 123, ["U" + "0" * 32],
    "U" + "0" * 31, "U" + "0" * 33, "u" + "0" * 32, "U" + "0" * 31 + "G", "U" + "A" * 32,
    "C" + "0" * 32, "R" + "0" * 32,
    " U" + "0" * 32, "U" + "0" * 32 + "\n", "U" + "0" * 32 + " ",
    "U" + "0" * 32 + ",U" + "1" * 32, "all", "*",
])
def test_push_rejects_bad_recipient(client, line, to):
    # 為什麼重要：只收單一使用者 ID；群組與群發會讓誤操作的影響範圍放大
    r = push(client, to=to)
    assert r.status_code == 400 and has_chinese(r.json()["detail"])
    assert line.requests == []


@pytest.mark.parametrize("text", [
    "", "   ", "\n\t", None, 123, ["a"], "字" * 501,
    "含\x00空字元", "含\x7f刪除字元", "含\r回車", "含\t跳格", "含\x1b跳脫", "含\x85控制",
])
def test_push_rejects_bad_text(client, line, text):
    r = push(client, text=text)
    assert r.status_code == 400 and has_chinese(r.json()["detail"])
    assert line.requests == []


def test_push_allows_newlines_and_emoji_with_zero_width_joiner(client, line):
    # 為什麼重要：擋控制字元不能誤傷換行與表情符號（ZWJ 屬格式字元，不是控制字元）
    assert push(client, text="第一行\n第二行 👨‍👩‍👧").status_code == 200


def test_push_rejects_lone_surrogate_with_400_not_500(client, line):
    # 為什麼重要：JSON 的 "\ud800" 能解析成孤立代理字元，送出時編不成 UTF-8 會變 500
    body = ('{"to":"%s","text":"a\\ud800b","retry_key":"%s"}' % (USER_ID, RETRY_ID)).encode()
    r = client.post("/line/push", content=body, headers={**LH, "Content-Type": "application/json"})
    assert r.status_code == 400
    assert line.requests == []


@pytest.mark.parametrize("key", [
    "", None, 123, "not-a-uuid", "123e4567e89b42d3a456426614174000", "{123e4567-e89b-42d3-a456-426614174000}",
    "urn:uuid:123e4567-e89b-42d3-a456-426614174000", "123e4567-e89b-42d3-a456-42661417400",
    "123e4567-e89b-42d3-a456-4266141740000", "123e4567-e89b-42d3-a456-42661417400g",
    " 123e4567-e89b-42d3-a456-426614174000", "123e4567-e89b-42d3-a456-426614174000\n",
])
def test_push_rejects_bad_retry_key(client, line, key):
    # 為什麼重要：LINE 只認標準 UUID；格式不對的 key 去重就失效，重送可能變成傳兩則
    r = push(client, retry_key=key)
    assert r.status_code == 400 and has_chinese(r.json()["detail"])
    assert line.requests == []


def test_push_rejects_missing_extra_fields_and_bad_bodies(client, line):
    for body in ({}, {"to": USER_ID}, {"text": "x"}, {"to": USER_ID, "text": "x"}, ["a"], "x",
                 {"to": USER_ID, "text": "x", "retry_key": RETRY_ID},  # 少了 basic_id
                 {"to": USER_ID, "text": "x", "retry_key": RETRY_ID, "basic_id": BASIC_ID, "extra": 1}):
        assert client.post("/line/push", json=body, headers=LH).status_code == 400
    assert client.post("/line/push", content=b"not json", headers=LH).status_code == 400
    assert line.requests == []


# ---- LINE 409 ＝ 同一個 retry key 已收過 ----

def test_push_line_409_means_already_accepted_so_it_is_success(client, line):
    # 為什麼重要：逾時後重送，若第一次其實已被 LINE 收下，LINE 回 409；要顯示成功，不能叫使用者重試而再傳一次
    only_push(line, lambda r: httpx.Response(409, json={"message": "The retry key is already accepted"}))
    r = push(client)
    assert (r.status_code, r.json()) == (200, {"accepted": True})


# ---- LINE 錯誤對應 ----

@pytest.mark.parametrize("line_status,status,expect", [
    (403, 403, "LINE 拒絕這次操作，請確認官方帳號的權限設定。"),
    (400, 400, "LINE 拒絕這則訊息，請確認收件人 ID 與內容。"),
    (429, 429, "傳送太頻繁，或本月的訊息則數已用完，請稍後再試。"),
])
def test_push_definite_rejections_map_to_chinese_and_do_not_say_maybe_sent(client, line, line_status, status, expect):
    # 為什麼重要：LINE 的錯誤內容是英文且可能帶內部資訊；使用者只該看到我們寫的中文原因與下一步。
    # 這些是 LINE 明確拒絕，訊息一定沒送出，說「可能已送出」會誤導
    only_push(line, lambda r: httpx.Response(line_status, text=LINE_BODY))
    r = push(client)
    assert (r.status_code, r.json()) == (status, {"detail": expect})
    assert "SECRET-LINE-TEXT" not in r.text
    assert len(pushes(line)) == 1


@pytest.mark.parametrize("line_status", [500, 502, 503])
def test_push_5xx_is_502_and_says_maybe_sent(client, line, line_status):
    only_push(line, lambda r: httpx.Response(line_status, text=LINE_BODY))
    r = push(client)
    assert r.status_code == 502 and MAYBE_SENT in r.json()["detail"]
    assert "SECRET-LINE-TEXT" not in r.text
    assert len(pushes(line)) == 1  # 不自動重送


@pytest.mark.parametrize("path", ["/v2/bot/info", "/v2/bot/message/quota", "/v2/bot/message/quota/consumption"])
@pytest.mark.parametrize("line_status,status,expect", [
    (401, 409, EXPIRED),
    (403, 403, "LINE 拒絕這次操作，請確認官方帳號的權限設定。"),
    (429, 429, "傳送太頻繁，或本月的訊息則數已用完，請稍後再試。"),
    (400, 502, UNAVAILABLE),   # 查詢沒有可改的內容，400 只能算 LINE 端異常
    (409, 502, UNAVAILABLE),   # 409 只在推播代表「已收過」，查詢遇到就是異常
    (500, 502, UNAVAILABLE),
])
def test_bot_errors_map_to_chinese_on_any_of_the_three_calls(client, line, path, line_status, status, expect):
    replace_path(line, path, httpx.Response(line_status, text=LINE_BODY))
    r = get_bot(client)
    assert (r.status_code, r.json()) == (status, {"detail": expect})
    assert "SECRET-LINE-TEXT" not in r.text


def test_push_2xx_with_unreadable_body_is_uncertain(client, line):
    # 為什麼重要：2xx 代表 LINE 多半已收下；讀不懂的回應不能說「沒送出」
    only_push(line, lambda r: httpx.Response(200, text="<html>oops</html>"))
    r = push(client)
    assert r.status_code == 502 and MAYBE_SENT in r.json()["detail"]


@pytest.mark.parametrize("exc,maybe", [
    (httpx.ConnectError("boom"), False),          # 連線根本沒建立：一定沒送出
    (httpx.ReadError("boom"), True),
    (httpx.RemoteProtocolError("boom"), True),
    (httpx.WriteError("boom"), True),
])
@pytest.mark.parametrize("action", ["push", "bot"])
def test_connection_errors_are_502(client, line, action, exc, maybe):
    def handler(request):
        raise exc

    if action == "push":
        only_push(line, handler)
    else:
        line.handler = handler
    r = push(client) if action == "push" else get_bot(client)
    assert r.status_code == 502
    detail = r.json()["detail"]
    if action == "bot":
        assert detail == UNAVAILABLE
    elif not maybe:  # 推播時連線沒建立：確定沒送出，要明說並帶 reason
        assert detail == {"message": UNAVAILABLE + NOT_SENT_TAIL, "reason": "not_written"}
    else:
        assert MAYBE_SENT in detail


@pytest.mark.parametrize("exc", [httpx.ReadTimeout("t"), httpx.WriteTimeout("t"), httpx.PoolTimeout("t")])
def test_push_timeout_is_504_and_limits_the_no_duplicate_claim(client, line, exc):
    # 為什麼重要：逾時不代表沒送出；訊息要說「可能已送出」，且「重按不會重複」只在沒重新整理、內容沒改的前提下成立
    def handler(request):
        raise exc

    only_push(line, handler)
    r = push(client)
    assert r.status_code == 504
    detail = r.json()["detail"]
    assert MAYBE_SENT in detail
    assert NODUP in detail
    assert len(pushes(line)) == 1


def test_bot_timeout_is_504_without_the_resend_hint(client, line):
    def handler(request):
        raise httpx.ReadTimeout("t")

    line.handler = handler
    r = get_bot(client)
    assert (r.status_code, r.json()) == (504, {"detail": "LINE 回應逾時，請稍後再試。"})


def test_total_time_limit_cuts_off_a_slow_push(client, line, monkeypatch):
    # 為什麼重要：每一段都沒逾時但整體很慢（滴水回應）時，也要在總時限內收手，不拖到平台的 60 秒
    monkeypatch.setattr(f_line, "TOTAL_TIMEOUT", 0.2)

    async def slow(request):
        await asyncio.sleep(5)
        return line_ok(request)

    only_push(line, slow)  # 查帳號很快、推播很慢：推播已經開始，結果不確定
    t0 = time.monotonic()
    r = push(client)
    assert time.monotonic() - t0 < 2
    assert r.status_code == 504 and MAYBE_SENT in r.json()["detail"]


def test_total_limit_spans_the_three_bot_queries(client, line, monkeypatch):
    # 為什麼重要：/line/bot 要打 3 次 LINE；若每次各算 20 秒，整體可到 60 秒而撞平台上限。
    # 每次 0.1 秒、總時限 0.25 秒：每次都沒逾時，但第 3 次要被截斷
    monkeypatch.setattr(f_line, "TOTAL_TIMEOUT", 0.25)

    async def slow(request):
        await asyncio.sleep(0.1)
        return line_ok(request)

    line.handler = slow
    t0 = time.monotonic()
    r = get_bot(client)
    assert time.monotonic() - t0 < 0.8
    assert (r.status_code, r.json()) == (504, {"detail": "LINE 回應逾時，請稍後再試。"})


def test_each_call_has_bounded_timeouts(client, client_timeouts, line):
    push(client)
    t = client_timeouts[-1]
    assert isinstance(t, httpx.Timeout)
    assert None not in (t.connect, t.read, t.write, t.pool)
    assert max(t.connect, t.read, t.write, t.pool) <= 15
    assert 0 < f_line.TOTAL_TIMEOUT <= 30  # 平台一般請求上限 60 秒，總時限要遠低於它


@pytest.mark.parametrize("stage", ["lookup", "push"])
def test_redirects_are_not_followed_and_token_goes_only_to_line(client, line, stage):
    # 為什麼重要：權杖只能送到 api.line.me；若跟隨轉址，被導去別的主機時 Authorization 會跟著出去。
    # 查帳號與推播各自都要守（只有其中一段跟隨轉址，權杖一樣會外流）
    at_stage(line, stage, lambda r: httpx.Response(302, headers={"Location": "https://evil.example.net/steal"}))
    r = push(client)
    assert r.status_code == 502
    assert {(req.url.scheme, req.url.host) for req in line.requests} == {("https", "api.line.me")}
    assert len(line.requests) == (1 if stage == "lookup" else 2)  # 沒有第二跳


def test_error_responses_are_distinguishable():
    # 前端與說明靠「狀態碼＋訊息」區分各種結果；兩種 409 一定要不同字串
    pairs = [(409, f_line.NEED_CONNECT), f_line.EXPIRED, f_line.FORBIDDEN, f_line.RATE_LIMITED,
             f_line.BAD_PUSH, f_line.UNAVAILABLE, f_line.TIMEOUT, f_line.PUSH_TIMEOUT]
    assert len(set(pairs)) == len(pairs)
    assert f_line.NEED_CONNECT == NEED_CONNECT and f_line.EXPIRED == (409, EXPIRED)
    assert 401 not in {p[0] for p in pairs}  # 401 留給平台的「登入過期」


# ---- 不外洩 ----

def at_stage(up, stage, handler):
    """stage＝lookup：只有查官方帳號那一支走 handler（推播不會被打到）；push：查帳號成功，只有推播那一支走 handler。"""
    if stage == "lookup":
        up.handler = lambda r: handler(r) if r.url.path == "/v2/bot/info" else line_ok(r)
    else:
        only_push(up, handler)


@pytest.mark.parametrize("stage", ["lookup", "push"])
def test_token_text_and_recipient_never_in_responses_or_logs(client, line, caplog, stage):
    # 為什麼重要：查帳號與推播是兩段不同的程式路徑，各有各的錯誤 log；只測其中一段，另一段多印一行就沒人發現。
    # 推播那一段才有收件人、內容與 retry key，所以兩段都要跑
    caplog.set_level(logging.DEBUG)
    results = [push(client), get_bot(client)]
    for status in (400, 401, 403, 404, 409, 429, 500):
        at_stage(line, stage, lambda r, s=status: httpx.Response(s, text=LINE_BODY))
        results += [push(client), get_bot(client)]

    def boom(request):
        raise httpx.ReadError("失敗 " + request.headers["Authorization"] + request.content.decode())

    at_stage(line, stage, boom)
    results += [push(client), get_bot(client)]
    for exc in (httpx.ReadTimeout("t " + TOKEN), httpx.ConnectError("c " + TOKEN), httpx.ConnectTimeout("c " + TOKEN)):
        def raiser(request, exc=exc):
            raise exc

        at_stage(line, stage, raiser)
        results += [push(client), get_bot(client)]
    for r in results:
        assert TOKEN not in r.text and "SECRET-LINE-TEXT" not in r.text
        assert TOKEN not in json.dumps(dict(r.headers))
        assert USER_ID not in r.text and RETRY_ID not in r.text and "明天下午三點開會" not in r.text
    for secret in (TOKEN, "Bearer", USER_ID, "明天下午三點開會", RETRY_ID, "SECRET-LINE-TEXT", BASIC_ID):
        assert secret not in caplog.text, secret


def test_copy_never_says_company_shared():
    # 為什麼重要：用哪個官方帳號由平台決定（員工有自己的就用個人的，沒有才用公司的）；
    # 寫成「公司共用」會誤導廠商與使用者以為一律是公司的帳號
    src = Path(f_line.__file__).read_text(encoding="utf-8")
    assert "公司共用" not in src and "公司的 LINE" not in src


def test_endless_read_reply_is_aborted_early_with_too_large(client, upstream):
    # 為什麼重要：回應若整份讀進記憶體才檢查，超大內容就能撐爆容器；讀取類呼叫要邊讀邊數，超過就中止並說內容太大
    stream = Endless()
    upstream.handler = lambda r: endless_reply(stream)
    r = get_bot(client)
    assert r.status_code == 502 and "太大" in r.json()["detail"]
    assert stream.sent <= f_line.MAX_BODY // stream.chunk + 2 and stream.closed


def test_endless_push_reply_is_uncertain_not_too_large(client, upstream):
    # 為什麼重要：推播請求已送出，回應太大只代表讀不到結果，訊息可能已送出；不能說成「內容太大」讓人直接重按
    stream = Endless()
    only_push(upstream, lambda r: endless_reply(stream))
    r = push(client)
    assert r.status_code == 502 and MAYBE_SENT in r.json()["detail"] and "太大" not in r.json()["detail"]
    assert stream.sent <= f_line.MAX_BODY // stream.chunk + 2


# ---- 傳送前核對官方帳號（平台在送出那一刻才決定用哪個帳號；訊息傳出後無法收回）----

NOT_SENT = "這次沒有傳送"


def detail_of(r):
    d = r.json()["detail"]
    return d if isinstance(d, dict) else {"message": d}


@pytest.mark.parametrize("basic_id", [
    None, "", 123, ["@123abcde"], {"a": 1}, True,
    "@" + "a" * 64,                       # 65 字
    "@123 abcde", " @123abcde", "@123abcde ", "@123\tabcde", "@123\nabcde", "@123\x00abcde", "@123\u3000abcde", "@123\u200babcde",
])
def test_push_rejects_bad_basic_id_without_calling_line(client, line, basic_id):
    # 為什麼重要：沒有可核對的帳號就不能送；格式不對必須在打 LINE 之前就擋下
    r = push(client, basic_id=basic_id)
    assert r.status_code == 400 and has_chinese(r.json()["detail"])
    assert line.requests == []


def test_push_accepts_basic_id_of_exactly_64_chars(client, line):
    replace_path(line, "/v2/bot/info", httpx.Response(200, json={**BOT_INFO, "basicId": "@" + "a" * 63}))
    assert push(client, basic_id="@" + "a" * 63).status_code == 200


@pytest.mark.parametrize("actual", ["@other999", "@123ABCDE", "@123abcde2", "123abcde", "@123abcd"])
def test_push_account_changed_is_409_and_never_calls_push(client, line, actual):
    # 為什麼重要：使用者在別的分頁換了 LINE 連線，這時訊息會從沒確認過的帳號傳出且無法收回；
    # 比對必須完全相同（大小寫、少一個字都算不同），不符時推播請求一個都不能發出
    replace_path(line, "/v2/bot/info", httpx.Response(200, json={**BOT_INFO, "basicId": actual}))
    r = push(client)
    assert r.status_code == 409
    d = r.json()["detail"]
    assert d["reason"] == "account_changed"
    assert "已經換了" in d["message"] and NOT_SENT in d["message"] and "核對" in d["message"]
    assert pushes(line) == []
    assert paths(line) == [("GET", "/v2/bot/info")]


def test_push_account_unchanged_sends_exactly_once(client, line):
    r = push(client)
    assert (r.status_code, r.json()) == (200, {"accepted": True})
    assert paths(line) == [("GET", "/v2/bot/info"), ("POST", PUSH)]


def test_lookup_and_push_use_the_same_token_from_this_request(client, line):
    # 為什麼重要：若查帳號用了別的權杖（例如上一次請求的），核對的就不是這次真正會送出的帳號
    t = "tok-this-request-ZZZZ"
    assert push(client, {**H, "X-Aip-Conn-line": t}).status_code == 200
    assert [(r.url.path, r.headers["Authorization"]) for r in line.requests] == [("/v2/bot/info", "Bearer " + t), (PUSH, "Bearer " + t)]


def test_account_changed_logs_neither_old_nor_new_account(client, line, caplog):
    caplog.set_level(logging.DEBUG)
    replace_path(line, "/v2/bot/info", httpx.Response(200, json={**BOT_INFO, "basicId": "@brandnew1", "displayName": "新帳號名稱"}))
    assert push(client).status_code == 409
    for secret in (BASIC_ID, "@brandnew1", "新帳號名稱", "測試官方帳號", TOKEN, USER_ID, RETRY_ID):
        assert secret not in caplog.text, secret
    r = push(client)
    assert "@brandnew1" not in r.text and "新帳號名稱" not in r.text  # 回應也不帶新帳號資料


@pytest.mark.parametrize("line_status,status,expect", [
    (403, 403, "LINE 拒絕這次操作，請確認官方帳號的權限設定。"),
    (429, 429, "查詢官方帳號時 LINE 回報傳送太頻繁，請稍後再試。"),
    (400, 502, UNAVAILABLE),
    (404, 502, UNAVAILABLE),
    (500, 502, UNAVAILABLE),
    (503, 502, UNAVAILABLE),
])
def test_lookup_failure_says_not_sent_with_reason_and_never_pushes(client, line, line_status, status, expect):
    # 為什麼重要：查帳號失敗時推播還沒發出，必須明說「這次沒有傳送」讓使用者放心重按，
    # 並帶 reason: not_written 讓前端不再補「可能已送出」；429 不能說成「本月則數用完」（那是推播才會有的原因）
    replace_path(line, "/v2/bot/info", httpx.Response(line_status, text=LINE_BODY))
    r = push(client)
    assert r.status_code == status
    d = r.json()["detail"]
    assert d == {"message": expect + "　這次沒有傳送。", "reason": "not_written"}
    assert "則數已用完" not in d["message"] and "SECRET-LINE-TEXT" not in r.text
    assert pushes(line) == []


def test_lookup_401_is_the_plain_expired_409_and_never_pushes(client, line):
    replace_path(line, "/v2/bot/info", httpx.Response(401, text=LINE_BODY))
    r = push(client)
    assert (r.status_code, r.json()) == (409, {"detail": EXPIRED})
    assert pushes(line) == []


@pytest.mark.parametrize("response", [
    httpx.Response(200, text="<html>oops</html>"),
    httpx.Response(200, json=["x"]),
    httpx.Response(200, json={"displayName": "x"}),
    httpx.Response(200, json={"basicId": 5}),
    httpx.Response(302, headers={"Location": "https://evil.example.net/x"}),
])
def test_lookup_unreadable_reply_says_not_sent(client, line, response):
    replace_path(line, "/v2/bot/info", response)
    r = push(client)
    assert r.status_code == 502
    assert detail_of(r)["reason"] == "not_written" and NOT_SENT in detail_of(r)["message"]
    assert pushes(line) == []


@pytest.mark.parametrize("exc", [httpx.ReadTimeout("t"), httpx.ConnectTimeout("t"), httpx.ConnectError("c"), httpx.ReadError("r"), httpx.RemoteProtocolError("p")])
def test_lookup_connection_failures_say_not_sent_and_are_not_504(client, line, exc):
    # 為什麼重要：前端共用層對 504 一律不讀內容，會把「確定沒送出」誤說成「可能已完成」，所以查帳號逾時要回 502
    def boom(request):
        raise exc

    line.handler = lambda r: boom(r) if r.url.path == "/v2/bot/info" else line_ok(r)
    r = push(client)
    assert r.status_code == 502
    assert detail_of(r)["reason"] == "not_written" and NOT_SENT in detail_of(r)["message"]
    assert pushes(line) == []


def test_lookup_timeout_message_says_timeout(client, line):
    def boom(request):
        raise httpx.ReadTimeout("t")

    line.handler = lambda r: boom(r) if r.url.path == "/v2/bot/info" else line_ok(r)
    assert "逾時" in detail_of(push(client))["message"]


def test_lookup_oversized_reply_says_not_sent(client, upstream):
    stream = Endless()
    upstream.handler = lambda r: endless_reply(stream) if r.url.path == "/v2/bot/info" else line_ok(r)
    r = push(client)
    assert r.status_code == 502 and "太大" in detail_of(r)["message"] and NOT_SENT in detail_of(r)["message"]
    assert [x for x in upstream.requests if x.url.path == PUSH] == []


def test_total_limit_during_lookup_says_not_sent_not_maybe_sent(client, line, monkeypatch):
    # 為什麼重要：總時限在查帳號時就到，推播根本沒開始，必須說「沒有傳送」（且不是 504）；說成「可能已送出」會讓人白白去確認
    monkeypatch.setattr(f_line, "TOTAL_TIMEOUT", 0.2)

    async def slow(request):
        await asyncio.sleep(5)
        return line_ok(request)

    line.handler = slow
    t0 = time.monotonic()
    r = push(client)
    assert time.monotonic() - t0 < 2
    d = detail_of(r)
    assert r.status_code == 502 and d["reason"] == "not_written" and NOT_SENT in d["message"] and MAYBE_SENT not in d["message"]
    assert pushes(line) == []


def test_total_limit_is_shared_by_lookup_and_push(client, line, monkeypatch):
    # 為什麼重要：兩步共用一個總時限（各 0.15 秒、總時限 0.25 秒：查帳號過了，推播被截斷＝可能已送出）
    monkeypatch.setattr(f_line, "TOTAL_TIMEOUT", 0.25)

    async def slow(request):
        await asyncio.sleep(0.15)
        return line_ok(request)

    line.handler = slow
    r = push(client)
    assert r.status_code == 504 and MAYBE_SENT in r.json()["detail"]
    assert len(pushes(line)) == 1


# ---- 推播步驟確定沒送出：照實說「這次沒有傳送」並帶 reason（前端據此不補「可能已送出」）----

@pytest.mark.parametrize("how,expect", [
    (httpx.ConnectError("boom"), UNAVAILABLE),
    (httpx.ConnectTimeout("t"), "LINE 回應逾時，請稍後再試。"),   # 是 TimeoutException 的子類，順序不對就會被說成「可能已送出」
    (httpx.Response(302, headers={"Location": "https://evil.example.net/x"}), UNAVAILABLE),
    (httpx.Response(404, text=LINE_BODY), UNAVAILABLE),
    (httpx.Response(413, text=LINE_BODY), UNAVAILABLE),
])
def test_push_never_started_says_not_sent_with_reason(client, line, how, expect):
    # 為什麼重要：連線沒建立、3xx、確定拒絕的 4xx 時訊息一定沒送出；說「可能已送出」會讓使用者白跑去確認，
    # 前端也會把它記成「結果不確定」，之後換帳號時多出錯誤的提醒。回 502（不是 504：前端共用層對 504 不讀內容）
    def handler(request):
        if isinstance(how, Exception):
            raise how
        return how

    only_push(line, handler)
    r = push(client)
    assert r.status_code == 502
    assert r.json()["detail"] == {"message": expect + NOT_SENT_TAIL, "reason": "not_written"}
    assert MAYBE_SENT not in r.text and "SECRET-LINE-TEXT" not in r.text
    assert len(pushes(line)) == 1


def test_push_read_timeout_still_says_maybe_sent(client, line):
    # 對照：請求已送出才逾時（ReadTimeout）仍是「可能已送出」，不能被上面的 ConnectTimeout 規則吃掉
    def boom(request):
        raise httpx.ReadTimeout("t")

    only_push(line, boom)
    r = push(client)
    assert r.status_code == 504 and MAYBE_SENT in r.json()["detail"]
