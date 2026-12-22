import hashlib
import json
import logging
import tracemalloc
from urllib.parse import parse_qs

import httpx
import pytest
from conftest import H

CALLBACK = "http://platform.test"
TOKEN = H["X-Aip-Callback-Token"]
FILE_ID = "00000000-0000-7000-8000-0000000000ab"
SAVED = {"file_id": FILE_ID, "path": "報表.pdf", "scope": "staff", "size": 12, "created_at": "2026-12-15T01:02:03+00:00", "version_count": 1}
TEMP_ITEM = {"file_id": FILE_ID, "name": "報表.pdf", "size": 12, "created_at": "2026-12-15T01:02:03+00:00", "expires_at": "2026-12-18T01:02:03+00:00"}


def _has_chinese(text: str) -> bool:
    return any("一" <= ch <= "鿿" for ch in text)


def _inspect(client, file_id=FILE_ID, headers=H):
    return client.post("/files/inspect", json={"file_id": file_id}, headers=headers)


def _keep(client, name="報表.pdf", file_id=FILE_ID, headers=H):
    return client.post("/files/keep", json={"file_id": file_id, "name": name}, headers=headers)


async def _chunks(parts):
    # httpx 的非同步用戶端只收非同步的內容迭代器：用它模擬「一塊一塊到達」的下載
    for p in parts:
        yield p


# ---- inspect：串流讀取、回大小與 sha256 ----

def test_inspect_streams_and_returns_size_and_sha256(client, upstream):
    # 為什麼重要：這是「用 file_id 向平台讀回同樣的位元組」的最小示範，大小與雜湊必須和內容一致
    parts = [b"hello ", b"large ", b"file"]
    upstream.handler = lambda r: httpx.Response(200, content=_chunks(parts), headers={"Content-Length": "16"})
    r = _inspect(client)
    assert r.status_code == 200
    assert r.json() == {"size": 16, "sha256": hashlib.sha256(b"".join(parts)).hexdigest()}
    (req,) = upstream.requests
    assert req.method == "GET"
    assert str(req.url).split("?")[0] == CALLBACK + "/files/content"
    assert parse_qs(req.url.query.decode()) == {"file_id": [FILE_ID]}
    assert req.headers["X-Aip-Callback-Token"] == TOKEN


def test_inspect_does_not_hold_the_whole_file_in_memory(client, upstream):
    # 為什麼重要：容器只有 256MB 記憶體、/tmp 只有 64MB；50 MiB 的檔案若整個讀進記憶體（或寫進 /tmp），
    # 幾個人同時用就會被系統砍掉。這裡串流 128 MiB，Python 端的記憶體尖峰要遠小於檔案大小。
    block = b"\x00" * (1024 * 1024)
    total = 128

    async def body():
        for _ in range(total):
            yield block

    upstream.handler = lambda r: httpx.Response(200, content=body(), headers={"Content-Length": str(total * len(block))})
    tracemalloc.start()
    try:
        r = _inspect(client)
        _, peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()
    assert r.status_code == 200
    assert r.json()["size"] == total * len(block)
    assert r.json()["sha256"] == hashlib.sha256(block * total).hexdigest()
    assert peak < 16 * 1024 * 1024, f"記憶體尖峰 {peak} bytes：疑似整檔讀進記憶體"


def test_inspect_short_read_is_502_without_a_hash(client, upstream):
    # 為什麼重要：讀到的位元組比平台宣告的少，不能把殘缺內容的雜湊當成「檔案的雜湊」回給使用者
    upstream.handler = lambda r: httpx.Response(200, content=_chunks([b"abc"]), headers={"Content-Length": "10"})
    r = _inspect(client)
    assert r.status_code == 502
    assert "sha256" not in r.text and _has_chinese(r.json()["detail"])


def test_inspect_connection_dropped_midway_is_502_without_a_hash(client, upstream):
    # 為什麼重要：串流到一半連線斷掉（例外而不是少讀），同樣不能回半份雜湊
    async def broken():
        yield b"partial"
        raise httpx.ReadError("connection reset")

    upstream.handler = lambda r: httpx.Response(200, content=broken())
    r = _inspect(client)
    assert r.status_code == 502
    assert "sha256" not in r.text and "size" not in r.json() and _has_chinese(r.json()["detail"])


@pytest.mark.parametrize("bad", [None, "", "abc", "../x", FILE_ID.upper(), FILE_ID + "&path=a", 123, ["x"]])
def test_inspect_bad_file_id_is_400_and_never_calls_platform(client, upstream, bad):
    r = client.post("/files/inspect", json={"file_id": bad}, headers=H)
    assert r.status_code == 400
    assert _has_chinese(r.json()["detail"])
    assert upstream.requests == []


def test_inspect_bad_body_is_400(client, upstream):
    for content in (b"not json", b"[]", b"null"):
        r = client.post("/files/inspect", content=content, headers={**H, "Content-Type": "application/json"})
        assert r.status_code == 400
    assert upstream.requests == []


@pytest.mark.parametrize(
    "status,code,want",
    [
        (404, "not_found", 404),
        (429, "rate_limited", 429),
        (401, "invalid_token", 503),
        (403, "forbidden", 502),
        (503, "busy", 502),
        (500, "whatever", 502),
    ],
)
def test_inspect_platform_errors_become_chinese_without_leaking_codes(client, upstream, status, code, want):
    upstream.handler = lambda r: httpx.Response(status, json={"error": code})
    r = _inspect(client)
    assert r.status_code == want
    detail = r.json()["detail"]
    assert _has_chinese(detail)
    assert code not in detail and "invalid_token" not in detail


def test_invalid_token_asks_to_reload_the_page(client, upstream):
    # 為什麼重要：工具頁不能收到 401（外框會當成登入失效而重整整個畫面）；要轉成 503 並告訴使用者下一步
    upstream.handler = lambda r: httpx.Response(401, json={"error": "invalid_token"})
    r = _keep(client)
    assert r.status_code == 503
    assert r.json()["detail"] == "登入狀態已過期，請重新整理頁面後再操作一次。"


def test_inspect_not_json_error_body(client, upstream):
    upstream.handler = lambda r: httpx.Response(502, content=b"<html>bad gateway</html>")
    r = _inspect(client)
    assert r.status_code == 502 and _has_chinese(r.json()["detail"])


@pytest.mark.parametrize("exc", [httpx.ConnectError("x"), httpx.ReadTimeout("x"), httpx.RemoteProtocolError("x")])
def test_inspect_network_failure_is_502(client, upstream, exc):
    def boom(request):
        raise exc

    upstream.handler = boom
    r = _inspect(client)
    assert r.status_code == 502 and _has_chinese(r.json()["detail"])


def test_without_callback_url_or_token_nothing_is_sent(client, upstream, monkeypatch):
    # 為什麼重要：沒有回呼網址或 token 時不能硬送；要明說是平台連線問題
    monkeypatch.delenv("AIP_CALLBACK_URL")
    for call in (lambda: _inspect(client), lambda: _keep(client), lambda: client.get("/files/saved", headers=H)):
        r = call()
        assert r.status_code == 503 and _has_chinese(r.json()["detail"])
    monkeypatch.setenv("AIP_CALLBACK_URL", CALLBACK)
    no_token = {k: v for k, v in H.items() if k != "X-Aip-Callback-Token"}
    assert _inspect(client, headers=no_token).status_code == 503
    assert upstream.requests == []


# ---- keep：保存 ----

def test_keep_posts_file_id_path_and_add_mode(client, upstream):
    upstream.handler = lambda r: httpx.Response(200, json=SAVED)
    r = _keep(client)
    assert r.status_code == 200
    assert r.json() == {"path": "報表.pdf", "size": 12, "created_at": "2026-12-15T01:02:03+00:00"}
    (req,) = upstream.requests
    assert req.method == "POST"
    assert str(req.url) == CALLBACK + "/files/keep"
    assert req.headers["X-Aip-Callback-Token"] == TOKEN
    # mode=add：同名已存在時平台回 409，不會悄悄蓋掉別人的檔案
    # scope 明寫 staff（平台預設也是個人範圍，但範例會被照抄，不能靠預設）
    assert json.loads(req.content) == {"file_id": FILE_ID, "scope": "staff", "path": "報表.pdf", "mode": "add"}


def test_keep_trims_name(client, upstream):
    upstream.handler = lambda r: httpx.Response(200, json=SAVED)
    _keep(client, name="  a.pdf  ")
    assert json.loads(upstream.requests[0].content)["path"] == "a.pdf"


@pytest.mark.parametrize(
    "name", [None, "", "   ", "a/b.pdf", "a\\b.pdf", ".", "..", "a\nb", "a\x00b", "a‮b", "x" * 256, 5],
)
def test_keep_bad_name_is_400_and_never_calls_platform(client, upstream, name):
    r = _keep(client, name=name)
    assert r.status_code == 400
    assert _has_chinese(r.json()["detail"])
    assert upstream.requests == []


def test_keep_bad_file_id_is_400(client, upstream):
    assert _keep(client, file_id="nope").status_code == 400
    assert upstream.requests == []


@pytest.mark.parametrize(
    "status,code,want",
    [
        (409, "exists", 409),
        (413, "quota_exceeded", 413),
        (404, "not_found", 404),
        (400, "bad_path", 400),
        (429, "rate_limited", 429),
        (503, "unavailable", 502),
    ],
)
def test_keep_platform_errors(client, upstream, status, code, want):
    upstream.handler = lambda r: httpx.Response(status, json={"error": code})
    r = _keep(client)
    assert r.status_code == want
    assert _has_chinese(r.json()["detail"])
    assert code not in r.json()["detail"]


def test_keep_exists_tells_user_to_rename(client, upstream):
    upstream.handler = lambda r: httpx.Response(409, json={"error": "exists"})
    assert "換一個檔名" in _keep(client).json()["detail"]


def test_keep_name_limit_is_255_not_silently_truncated(client, upstream):
    upstream.handler = lambda r: httpx.Response(200, json=SAVED)
    assert _keep(client, name="x" * 255).status_code == 200
    assert json.loads(upstream.requests[0].content)["path"] == "x" * 255
    r = _keep(client, name="x" * 256)
    assert r.status_code == 400 and "255" in r.json()["detail"]


def test_error_messages_state_the_limits_in_plain_words(client, upstream):
    # 為什麼重要：使用者要從錯誤句知道「50 MB」「3 天」，不是只看到失敗
    upstream.handler = lambda r: httpx.Response(404, json={"error": "not_found"})
    assert "3 天" in _keep(client).json()["detail"]
    upstream.handler = lambda r: httpx.Response(413, json={"error": "too_large"})
    assert "50 MB" in _keep(client).json()["detail"]


# ---- saved：列出 ----

def test_list_saved(client, upstream):
    upstream.handler = lambda r: httpx.Response(
        200,
        json={
            "items": [
                {"path": "a.pdf", "file_id": "x", "size": 3, "created_at": "2026-12-15T00:00:00+00:00", "versions": [], "versions_truncated": False},
                {"path": "b/c.txt", "file_id": "y", "size": 0, "created_at": "2026-12-14T00:00:00+00:00", "versions": [], "versions_truncated": False},
            ],
            "truncated": False,
        },
    )
    r = client.get("/files/saved", headers=H)
    assert r.status_code == 200
    assert r.json() == {
        "files": [
            {"path": "a.pdf", "size": 3, "created_at": "2026-12-15T00:00:00+00:00"},
            {"path": "b/c.txt", "size": 0, "created_at": "2026-12-14T00:00:00+00:00"},
        ],
        "truncated": False,
    }
    (req,) = upstream.requests
    assert req.method == "GET" and str(req.url).split("?")[0] == CALLBACK + "/files"
    assert parse_qs(req.url.query.decode()) == {"scope": ["staff"]}      # scope 明寫 staff，不靠平台預設
    assert req.headers["X-Aip-Callback-Token"] == TOKEN


def test_list_saved_empty(client, upstream):
    upstream.handler = lambda r: httpx.Response(200, json={"items": [], "truncated": False})
    assert client.get("/files/saved", headers=H).json() == {"files": [], "truncated": False}


@pytest.mark.parametrize("flag,expect", [(True, True), (False, False), (None, False), ("true", False), (1, False)])
def test_list_saved_passes_platform_truncated_flag(client, upstream, flag, expect):
    # 為什麼重要：超過 1000 筆時平台只回前 1000 筆；不轉出 truncated，畫面會把「只列了一部分」當成全部，使用者找不到的檔案以為不存在
    body = {"items": [{"path": "a", "size": 1, "created_at": "t"}]}
    if flag is not None:
        body["truncated"] = flag
    upstream.handler = lambda r: httpx.Response(200, json=body)
    assert client.get("/files/saved", headers=H).json()["truncated"] is expect


@pytest.mark.parametrize("resp", [httpx.Response(200, json={"nope": 1}), httpx.Response(200, content=b"not json"), httpx.Response(500, json={"error": "x"})])
def test_list_saved_unexpected_reply_is_502(client, upstream, resp):
    upstream.handler = lambda r: resp
    r = client.get("/files/saved", headers=H)
    assert r.status_code == 502 and _has_chinese(r.json()["detail"])


# ---- pending：列出尚未保存的暫存檔 ----

def test_pending_lists_unsaved_files(client, upstream):
    # 為什麼重要：離開頁面後 file_id 就沒了；這支讓使用者回來還找得到、救得回自己上傳過的檔案
    upstream.handler = lambda r: httpx.Response(200, json={"items": [TEMP_ITEM, {**TEMP_ITEM, "file_id": "x", "secret": 1}], "truncated": True})
    r = client.get("/files/pending", headers=H)
    assert r.status_code == 200
    assert r.json() == {
        "pending": [TEMP_ITEM, {**TEMP_ITEM, "file_id": "x"}],   # 只挑要用的欄位，不整包轉出去
        "truncated": True,
    }
    (req,) = upstream.requests
    assert req.method == "GET" and str(req.url) == CALLBACK + "/files/temp"     # 平台不收任何參數
    assert req.headers["X-Aip-Callback-Token"] == TOKEN


@pytest.mark.parametrize("resp", [httpx.Response(200, json={"nope": 1}), httpx.Response(200, content=b"not json"), httpx.Response(500, json={"error": "x"})])
def test_pending_unexpected_reply_is_502(client, upstream, resp):
    upstream.handler = lambda r: resp
    r = client.get("/files/pending", headers=H)
    assert r.status_code == 502 and _has_chinese(r.json()["detail"])


# ---- discard：刪除尚未保存的暫存檔 ----

def test_discard_deletes_temp_by_file_id_only(client, upstream):
    upstream.handler = lambda r: httpx.Response(200, json={"deleted": [FILE_ID]})
    r = client.post("/files/discard", json={"file_id": FILE_ID}, headers=H)
    assert r.status_code == 200 and r.json() == {"deleted": 1}
    (req,) = upstream.requests
    assert req.method == "DELETE"
    # 只帶 file_id：平台只會刪「本人的暫存檔」。若多帶 path，語意就變成刪整條長期檔案
    assert parse_qs(req.url.query.decode()) == {"file_id": [FILE_ID]}
    assert str(req.url).split("?")[0] == CALLBACK + "/files/content"


@pytest.mark.parametrize("bad", [None, "", "abc", FILE_ID + "&path=a", 5])
def test_discard_bad_file_id_never_calls_platform(client, upstream, bad):
    r = client.post("/files/discard", json={"file_id": bad}, headers=H)
    assert r.status_code == 400 and _has_chinese(r.json()["detail"])
    assert upstream.requests == []


def test_discard_already_gone_says_so(client, upstream):
    upstream.handler = lambda r: httpx.Response(404, json={"error": "not_found"})
    r = client.post("/files/discard", json={"file_id": FILE_ID}, headers=H)
    assert r.status_code == 404 and r.json()["detail"] == "檔案已不存在。"


def test_discard_refuses_saved_file(client, upstream):
    upstream.handler = lambda r: httpx.Response(400, json={"error": "is_current"})
    r = client.post("/files/discard", json={"file_id": FILE_ID}, headers=H)
    assert r.status_code == 400 and "已保存的檔案" in r.json()["detail"] and "is_current" not in r.json()["detail"]


# ---- remove：刪除已保存的檔案 ----

def test_remove_deletes_path_in_personal_scope(client, upstream):
    upstream.handler = lambda r: httpx.Response(200, json={"deleted": ["a", "b"]})
    r = client.post("/files/remove", json={"path": "報表.pdf"}, headers=H)
    assert r.status_code == 200 and r.json() == {"deleted": 2}
    (req,) = upstream.requests
    assert req.method == "DELETE" and str(req.url).split("?")[0] == CALLBACK + "/files/content"
    # 一定要帶 scope=staff 與 path，且不帶 file_id（帶了就變成只刪指定舊版）
    assert parse_qs(req.url.query.decode()) == {"scope": ["staff"], "path": ["報表.pdf"]}


@pytest.mark.parametrize("bad", [None, "", 5, ["a"], pytest.param("x" * 1025, id="too-long")])
def test_remove_bad_path_never_calls_platform(client, upstream, bad):
    r = client.post("/files/remove", json={"path": bad}, headers=H)
    assert r.status_code == 400 and _has_chinese(r.json()["detail"])
    assert upstream.requests == []


@pytest.mark.parametrize("raw", ['"a\\ud800b.pdf"', '"x\\u0000y"', '"a\\u202eb"', '"a\\u2028b"'])
def test_remove_path_with_surrogate_or_hidden_chars_is_400_not_500(client, upstream, raw):
    # 為什麼重要：孤立代理字元無法編成 UTF-8，組查詢字串時會丟例外而變成 500；檔名規則同樣不收控制與格式字元
    r = client.post("/files/remove", content=('{"path":%s}' % raw).encode(), headers={**H, "Content-Type": "application/json"})
    assert r.status_code == 400 and _has_chinese(r.json()["detail"])
    assert upstream.requests == []


def test_remove_already_gone_says_so(client, upstream):
    upstream.handler = lambda r: httpx.Response(404, json={"error": "not_found"})
    r = client.post("/files/remove", json={"path": "a.pdf"}, headers=H)
    assert r.status_code == 404 and r.json()["detail"] == "檔案已不存在。"


# ---- log：不記檔名、路徑、file_id、token ----

def test_every_endpoint_keeps_names_paths_and_tokens_out_of_the_log(client, upstream, caplog):
    # 為什麼重要：檔名與路徑可能含個資；httpx 預設會把完整網址（含 query 裡的路徑）記進 log，
    # 所以六支端點都要檢查，刪除（路徑在 query）尤其要看
    def handler(req):
        if req.method == "GET" and req.url.path == "/files/content":
            return httpx.Response(200, content=_chunks([b"abc"]), headers={"Content-Length": "3"})
        if req.method == "GET" and req.url.path == "/files/temp":
            return httpx.Response(200, json={"items": [{**TEMP_ITEM, "name": "機密報價.pdf"}], "truncated": False})
        if req.method == "GET":
            return httpx.Response(200, json={"items": [{"path": "機密報價.pdf", "size": 1, "created_at": "t"}]})
        if req.method == "DELETE":
            return httpx.Response(200, json={"deleted": []})
        return httpx.Response(200, json={**SAVED, "path": "機密報價.pdf"})

    upstream.handler = handler
    with caplog.at_level(logging.DEBUG):
        _inspect(client)
        _keep(client, name="機密報價.pdf")
        client.get("/files/saved", headers=H)
        client.get("/files/pending", headers=H)
        client.post("/files/discard", json={"file_id": FILE_ID}, headers=H)
        client.post("/files/remove", json={"path": "機密報價.pdf"}, headers=H)
    text = caplog.text
    for action in ("inspect", "keep", "list_saved", "pending", "discard", "remove"):
        assert action in text, action
    assert "機密報價" not in text and TOKEN not in text and FILE_ID not in text


def test_failures_do_not_log_the_platform_reply_or_the_name(client, upstream, caplog):
    upstream.handler = lambda r: httpx.Response(500, json={"error": "boom 機密報價.pdf"})
    with caplog.at_level(logging.DEBUG):
        _keep(client, name="機密報價.pdf")
    assert "機密報價" not in caplog.text and "boom" not in caplog.text
