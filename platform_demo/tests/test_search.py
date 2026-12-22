import json

import httpx
import pytest
from conftest import H

OK = {"hits": [{"title": "T", "url": "https://a.example/x", "snippet": "S", "secret": 1}]}


def reply(req, body=OK, status=200):
    return httpx.Response(status, json=body)


def test_sends_exact_body_without_identity_and_returns_whitelisted_hits(client, upstream):
    # 為什麼重要：平台對多餘欄位回 422；身分欄位進 body 會送給第三方搜尋服務
    upstream.handler = reply
    r = client.post("/search", json={"q": "  台北 咖啡 "}, headers=H)
    assert r.status_code == 200
    assert r.json() == {"hits": [{"title": "T", "url": "https://a.example/x", "snippet": "S"}]}
    req = upstream.requests[0]
    assert req.url.path == "/cap/search"
    assert json.loads(req.content) == {"q": "台北 咖啡", "count": 5}
    assert req.headers["X-Aip-Callback-Token"] == "tok-1"


def test_uses_140_second_timeout(client, upstream, client_timeouts):
    upstream.handler = reply
    client.post("/search", json={"q": "x"}, headers=H)
    assert client_timeouts == [140]


@pytest.mark.parametrize("body", [
    {}, {"q": ""}, {"q": "   "}, {"q": "a" * 201}, {"q": 5}, {"q": None}, {"q": ["a"]},
    {"q": "ok", "count": 10}, {"q": "ok", "mid": 1}, {"q": "a\x00b"},
])
def test_bad_input_is_400_before_any_platform_call(client, upstream, body):
    # 為什麼重要：每次呼叫都會扣點，不合法的輸入不能燒到平台
    upstream.handler = reply
    r = client.post("/search", json=body, headers=H)
    assert r.status_code == 400
    assert upstream.requests == []


def test_boundary_200_chars_is_accepted(client, upstream):
    upstream.handler = reply
    assert client.post("/search", json={"q": "字" * 200}, headers=H).status_code == 200


@pytest.mark.parametrize("body", [{"hits": "x"}, {}, {"hits": [{"title": "T"}]}, {"hits": ["s"]}])
def test_200_with_missing_fields_is_502_maybe_charged(client, upstream, body):
    upstream.handler = lambda req: reply(req, body)
    r = client.post("/search", json={"q": "x"}, headers=H)
    assert r.status_code == 502 and "可能已扣" in r.json()["detail"]


def test_empty_hits_is_a_valid_answer(client, upstream):
    upstream.handler = lambda req: reply(req, {"hits": []})
    assert client.post("/search", json={"q": "x"}, headers=H).json() == {"hits": []}


def test_cap_error_maps_to_chinese(client, upstream):
    upstream.handler = lambda req: reply(req, {"error": "daily_limit"}, 402)
    r = client.post("/search", json={"q": "x"}, headers=H)
    assert r.status_code == 402 and "不會扣點" in r.json()["detail"]
