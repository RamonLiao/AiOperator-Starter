import json

import httpx
import pytest
from conftest import H

PLACE = {"name": "A 咖啡", "address": "台北市", "rating": 4.5, "review_count": 10,
         "google_maps_url": "https://maps.example/x", "phone": "02-1", "place_id": "p1", "latitude": 1.0}
BODY = {"keyword": "咖啡", "location": "台北"}


def reply(req, body=None, status=200):
    return httpx.Response(status, json={"places": [PLACE]} if body is None else body, )


def test_sends_exact_body_and_returns_whitelisted_fields(client, upstream):
    # 為什麼重要：只回畫面用得到的欄位；座標、place_id 不必經過前端
    upstream.handler = reply
    r = client.post("/places", json={"keyword": " 咖啡 ", "location": " 台北 "}, headers=H)
    assert r.status_code == 200
    got = r.json()["places"][0]
    assert got["name"] == "A 咖啡" and got["rating"] == 4.5 and got["google_maps_url"] == "https://maps.example/x"
    assert "place_id" not in got and "latitude" not in got
    req = upstream.requests[0]
    assert req.url.path == "/cap/places"
    assert json.loads(req.content) == {"keyword": "咖啡", "location": "台北", "count": 5}


def test_uses_140_second_timeout(client, upstream, client_timeouts):
    upstream.handler = reply
    client.post("/places", json=BODY, headers=H)
    assert client_timeouts == [140]


@pytest.mark.parametrize("body", [
    {}, {"keyword": "咖啡"}, {"location": "台北"},
    {"keyword": "", "location": "台北"}, {"keyword": "  ", "location": "台北"},
    {"keyword": "咖啡", "location": "北"}, {"keyword": "咖啡", "location": " 北 "},
    {"keyword": "a" * 101, "location": "台北"}, {"keyword": "咖啡", "location": "a" * 201},
    {"keyword": 1, "location": "台北"}, {"keyword": "咖啡", "location": None},
    {"keyword": "咖啡", "location": "台北", "count": 20}, {"keyword": "咖啡", "location": "台北", "staffid": 7},
])
def test_bad_input_is_400_before_any_platform_call(client, upstream, body):
    upstream.handler = reply
    assert client.post("/places", json=body, headers=H).status_code == 400
    assert upstream.requests == []


def test_boundaries_are_accepted(client, upstream):
    upstream.handler = reply
    assert client.post("/places", json={"keyword": "字" * 100, "location": "台北"}, headers=H).status_code == 200
    assert client.post("/places", json={"keyword": "咖", "location": "台北" + "a" * 198}, headers=H).status_code == 200
    assert client.post("/places", json={"keyword": "咖", "location": "台北"}, headers=H).status_code == 200


@pytest.mark.parametrize("body", [{}, {"places": "x"}, {"places": [{"address": "x"}]}, {"places": ["s"]}])
def test_200_with_missing_fields_is_502_maybe_charged(client, upstream, body):
    upstream.handler = lambda req: reply(req, body)
    r = client.post("/places", json=BODY, headers=H)
    assert r.status_code == 502 and "可能已扣" in r.json()["detail"]


def test_missing_optional_fields_become_null(client, upstream):
    upstream.handler = lambda req: reply(req, {"places": [{"name": "只有名字"}]})
    got = client.post("/places", json=BODY, headers=H).json()["places"][0]
    assert got["name"] == "只有名字" and got["rating"] is None and got["address"] == ""


def test_cap_error_maps_to_chinese(client, upstream):
    upstream.handler = lambda req: reply(req, {"error": "call_limit"}, 429)
    r = client.post("/places", json=BODY, headers=H)
    assert r.status_code == 429 and "不會扣點" in r.json()["detail"]
