import base64
import json

import httpx
import pytest
from conftest import H

B64 = base64.b64encode(b"\xff\xd8\xff-fake-jpeg").decode()


def reply(req, body=None, status=200):
    return httpx.Response(status, json={"pages": [{"text": "發票 123"}]} if body is None else body)


def test_sends_exact_body_with_deidentify_and_returns_text(client, upstream):
    # 為什麼重要：deidentify 必須是 true（身分證、手機、Email 先遮罩）；只送一張
    upstream.handler = reply
    r = client.post("/ocr", json={"b64": B64, "mime": "image/jpeg"}, headers=H)
    assert r.status_code == 200 and r.json() == {"text": "發票 123"}
    req = upstream.requests[0]
    assert req.url.path == "/cap/ocr"
    assert json.loads(req.content) == {"images": [{"b64": B64, "mime": "image/jpeg"}], "deidentify": True}


def test_uses_140_second_timeout(client, upstream, client_timeouts):
    upstream.handler = reply
    client.post("/ocr", json={"b64": B64, "mime": "image/jpeg"}, headers=H)
    assert client_timeouts == [140]


@pytest.mark.parametrize("body", [
    {}, {"b64": B64}, {"mime": "image/jpeg"},
    {"b64": "", "mime": "image/jpeg"}, {"b64": B64, "mime": "image/gif"}, {"b64": B64, "mime": "text/html"},
    {"b64": B64 + "\n", "mime": "image/jpeg"}, {"b64": "!!!not base64!!!", "mime": "image/jpeg"},
    {"b64": "A" * 240004, "mime": "image/jpeg"}, {"b64": 5, "mime": "image/jpeg"}, {"b64": B64, "mime": None},
    {"b64": B64, "mime": "image/jpeg", "deidentify": False}, {"b64": B64, "mime": "image/jpeg", "mid": 1},
    {"images": [{"b64": B64, "mime": "image/jpeg"}]},
])
def test_bad_input_is_400_before_any_platform_call(client, upstream, body):
    upstream.handler = reply
    assert client.post("/ocr", json=body, headers=H).status_code == 400
    assert upstream.requests == []


@pytest.mark.parametrize("mime", [["image/jpeg"], {"a": 1}, 5, True, 1.5])
def test_non_string_mime_is_400_not_500(client, upstream, mime):
    # 為什麼重要：mime 是陣列或物件時，拿去查集合會丟 TypeError（不可雜湊）而變成 500
    upstream.handler = reply
    assert client.post("/ocr", json={"b64": B64, "mime": mime}, headers=H).status_code == 400
    assert upstream.requests == []


def test_boundary_240000_chars_is_accepted(client, upstream):
    upstream.handler = reply
    big = "A" * 240000
    assert client.post("/ocr", json={"b64": big, "mime": "image/jpeg"}, headers=H).status_code == 200


def test_png_is_accepted(client, upstream):
    upstream.handler = reply
    assert client.post("/ocr", json={"b64": B64, "mime": "image/png"}, headers=H).status_code == 200


@pytest.mark.parametrize("body", [{}, {"pages": []}, {"pages": "x"}, {"pages": [{}]}, {"pages": [{"text": 5}]}, {"pages": ["s"]}])
def test_200_with_missing_fields_is_502_maybe_charged(client, upstream, body):
    upstream.handler = lambda req: reply(req, body)
    r = client.post("/ocr", json={"b64": B64, "mime": "image/jpeg"}, headers=H)
    assert r.status_code == 502 and "可能已扣" in r.json()["detail"]


def test_empty_text_page_is_a_valid_answer(client, upstream):
    # 為什麼重要：圖上沒有字是正常結果，不是錯誤
    upstream.handler = lambda req: reply(req, {"pages": [{"text": ""}]})
    assert client.post("/ocr", json={"b64": B64, "mime": "image/jpeg"}, headers=H).json() == {"text": ""}


def test_bad_image_is_400_chinese_no_charge(client, upstream):
    upstream.handler = lambda req: reply(req, {"error": "bad_image"}, 400)
    r = client.post("/ocr", json={"b64": B64, "mime": "image/jpeg"}, headers=H)
    assert r.status_code == 400
    assert "不會扣點" in r.json()["detail"] and "bad_image" not in r.json()["detail"]


def test_image_content_is_not_logged(client, upstream, caplog):
    # 為什麼重要：圖片與辨識出的文字是使用者內容，不寫 log
    import logging
    caplog.set_level(logging.DEBUG)
    upstream.handler = reply
    client.post("/ocr", json={"b64": B64, "mime": "image/jpeg"}, headers=H)
    assert B64 not in caplog.text and "發票 123" not in caplog.text
