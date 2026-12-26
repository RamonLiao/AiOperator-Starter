"""cap.py：五種平台能力共用的呼叫與錯誤對應。扣點說明的判斷只在這裡，各能力檔不重做。"""
import asyncio
import re

import httpx
import pytest
from fastapi import HTTPException
from starlette.requests import Request

pytest.importorskip("backend.cap")
from backend.cap import cap  # noqa: E402


def make_request(token="tok-1") -> Request:
    headers = [(b"x-aip-mid", b"1001"), (b"x-aip-staffid", b"7")]
    if token:
        headers.append((b"x-aip-callback-token", token.encode()))
    return Request({"type": "http", "headers": headers})


def call(kind="search", body=None, timeout=140.0, token="tok-1"):
    return asyncio.run(cap(make_request(token), kind, body if body is not None else {"q": "x"}, timeout))


def fail(**kw) -> HTTPException:
    with pytest.raises(HTTPException) as e:
        call(**kw)
    return e.value


def platform(status, error=None, **extra):
    body = {"error": error, **extra} if error else extra
    return lambda req: httpx.Response(status, json=body)


def test_posts_body_verbatim_with_this_requests_token_and_no_identity(upstream):
    # 為什麼重要：平台對多餘欄位回 422；身分欄位若進 body 等於把員工資料送給第三方
    upstream.handler = lambda req: httpx.Response(200, json={"hits": []})
    out = call("search", {"q": "咖啡", "count": 5}, token="tok-A")
    assert out == {"hits": []}
    req = upstream.requests[0]
    assert req.method == "POST" and req.url.path == "/cap/search"
    import json
    assert json.loads(req.content) == {"q": "咖啡", "count": 5}
    assert req.headers["X-Aip-Callback-Token"] == "tok-A"
    assert not [k for k in req.headers if k.lower() in ("x-aip-mid", "x-aip-staffid")]


def test_unknown_kind_is_rejected_before_any_request(upstream):
    # 為什麼重要：kind 會組進網址，不能讓呼叫端傳任意路徑
    upstream.handler = platform(200)
    with pytest.raises(ValueError):
        call("../kv/x")
    assert upstream.requests == []


def test_missing_token_is_503_and_nothing_sent(upstream):
    upstream.handler = platform(200)
    assert fail(token=None).status_code == 503
    assert upstream.requests == []


def test_timeout_argument_is_what_the_client_uses(upstream, client_timeouts):
    upstream.handler = lambda req: httpx.Response(200, json={})
    call(timeout=50.0)
    assert client_timeouts == [50.0]


# (平台狀態, 平台代碼, 對外狀態, 該不該說「不會扣點」)
NO_CHARGE = [
    (402, "insufficient_points", 402),
    (402, "request_limit", 402),
    (402, "daily_limit", 402),
    (429, "call_limit", 429),
    (429, "busy", 429),
    (400, "blocked_target", 400),
    (400, "input_too_long", 400),
    (400, "bad_image", 400),
    (503, "unavailable", 503),
    (403, "forbidden_source", 502),
    (413, "body_too_large", 502),
    (422, "invalid_body", 502),
    (410, "request_closed", 502),
    (400, "model_not_allowed", 502),
    (400, "model_unsupported", 502),
    (400, "model_retired", 502),
    (400, "image_too_large", 400),
    (403, "url_not_allowed", 403),
    (400, "personal_data_in_query", 400),
]
MAYBE_CHARGED = [
    (502, "upstream", 502),
    (504, "timeout", 504),
    (500, "something_new", 502),
    (400, "bad_request", 502),
]


@pytest.mark.parametrize("status,code,expected", NO_CHARGE)
def test_errors_before_upstream_say_no_charge(upstream, status, code, expected):
    # 為什麼重要：只有確定沒呼叫上游的錯誤才能承諾「不會扣點」
    upstream.handler = platform(status, code)
    e = fail()
    assert e.status_code == expected
    assert "不會扣點" in e.detail and "可能已扣" not in e.detail


@pytest.mark.parametrize("status,code,expected", MAYBE_CHARGED)
def test_errors_after_upstream_may_have_charged(upstream, status, code, expected):
    # 為什麼重要：上游已被呼叫時平台照實際或上限收費，說「不會扣點」是騙人
    upstream.handler = platform(status, code)
    e = fail()
    assert e.status_code == expected
    assert "可能已扣" in e.detail and "不會扣點" not in e.detail


def test_invalid_token_becomes_503_relogin_without_charge_claim(upstream):
    upstream.handler = platform(401, "invalid_token")
    e = fail()
    assert e.status_code == 503
    assert e.detail == "登入狀態已過期，請重新整理頁面後再操作一次。"


@pytest.mark.parametrize("status,code,_", NO_CHARGE + MAYBE_CHARGED)
def test_messages_are_chinese_without_codes(upstream, status, code, _):
    upstream.handler = platform(status, code)
    text = fail().detail
    assert code not in text
    assert not re.search(r"[A-Za-z]+_[A-Za-z]+", text)
    assert re.search(r"[一-鿿]", text)


def test_platform_text_is_never_forwarded(upstream):
    # 為什麼重要：上游錯誤原文可能含內部資訊；只轉我們自己的中文
    upstream.handler = platform(502, "upstream", detail="RAW-SECRET-TEXT", message="RAW-SECRET-TEXT")
    assert "RAW-SECRET-TEXT" not in fail().detail


def test_timeout_and_read_break_may_have_charged_but_connect_failure_did_not(monkeypatch, upstream):
    def raiser(exc):
        def h(req):
            raise exc
        return h

    upstream.handler = raiser(httpx.ReadTimeout("x"))
    e = fail()
    assert e.status_code == 504 and "可能已扣" in e.detail
    upstream.handler = raiser(httpx.ReadError("x"))
    e = fail()
    assert e.status_code == 502 and "可能已扣" in e.detail
    upstream.handler = raiser(httpx.ConnectError("x"))
    e = fail()
    assert e.status_code == 503 and "不會扣點" in e.detail


@pytest.mark.parametrize("make", [
    lambda req: httpx.Response(200, content=b"not json"),
    lambda req: httpx.Response(200, json=["list"]),
])
def test_200_that_is_not_an_object_is_502_maybe_charged(upstream, make):
    # 為什麼重要：能力費已發生但沒有可用結果，不能說沒扣
    upstream.handler = make
    e = fail()
    assert e.status_code == 502 and "可能已扣" in e.detail


@pytest.mark.parametrize("kind,expect_no_charge", [("fetch", True), ("llm", False), ("search", False), ("places", False), ("ocr", False)])
def test_upstream_failure_wording_depends_on_kind(upstream, kind, expect_no_charge):
    # 為什麼重要：只有 fetch 的能力費為 0，其餘能力逾時後平台照上限收費
    upstream.handler = platform(504, "timeout")
    detail = fail(kind=kind).detail
    assert ("不會扣點" in detail) is expect_no_charge
    assert ("可能已扣" in detail) is (not expect_no_charge)
