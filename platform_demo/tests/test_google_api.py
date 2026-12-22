"""Google 共用層：權杖檢查與 google_call 的錯誤對應、逾時、不重試、不洩漏。"""
import asyncio
import importlib.util
import logging

import httpx
import pytest
from conftest import Endless, endless_reply
from fastapi import HTTPException
from starlette.requests import Request

from backend import google_api
from backend.google_api import google_call, google_token

TOKEN = "ya.SECRET-TOKEN-VALUE-A"
GOOGLE_TEXT = "SECRET-GOOGLE-ORIGINAL-TEXT"
URL = "https://sheets.googleapis.com/v4/spreadsheets/abc"


def req(headers):
    return Request({"type": "http", "headers": [(k.lower().encode(), v) for k, v in headers]})


def run(coro):
    return asyncio.run(coro)


def call_err(upstream, handler, **kw):
    upstream.handler = handler
    with pytest.raises(HTTPException) as e:
        run(google_call(TOKEN, "GET", URL, **kw))
    return e.value


def reply(status, body=None):
    return lambda r: httpx.Response(status, json=body if body is not None else {"error": {"message": GOOGLE_TEXT}})


# ---------- google_token ----------

def test_token_returned_when_well_formed():
    assert google_token(req([("X-Aip-Conn-Google", TOKEN.encode())])) == TOKEN


@pytest.mark.parametrize("raw", [None, b"", b"   ", b"a b", b"\xe4\xb8\xad", b"x" * 4097])
def test_token_missing_or_malformed_is_409(raw):
    # 為什麼重要：直接打後端時不能拿空的或亂格式的權杖去呼叫 Google；也避免 httpx 組標頭時丟 500
    headers = [] if raw is None else [("X-Aip-Conn-Google", raw)]
    with pytest.raises(HTTPException) as e:
        google_token(req(headers))
    assert e.value.status_code == 409 and e.value.detail == "請先連結 Google"


# ---------- 請求本身 ----------

def test_sends_bearer_once_and_returns_json(upstream):
    upstream.handler = reply(200, {"ok": 1})
    assert run(google_call(TOKEN, "GET", URL, params={"a": "b"})) == {"ok": 1}
    assert len(upstream.requests) == 1
    r = upstream.requests[0]
    assert r.headers["Authorization"] == "Bearer " + TOKEN and r.url.params["a"] == "b"


def test_caller_cannot_override_authorization(upstream):
    upstream.handler = reply(200, {})
    run(google_call(TOKEN, "GET", URL, headers={"Authorization": "Bearer other"}))
    assert upstream.requests[0].headers["Authorization"] == "Bearer " + TOKEN


@pytest.mark.parametrize("url", [
    "http://sheets.googleapis.com/v4/x",
    "https://evil.example/v4/x",
    "https://sheets.googleapis.com.evil.example/v4/x",
    "https://sheets.googleapis.com@evil.example/v4/x",
    "https://evil.example/.googleapis.com/x",
    "https://googleapis.com/x",
])
def test_token_never_sent_to_non_google_host(upstream, url):
    # 為什麼重要：權杖是使用者的 Google 登入憑證，送錯主機等於交給別人
    upstream.handler = reply(200, {})
    with pytest.raises(ValueError):
        run(google_call(TOKEN, "GET", url))
    assert upstream.requests == []


def test_timeouts_are_10_seconds_each_and_20_in_total(upstream, client_timeouts):
    upstream.handler = reply(200, {})
    run(google_call(TOKEN, "GET", URL))
    assert client_timeouts == [httpx.Timeout(10.0)]
    assert google_api.TOTAL_TIMEOUT == 20.0


def test_total_timeout_is_enforced(upstream, monkeypatch):
    # 為什麼重要：單次 10 秒擋不住「慢慢滴」的回應，總時限要在平台 60 秒之前先回說明
    monkeypatch.setattr(google_api, "TOTAL_TIMEOUT", 0.05)

    async def slow(r):
        await asyncio.sleep(1)
        return httpx.Response(200, json={})

    e = call_err(upstream, slow)
    assert e.status_code == 504


def test_redirect_is_not_followed(upstream):
    upstream.handler = lambda r: httpx.Response(302, headers={"Location": "https://evil.example/x"})
    e = call_err(upstream, upstream.handler)
    assert e.status_code == 502 and len(upstream.requests) == 1


# ---------- 錯誤對應 ----------

@pytest.mark.parametrize("status,reason,expect_status,expect_text", [
    (401, None, 409, "Google 授權已失效，請重新連結 Google 後再試"),
    (403, "userRateLimitExceeded", 429, "限制呼叫次數"),
    (403, "rateLimitExceeded", 429, "限制呼叫次數"),
    (403, "dailyLimitExceeded", 429, "限制呼叫次數"),
    (403, "storageQuotaExceeded", 507, "空間不足"),
    (403, "insufficientPermissions", 403, "拒絕"),
    (403, None, 403, "拒絕"),
    (404, None, 404, "找不到"),
    (400, None, 400, "不接受"),
    (429, None, 429, "限制呼叫次數"),
    (500, None, 502, "暫時無法使用"),
    (503, None, 502, "暫時無法使用"),
    (418, None, 502, "暫時無法使用"),
])
def test_google_error_mapping(upstream, status, reason, expect_status, expect_text):
    body = {"error": {"message": GOOGLE_TEXT, "errors": [{"reason": reason, "message": GOOGLE_TEXT}]}} if reason else None
    e = call_err(upstream, reply(status, body))
    assert e.status_code == expect_status
    assert expect_text in e.detail
    assert GOOGLE_TEXT not in e.detail and TOKEN not in e.detail


def test_403_with_unreadable_body_is_plain_403(upstream):
    e = call_err(upstream, lambda r: httpx.Response(403, text="<html>" + GOOGLE_TEXT))
    assert e.status_code == 403 and GOOGLE_TEXT not in e.detail


def test_timeout_is_504_and_not_retried(upstream):
    def boom(r):
        raise httpx.ReadTimeout("x")

    e = call_err(upstream, boom)
    assert e.status_code == 504 and "逾時" in e.detail
    assert len(upstream.requests) == 1


def test_connect_failure_is_502_and_never_uses_uncertain_text(upstream):
    # 為什麼重要：連線沒建立＝請求根本沒送出，說「可能已經寫入」會誤導使用者
    def boom(r):
        raise httpx.ConnectError("x")

    e = call_err(upstream, boom, uncertain="可能已經寫入")
    assert e.status_code == 502 and "可能已經寫入" not in e.detail


@pytest.mark.parametrize("handler,status", [
    (lambda r: (_ for _ in ()).throw(httpx.ReadTimeout("x")), 504),
    (lambda r: httpx.Response(500, json={}), 502),
    (lambda r: httpx.Response(503, text=GOOGLE_TEXT), 502),
    (lambda r: (_ for _ in ()).throw(httpx.ReadError("x")), 502),
    (lambda r: httpx.Response(200, text="not json " + GOOGLE_TEXT), 502),
])
def test_uncertain_text_replaces_message_for_timeout_and_5xx(upstream, handler, status):
    # 為什麼重要：寫入請求逾時或 5xx 時 Google 可能已執行；重送會重複，所以訊息要叫使用者先確認
    e = call_err(upstream, handler, uncertain="這筆可能已經寫入，請先確認")
    assert e.status_code == status and e.detail == "這筆可能已經寫入，請先確認"
    assert len(upstream.requests) == 1


@pytest.mark.parametrize("status", [400, 401, 403, 404, 429])
def test_uncertain_not_used_for_definite_client_errors(upstream, status):
    e = call_err(upstream, reply(status), uncertain="這筆可能已經寫入，請先確認")
    assert "可能已經寫入" not in e.detail


def test_2xx_non_object_is_502(upstream):
    e = call_err(upstream, lambda r: httpx.Response(200, json=[1]))
    assert e.status_code == 502


def test_no_token_or_google_text_in_logs(upstream, caplog):
    # 為什麼重要：log 會被集中保存，權杖與 Google 原文都不能進去
    caplog.set_level(logging.DEBUG)
    leaky = [lambda r, e=e: (_ for _ in ()).throw(e) for e in (httpx.ReadTimeout(TOKEN + GOOGLE_TEXT), httpx.ReadError(TOKEN + GOOGLE_TEXT))]
    for handler in (reply(500), reply(403), *leaky):
        call_err(upstream, handler)
    assert TOKEN not in caplog.text and GOOGLE_TEXT not in caplog.text
    assert caplog.text  # 守衛：確實有記到 log，不是空字串假綠


# ---------- 回應大小上限 ----------

def test_read_call_aborts_endless_reply_and_says_too_large(upstream):
    # 為什麼重要：一份超大的試算表若整份讀進記憶體，同時幾次就能讓只有 256MB 的容器重啟；一定要邊讀邊數、超過就中止
    stream = Endless()
    e = call_err(upstream, lambda r: endless_reply(stream))
    assert e.status_code == 502 and "太大" in e.detail and "可能已" not in e.detail
    assert stream.sent <= google_api.MAX_BODY // stream.chunk + 2 and stream.closed
    assert len(upstream.requests) == 1


def test_write_call_over_limit_is_uncertain_not_too_large(upstream):
    # 為什麼重要：寫入請求已經送出，回應太大只代表讀不到結果，不代表沒寫入；要說「可能已完成」，不能說可以直接重試
    stream = Endless()
    e = call_err(upstream, lambda r: endless_reply(stream), uncertain="這筆可能已經寫入，請先確認")
    assert e.status_code == 502 and e.detail == "這筆可能已經寫入，請先確認"
    assert stream.sent <= google_api.MAX_BODY // stream.chunk + 2


def test_reply_at_the_limit_still_works(upstream):
    body = b'{"v": "' + b"a" * (google_api.MAX_BODY - 20) + b'"}'
    assert len(body) <= google_api.MAX_BODY
    upstream.handler = lambda r: httpx.Response(200, content=body, headers={"Content-Type": "application/json"})
    assert run(google_call(TOKEN, "GET", URL))["v"].startswith("aaa")


# ---------- accept：呼叫端明確接受的狀態 ----------

def test_accept_returns_marker_for_listed_status_only(upstream):
    # 為什麼重要：日曆建立時 409＝同一個行程 id 已存在＝上次其實建好了；其他狀態與沒列出的 409 仍照舊當錯誤
    upstream.handler = lambda r: httpx.Response(409, text=GOOGLE_TEXT)
    got = run(google_call(TOKEN, "POST", URL, accept=(409,)))
    assert isinstance(got, google_api.Accepted) and got.status == 409 and dict(got) == {}
    e = call_err(upstream, lambda r: httpx.Response(409, text=GOOGLE_TEXT))
    assert e.status_code == 502 and GOOGLE_TEXT not in e.detail
    upstream.handler = reply(404)
    with pytest.raises(HTTPException) as ei:
        run(google_call(TOKEN, "POST", URL, accept=(409,)))
    assert ei.value.status_code == 404


def test_accept_does_not_change_normal_success(upstream):
    upstream.handler = reply(200, {"id": "x"})
    got = run(google_call(TOKEN, "POST", URL, accept=(409,)))
    assert got == {"id": "x"} and not isinstance(got, google_api.Accepted)
