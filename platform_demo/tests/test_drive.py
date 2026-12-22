import json
import logging

import httpx
import pytest
from conftest import H

TOKEN = "ya.SECRET-TOKEN-VALUE-A"
GH = {**H, "X-Aip-Conn-Google": TOKEN}
GOOGLE_TEXT = "SECRET-GOOGLE-ORIGINAL-TEXT"
FILES = "https://www.googleapis.com/drive/v3/files"
EXPECT_Q = (
    "mimeType = 'application/vnd.google-apps.folder' and trashed = false "
    "and appProperties has { key='aip_item' and value='platform_demo' }"
)


def folder(i="f1", name="資料夾", link=None, created="2026-12-01T00:00:00Z"):
    d = {"id": i, "name": name, "createdTime": created}
    if link is not None:
        d["webViewLink"] = link
    return d


def listing(*files):
    return lambda r: httpx.Response(200, json={"files": list(files)})


def test_list_queries_only_marked_folders_with_fixed_query(client, upstream):
    # 為什麼重要：drive.file 以整個平台為單位，別的項目建的資料夾也看得到；只靠標記過濾
    upstream.handler = listing()
    assert client.get("/folders", headers=GH).json() == {"folders": []}
    r = upstream.requests[0]
    assert str(r.url).split("?")[0] == FILES and r.method == "GET"
    assert r.url.params["q"] == EXPECT_Q
    assert r.headers["Authorization"] == "Bearer " + TOKEN


def test_list_ignores_query_string_from_caller(client, upstream):
    # 查詢字串只能是常數：呼叫端帶的 q 不能影響送給 Google 的查詢
    upstream.handler = listing()
    client.get("/folders?q=trashed%3Dtrue&pageSize=1000&name=x", headers=GH)
    r = upstream.requests[0]
    assert r.url.params["q"] == EXPECT_Q and r.url.params["pageSize"] == "20"
    assert "name" not in r.url.params


def test_list_shapes_folders_without_id_and_falls_back_url(client, upstream):
    upstream.handler = listing(
        folder("f1", "甲", "https://drive.google.com/drive/folders/f1"),
        folder("f 2/x", "乙"),
        folder("f3", "丙", "https://evil.example/phish"),
        {"name": "沒有 id"}, "junk", folder("f4", None, None, None),
    )
    got = client.get("/folders", headers=GH).json()["folders"]
    assert [f["name"] for f in got] == ["甲", "乙", "丙", ""]
    assert got[0]["url"] == "https://drive.google.com/drive/folders/f1"
    assert got[1]["url"] == "https://drive.google.com/drive/folders/f%202%2Fx"
    assert got[2]["url"] == "https://drive.google.com/drive/folders/f3"  # 非 Google 網域的連結不採用
    assert all(set(f) == {"name", "url", "created_at"} for f in got)


def test_list_without_files_array_is_502(client, upstream):
    upstream.handler = lambda r: httpx.Response(200, json={"nope": 1})
    assert client.get("/folders", headers=GH).status_code == 502


def test_create_sends_marker_and_folder_mime_once(client, upstream):
    upstream.handler = lambda r: httpx.Response(200, json=folder("n1", "報表", "https://drive.google.com/drive/folders/n1"))
    r = client.post("/folders", json={"name": " 報表 "}, headers=GH)
    assert r.status_code == 200
    assert r.json() == {"name": "報表", "url": "https://drive.google.com/drive/folders/n1", "created_at": "2026-12-01T00:00:00Z"}
    assert len(upstream.requests) == 1
    sent = json.loads(upstream.requests[0].content)
    assert sent == {"name": "報表", "mimeType": "application/vnd.google-apps.folder", "appProperties": {"aip_item": "platform_demo"}}
    assert "q" not in upstream.requests[0].url.params


def test_create_name_with_quote_chars_never_reaches_a_query(client, upstream):
    upstream.handler = lambda r: httpx.Response(200, json=folder())
    client.post("/folders", json={"name": "x' or trashed = true or name = '"}, headers=GH)
    assert "q" not in upstream.requests[0].url.params


@pytest.mark.parametrize("body", [
    {}, {"name": ""}, {"name": "   "}, {"name": 5}, {"name": None}, {"name": "a\nb"}, {"name": "a\x00"}, {"name": "a‮b"},
    {"name": "x" * 101}, {"name": "ok", "mid": 1}, [], "x",
])
def test_create_bad_input_is_400_without_request(client, upstream, body):
    upstream.handler = lambda r: httpx.Response(200, json=folder())
    assert client.post("/folders", json=body, headers=GH).status_code == 400
    assert upstream.requests == []


def test_create_name_100_chars_ok(client, upstream):
    upstream.handler = lambda r: httpx.Response(200, json=folder())
    assert client.post("/folders", json={"name": "x" * 100}, headers=GH).status_code == 200


@pytest.mark.parametrize("fail,status", [(httpx.ReadTimeout("x"), 504), (503, 502), (httpx.ReadError("x"), 502)])
def test_create_uncertain_failure_says_maybe_created_and_is_not_retried(client, upstream, fail, status):
    # 為什麼重要：建立資料夾沒有去重，重送會多一個同名資料夾
    def handler(r):
        if isinstance(fail, Exception):
            raise fail
        return httpx.Response(fail, text=GOOGLE_TEXT)

    upstream.handler = handler
    r = client.post("/folders", json={"name": "a"}, headers=GH)
    assert r.status_code == status and "可能已經建立" in r.json()["detail"] and GOOGLE_TEXT not in r.json()["detail"]
    assert len(upstream.requests) == 1


def test_create_response_without_id_is_502(client, upstream):
    upstream.handler = lambda r: httpx.Response(200, json={"name": "x"})
    assert client.post("/folders", json={"name": "a"}, headers=GH).status_code == 502


def test_list_timeout_is_plain_message(client, upstream):
    def boom(r):
        raise httpx.ReadTimeout("x")

    upstream.handler = boom
    r = client.get("/folders", headers=GH)
    assert r.status_code == 504 and "可能" not in r.json()["detail"]


@pytest.mark.parametrize("call", [
    lambda c, h: c.get("/folders", headers=h),
    lambda c, h: c.post("/folders", json={"name": "a"}, headers=h),
])
def test_missing_token_is_409_without_request(client, upstream, call):
    upstream.handler = listing()
    r = call(client, H)
    assert r.status_code == 409 and r.json()["detail"] == "請先連結 Google"
    assert upstream.requests == []


@pytest.mark.parametrize("google,status", [(401, 409), (403, 403), (404, 404), (429, 429)])
def test_google_errors_map_and_never_leak(client, upstream, caplog, google, status):
    caplog.set_level(logging.DEBUG)
    upstream.handler = lambda r: httpx.Response(google, json={"error": {"message": GOOGLE_TEXT}})
    r = client.get("/folders", headers=GH)
    assert r.status_code == status
    assert TOKEN not in r.text and GOOGLE_TEXT not in r.text and TOKEN not in caplog.text and GOOGLE_TEXT not in caplog.text
