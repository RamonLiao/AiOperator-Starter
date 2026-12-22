import json

import httpx
import pytest
from conftest import H

OK = {"url": "https://a.example", "final_url": "https://a.example/home", "status": 200,
      "content_type": "text/html", "text": "<b>hi</b>"}


def reply(req, body=None, status=200):
    return httpx.Response(status, json=OK if body is None else body)


def test_sends_exact_body_and_returns_text_unchanged(client, upstream):
    # 為什麼重要：網頁文字原樣回傳（前端當純文字顯示），後端不解析、不清理 HTML
    upstream.handler = reply
    r = client.post("/fetch", json={"url": " https://a.example "}, headers=H)
    assert r.status_code == 200
    assert r.json() == {"final_url": "https://a.example/home", "status": 200, "content_type": "text/html", "text": "<b>hi</b>"}
    req = upstream.requests[0]
    assert req.url.path == "/cap/fetch"
    assert json.loads(req.content) == {"url": "https://a.example"}


def test_uses_50_second_timeout_because_fetch_has_no_cap_est(client, upstream, client_timeouts):
    # 為什麼重要：沒填 cap_est_usd 時平台只等 60 秒，呼叫端要先逾時才能回帶說明的錯誤
    upstream.handler = reply
    client.post("/fetch", json={"url": "https://a.example"}, headers=H)
    assert client_timeouts == [50]


@pytest.mark.parametrize("body", [
    {}, {"url": ""}, {"url": "   "}, {"url": "ftp://a.example"}, {"url": "a.example"},
    {"url": "javascript:alert(1)"}, {"url": "file:///etc/passwd"}, {"url": "HTTPS//a"},
    {"url": "https://" + "a" * 2041}, {"url": 5}, {"url": None},
    {"url": "https://a.example", "mid": 1}, {"url": "https://a.example/\nx"},
])
def test_bad_input_is_400_before_any_platform_call(client, upstream, body):
    upstream.handler = reply
    assert client.post("/fetch", json=body, headers=H).status_code == 400
    assert upstream.requests == []


def test_boundary_2048_chars_is_accepted(client, upstream):
    upstream.handler = reply
    url = "https://" + "a" * 2040
    assert len(url) == 2048
    assert client.post("/fetch", json={"url": url}, headers=H).status_code == 200


@pytest.mark.parametrize("body", [{}, {"text": 5}, {"final_url": "x", "status": 200}, {"text": "x", "final_url": "x", "status": "200"}])
def test_200_with_missing_fields_is_502(client, upstream, body):
    upstream.handler = lambda req: reply(req, body)
    r = client.post("/fetch", json={"url": "https://a.example"}, headers=H)
    assert r.status_code == 502 and "不會扣點" in r.json()["detail"] and "可能已扣" not in r.json()["detail"]


def test_blocked_target_is_400_chinese_no_charge(client, upstream):
    upstream.handler = lambda req: reply(req, {"error": "blocked_target"}, 400)
    r = client.post("/fetch", json={"url": "http://127.0.0.1"}, headers=H)
    assert r.status_code == 400
    assert "不會扣點" in r.json()["detail"] and "blocked_target" not in r.json()["detail"]


def _err(client, upstream, handler):
    upstream.handler = handler
    r = client.post("/fetch", json={"url": "https://a.example"}, headers=H)
    return r.status_code, r.json()["detail"]


def test_every_failure_says_no_charge_because_fetch_is_free(client, upstream):
    # 為什麼重要：fetch 能力費為 0，項目費只在後端回 2xx 時收；後端回任何錯誤都一定沒扣，說「可能已扣」是嚇人又不實
    def boom(exc):
        def h(req):
            raise exc
        return h

    cases = [
        (boom(httpx.ReadTimeout("x")), 504),
        (boom(httpx.ReadError("x")), 502),
        (boom(httpx.ConnectError("x")), 503),
        (lambda req: reply(req, {"error": "upstream"}, 502), 502),
        (lambda req: reply(req, {"error": "timeout"}, 504), 504),
        (lambda req: reply(req, {"error": "brand_new_code"}, 500), 502),
        (lambda req: httpx.Response(200, content=b"not json"), 502),
        (lambda req: reply(req, {}), 502),
    ]
    for handler, status in cases:
        got, detail = _err(client, upstream, handler)
        assert got == status
        assert "不會扣點" in detail and "可能已扣" not in detail


def test_other_kinds_timeout_still_says_maybe_charged_as_contrast(upstream):
    # 對照：fetch 以外的能力（有能力費）逾時，仍不能承諾沒扣。
    # 直接呼叫共用的 cap()，不經任何能力的路由：只挑 fetch 時 /llm 等路由不存在，測試不能依賴它們
    import asyncio

    from fastapi import HTTPException
    from starlette.requests import Request

    from backend.cap import cap

    def boom(req):
        raise httpx.ReadTimeout("x")
    upstream.handler = boom
    req = Request({"type": "http", "headers": [(b"x-aip-callback-token", b"tok-1")]})
    with pytest.raises(HTTPException) as e:
        asyncio.run(cap(req, "search", {"q": "x"}, 10.0))
    assert e.value.status_code == 504 and "可能已扣" in e.value.detail
