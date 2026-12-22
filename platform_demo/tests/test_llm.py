import json

import httpx
import pytest
from conftest import H


def reply(req, body=None, status=200):
    return httpx.Response(status, json={"output_text": "你好", "usage": {}, "model": "m"} if body is None else body)


def test_sends_exact_body_and_returns_output_text(client, upstream):
    # 為什麼重要：max_output_tokens 固定 1000，cap_est_usd 才估得準；多送欄位平台回 422
    upstream.handler = reply
    r = client.post("/llm", json={"text": "請問今天天氣"}, headers=H)
    assert r.status_code == 200 and r.json() == {"output_text": "你好"}
    req = upstream.requests[0]
    assert req.url.path == "/cap/llm"
    assert json.loads(req.content) == {"input": "請問今天天氣", "max_output_tokens": 1000}


def test_multiline_text_is_allowed(client, upstream):
    upstream.handler = reply
    assert client.post("/llm", json={"text": "第一行\n第二行"}, headers=H).status_code == 200
    assert json.loads(upstream.requests[0].content)["input"] == "第一行\n第二行"


def test_uses_140_second_timeout(client, upstream, client_timeouts):
    upstream.handler = reply
    client.post("/llm", json={"text": "x"}, headers=H)
    assert client_timeouts == [140]


@pytest.mark.parametrize("body", [
    {}, {"text": ""}, {"text": "  \n "}, {"text": "a" * 4001}, {"text": 5}, {"text": None},
    {"text": "x", "model": "gpt"}, {"text": "x", "max_output_tokens": 4000}, {"text": "x", "staffid": 1},
])
def test_bad_input_is_400_before_any_platform_call(client, upstream, body):
    upstream.handler = reply
    assert client.post("/llm", json=body, headers=H).status_code == 400
    assert upstream.requests == []


def test_boundary_4000_chars_is_accepted(client, upstream):
    upstream.handler = reply
    assert client.post("/llm", json={"text": "a" * 4000}, headers=H).status_code == 200


@pytest.mark.parametrize("body", [{}, {"output_text": 5}])
def test_200_without_usable_text_is_502_maybe_charged(client, upstream, body):
    upstream.handler = lambda req: reply(req, body)
    r = client.post("/llm", json={"text": "x"}, headers=H)
    assert r.status_code == 502 and "可能已扣" in r.json()["detail"]


@pytest.mark.parametrize("body", [{"output_text": ""}, {"output_text": "  \n"}])
def test_empty_answer_says_too_long_or_complex_not_service_error(client, upstream, body):
    # 為什麼重要：模型的思考可能用完輸出上限而沒有答案，點數已扣；說「服務異常」會讓人不斷重試、重複扣點
    upstream.handler = lambda req: reply(req, body)
    r = client.post("/llm", json={"text": "x"}, headers=H)
    d = r.json()["detail"]
    assert r.status_code == 502 and "答案太長或問題太複雜" in d and "可能已扣" in d and "改短或拆開" in d
    assert "服務" not in d


def test_input_too_long_from_platform_is_400_no_charge(client, upstream):
    upstream.handler = lambda req: reply(req, {"error": "input_too_long"}, 400)
    r = client.post("/llm", json={"text": "x"}, headers=H)
    assert r.status_code == 400 and "不會扣點" in r.json()["detail"]


def test_timeout_says_maybe_charged(client, upstream):
    def boom(req):
        raise httpx.ReadTimeout("x")
    upstream.handler = boom
    r = client.post("/llm", json={"text": "x"}, headers=H)
    assert r.status_code == 504 and "可能已扣" in r.json()["detail"]
